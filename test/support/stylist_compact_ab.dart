// Offline. FlutterFire is intercepted at the native boundary, after sendTurn.
import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:firebase_core/firebase_core.dart';
// Optional offline harness uses the test mocks already pinned by FlutterFire.
// ignore: depend_on_referenced_packages
import 'package:firebase_core_platform_interface/test.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:outfitofTheDay/Services/stylist_chat_service.dart';
import 'package:outfitofTheDay/Services/stylist_job_consumer.dart';
import 'package:outfitofTheDay/Services/stylist_simple_agent_service_v1.dart';
import 'package:outfitofTheDay/screens/stylist_chat_screen.dart';
import '../stylist_entry_flow_test.dart' as fixture;

class _OfflineAuth implements FirebaseAuth {
  @override
  User? get currentUser => null;
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

void main() => runComposerAb();

void runComposerAb({Future<fixture.Json> Function(Map payload)? loopback}) {
  if (!kDebugMode) throw UnsupportedError('Debug tests only');
  TestWidgetsFlutterBinding.ensureInitialized();
  setupFirebaseCoreMocks();
  setUpAll(() async {
    final app = await Firebase.initializeApp();
    expect(app.options.projectId, '123'); // FlutterFire core test double only.
  });
  testWidgets(
    'AB/BA through the composer and production FirebaseFunctions call',
    (tester) async {
      late final Process process;
      late final StreamIterator<String> lines;
      late final Future<String> errors;
      if (loopback == null) {
        final runner = (await tester.runAsync(() async {
          final proc = await Process.start('node', [
            'tool/stylist_compact_ab.cjs',
            '--widget',
          ]);
          return (
            process: proc,
            errors: proc.stderr.transform(utf8.decoder).join(),
          );
        }))!;
        process = runner.process;
        lines = StreamIterator(
          process.stdout
              .transform(utf8.decoder)
              .transform(const LineSplitter()),
        );
        errors = runner.errors;
        addTearDown(() async {
          await process.stdin.close();
          await lines.cancel();
          process.kill();
        });
      } else if (!tester.testTextInput.isRegistered) {
        // Live integration tests normally use the device keyboard.
        tester.testTextInput.register();
        addTearDown(tester.testTextInput.unregister);
      }
      final messenger = tester.binding.defaultBinaryMessenger;
      const channel = MethodChannel('plugins.flutter.io/firebase_functions');
      const text = 'Co si mam dnes vecer obliect do divadla v Bratislave?';
      fixture.Json? first;
      for (var index = 0; index < 4; index++) {
        fixture.notifications.resetForTest();
        final store = fixture.MemoryThreads();
        final job = StylistJobConsumer(
          watch: (id) => Stream.value(const StylistJobRaw.missing()),
          delete: (id) async {},
          normalize: StylistChatService.normalizeJobResult,
        );
        final calls = <MethodCall>[];
        final reply = Completer<fixture.Json>();
        messenger.setMockMethodCallHandler(channel, (call) {
          calls.add(call);
          return reply.future;
        });
        await tester.pumpWidget(
          MaterialApp(
            home: StylistChatScreen.offline((
              agent: StylistSimpleAgentServiceV1(auth: _OfflineAuth()),
              store: store,
              chat: StylistChatService(jobConsumer: job),
              watchItem: (id) => Stream<fixture.Json?>.value(null),
              newJobId: () => 'qa-job',
            )),
          ),
        );
        await tester.pump();
        await tester.enterText(find.byType(TextField), text);
        await tester.testTextInput.receiveAction(TextInputAction.send);
        await tester.pump(const Duration(milliseconds: 320));
        expect(fixture.waiting, findsOneWidget);
        expect(calls, hasLength(1));
        expect(calls.single.method, 'FirebaseFunctions#call');
        final args = calls.single.arguments as Map;
        expect(args['region'], 'us-east1');
        expect(args['functionName'], 'stylistChatV2');
        expect(args['functionUri'], isNull);
        expect(args['origin'], isNull);
        expect(args['timeout'], 120000);
        final payload = args['parameters'] as Map;
        expect(payload['message'], text);
        expect(payload['shoppingEnabled'], false);
        expect(
          payload.keys.where(
            (k) => RegExp(
              'compact|provider|model|flag|diagnostic',
              caseSensitive: false,
            ).hasMatch(k as String),
          ),
          isEmpty,
        );
        final response = (await tester.runAsync(() async {
          if (loopback != null) return loopback(payload);
          process.stdin.writeln(jsonEncode(payload));
          if (!await lines.moveNext().timeout(const Duration(seconds: 12))) {
            throw StateError('Local runner stopped. ${await errors}');
          }
          return jsonDecode(lines.current) as fixture.Json;
        }))!;
        first ??= response;
        expect(response, equals(first));
        expect(response['action'], 'generate_outfit');
        expect(response['resolvedContext']['weatherAvailable'], true);
        expect(response['displayItemIds'], hasLength(4));
        reply.complete(response);
        await tester.pump();
        await tester.pumpAndSettle();
        expect(fixture.waiting, findsNothing);
        final saved = store.chats[payload['chatId']]!;
        expect(saved['pendingTextJobId'], isNull);
        final last = saved['messages'].last;
        expect(last['sourceJobId'], payload['turnId']);
        expect(
          (last['resultingOutfitItems'] as List).map((x) => x['id']).toList(),
          response['resultingOutfitItemIds'],
        );
        expect(
          (last['suggestedItems'] as List).map((x) => x['id']).toList(),
          response['displayItemIds'],
        );
        expect(find.text(response['stylistComment'] as String), findsOneWidget);
        expect(calls, hasLength(1));
        await tester.pumpWidget(const SizedBox.shrink());
        await tester.pump();
      }
      if (loopback == null) {
        await tester.runAsync(() async {
          await process.stdin.close();
          expect(
            await process.exitCode.timeout(const Duration(seconds: 10)),
            0,
          );
          expect(await errors.timeout(const Duration(seconds: 5)), isEmpty);
        });
      }
    },
  );
}
