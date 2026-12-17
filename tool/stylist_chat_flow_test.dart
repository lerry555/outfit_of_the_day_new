// flutter test --no-pub tool/stylist_chat_flow_test.dart
// Requires Node on PATH. Only the model, external services and stores are fake.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

import '../test/stylist_entry_flow_test.dart' as fixture;

class _Backend {
  _Backend(this.process)
    : messages = StreamIterator(
        process.stdout.transform(utf8.decoder).transform(const LineSplitter()),
      );

  final Process process;
  final StreamIterator<String> messages;

  static Future<_Backend> start() async {
    final process = await Process.start('node', [
      'tool/stylist_chat_benchmark.cjs',
      '--widget-fixtures',
    ]);
    unawaited(process.stderr.drain<void>());
    return _Backend(process);
  }

  Future<fixture.Json> send(String label, fixture.Json payload) async {
    process.stdin.writeln(jsonEncode({'label': label, 'payload': payload}));
    if (!await messages.moveNext().timeout(const Duration(seconds: 10))) {
      throw StateError('offline_backend_terminated');
    }
    return jsonDecode(messages.current) as fixture.Json;
  }

  Future<void> close() async {
    await process.stdin.close();
    await messages.cancel();
    await process.exitCode.timeout(
      const Duration(seconds: 5),
      onTimeout: () {
        process.kill();
        return 1;
      },
    );
  }
}

void main() {
  setUp(fixture.notifications.clear);
  tearDown(fixture.notifications.clear);

  testWidgets(
    'real composer through callable, strict geocoder, pin and single replacements',
    (tester) async {
      final backend = (await tester.runAsync(_Backend.start))!;
      addTearDown(backend.close);
      final app = fixture.Entry();
      await app.mount(tester);
      await app.send(tester, 'Čau!');
      expect(app.requests, isEmpty);
      expect(fixture.waiting, findsNothing);

      Future<fixture.Json> turn(
        String label,
        String message,
        String action, {
        required int calls,
      }) async {
        final before = app.requests.length;
        await app.send(tester, message);
        await tester.pump(const Duration(milliseconds: 300));
        expect(app.requests.length, before + 1);
        expect(fixture.waiting, findsOneWidget, reason: label);
        final payload = app.requests.last;
        expect(payload['message'], message);
        expect(payload['turnId'], payload['notifyJobId']);
        expect(payload['chatId'], payload['v2SessionId']);
        final data = (await tester.runAsync(
          () => backend.send(label, payload),
        ))!;
        final response = data['response'] as fixture.Json;
        expect(response['action'], action, reason: label);
        expect(data['metrics']['models'], calls, reason: label);
        expect(data['metrics']['invalidQueries'], 0);
        expect(data['metrics']['retries'], 0);
        await app.resolve(tester, response);
        final saved = app.store.chats[payload['chatId']]!;
        expect(saved['messages'].last['text'], response['stylistComment']);
        expect(saved['messages'].last['sourceJobId'], payload['turnId']);
        expect(saved['pendingTextJobId'], isNull);
        return response;
      }

      await turn('advice', 'Aké farby sa hodia k sivej?', 'chat', calls: 1);
      final whereAndWhen = await turn(
        'walk',
        'Navrhni mi outfit na prechádzku po meste.',
        'clarify',
        calls: 1,
      );
      expect(whereAndWhen['reply'], contains('meste'));
      expect(whereAndWhen['reply'], contains('kedy'));
      final when = await turn('walkTown', 'Žilina', 'clarify', calls: 1);
      expect(when['reply'], isNot(contains('meste')));
      final first = await turn(
        'walkTime',
        'Zajtra poobede',
        'generate_outfit',
        calls: 3,
      );
      expect(first['resolvedContext']['weatherLocationLabel'], contains('Žilina'));
      expect(
        first['displayItemIds'],
        unorderedEquals(['tee', 'hoodie', 'jacket', 'pants', 'shoes']),
      );
      await turn('why', 'Prečo tieto nohavice?', 'chat', calls: 0);
      final pin = await turn(
        'keep',
        'Tá bunda sa mi páči, ostatné zmeň.',
        'edit_outfit',
        calls: 3,
      );
      expect(
        pin['displayItemIds'],
        unorderedEquals(['tee2', 'hoodie2', 'jacket', 'pants2', 'shoes2']),
      );
      final swap = await turn(
        'pants',
        'Vymeň nohavice.',
        'edit_outfit',
        calls: 2,
      );
      expect(
        swap['displayItemIds'],
        unorderedEquals(['tee2', 'hoodie2', 'jacket', 'pants', 'shoes2']),
      );
      await turn('thanks', 'Ďakujem.', 'chat', calls: 0);
      await tester.tap(find.byTooltip('Nový chat'));
      await tester.pumpAndSettle();
      await turn(
        'tripOpen',
        'Čo si mám obliecť na huby do lesa?',
        'clarify',
        calls: 1,
      );
      expect(app.requests.last['currentOutfitItemIds'], isEmpty);
      await turn(
        'strict',
        'Bude to v lese pri Melbourne v Austrálii.',
        'clarify',
        calls: 1,
      );
      await turn('strictDay', 'Zajtra', 'clarify', calls: 0);
      final forest = await turn(
        'strictTime',
        '14:00–16:00',
        'generate_outfit',
        calls: 3,
      );
      expect(
        forest['resolvedContext']['weatherLocationLabel'],
        contains('Melbourne'),
      );
      expect(forest['resolvedContext']['weatherDateKey'], '2026-09-12');
      expect(forest['reply'], contains('Melbourne'));
      expect(app.requests.last['v2SessionId'], 'chat-2');
      await app.openHistory(tester, 'Čau!');
      await turn('shoes', 'Vymeň obuv.', 'edit_outfit', calls: 2);
      expect(
        app.requests.last['currentOutfitItemIds'],
        unorderedEquals(swap['resultingOutfitItemIds']),
      );
      expect(app.requests.last['v2SessionId'], 'chat-1');
      final partial = await turn(
        'pinPartial',
        'Nechaj bundu a zmeň zvyšok.',
        'edit_outfit',
        calls: 2,
      );
      expect(
        partial['displayItemIds'],
        unorderedEquals(['tee2', 'hoodie2', 'jacket', 'pants2', 'shoes']),
      );
      expect(partial['reply'], contains('Mikina'));
      final reply = partial['reply'] as String;
      expect(reply, contains('Nov\u00e9 k\u00fasky:'));
      expect(reply.split('Bez vhodnej')[0], isNot(contains('Mikina')));
      expect(partial['resolvedContext']['weatherLocationLabel'], contains('Žilina'));
    },
  );
}
