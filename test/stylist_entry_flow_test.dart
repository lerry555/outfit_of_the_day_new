import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:outfitofTheDay/Services/stylist_chat_service.dart';
import 'package:outfitofTheDay/Services/stylist_chat_store.dart';
import 'package:outfitofTheDay/Services/stylist_job_consumer.dart';
import 'package:outfitofTheDay/Services/stylist_notification_intent.dart';
import 'package:outfitofTheDay/Services/stylist_simple_agent_service_v1.dart';
import 'package:outfitofTheDay/models/stylist_chat_progress.dart';
import 'package:outfitofTheDay/screens/stylist_chat_screen.dart';
import 'package:outfitofTheDay/widgets/stylist_suggested_item_card.dart';
import 'package:outfitofTheDay/domain/wardrobe_v2/wardrobe_ontology_v2.dart';

typedef Json = Map<String, dynamic>;
final waiting = find.byKey(const ValueKey('stylist-waiting'));
final notifications = StylistNotificationIntentStore.instance;

class MemoryThreads implements StylistChatStore {
  final chats = <String, Json>{};
  int writes = 0;
  int serial = 0;
  Completer<void>? ack;
  @override
  String allocateChatId() => 'chat-${++serial}';

  @override
  Future<void> saveChat({
    required String chatId,
    required List<Json> messages,
    String? title,
    String? photoStage,
    String? activePhotoUrl,
    String? photoImproveHint,
    int? userMessageCount,
    String? pendingTextJobId,
    bool awaitWrite = false,
    bool create = false,
  }) async {
    writes++;
    chats[chatId] = {
      'messages': messages,
      'title': title,
      'userMessageCount': userMessageCount,
      'pendingTextJobId': pendingTextJobId,
    };
    if (awaitWrite && ack != null) await ack!.future;
  }

  @override
  Future<Json?> loadChat(String chatId) async => chats[chatId];

  @override
  Stream<List<StylistChatThread>> watchThreads() => Stream.value([
    for (final entry in chats.entries)
      StylistChatThread(id: entry.key, title: entry.value['title']),
  ]);

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

Json answer(
  String text, {
  List<String> ids = const [],
  String? chatId,
  bool independent = false,
}) {
  final pieces = [
    for (final id in ids)
      {
        'id': id,
        'name': 'Kúsok $id',
        'stylistSelectionReason': 'Samostatný dôvod $id',
      },
  ];
  return {
    'ok': true,
    'simpleAgent': true,
    'v2': true,
    'failClosed': false,
    'stylistComment': text,
    'sessionId': ?chatId,
    'action': independent
        ? 'show_items'
        : ids.isEmpty
        ? 'chat'
        : 'generate_outfit',
    'resultingOutfitItemIds': independent ? <String>[] : ids,
    'displayItemIds': ids,
    'outfitChanged': !independent && ids.isNotEmpty,
    'resultingOutfitItems': independent ? <Json>[] : pieces,
    'displayItems': pieces,
  };
}

class Entry {
  final store = MemoryThreads();
  final requests = <Json>[];
  final jobs = <String, Json>{};
  final deleted = <String>[];
  final lookups = <String>[];
  final responses = <Completer<Json>>[];
  int jobSerial = 0;
  bool jobStreamOffline = false;
  Future<Map> Function(Json)? transport;
  StreamController<Json?>? semantic;

  Future<void> mount(WidgetTester tester) async {
    await tester.runAsync(WardrobeOntologyV2.load);
    final service = StylistSimpleAgentServiceV1(
      callable: (payload) {
        requests.add(payload);
        if (transport != null) return transport!(payload);
        final response = Completer<Json>();
        responses.add(response);
        return response.future;
      },
    );
    final consumer = StylistJobConsumer(
      watch: (id) => jobStreamOffline
          ? Stream<StylistJobRaw>.error(TimeoutException('offline'))
          : Stream.value(
              jobs.containsKey(id)
                  ? StylistJobRaw(
                      exists: true,
                      status: 'done',
                      result: jobs[id],
                    )
                  : const StylistJobRaw.missing(),
            ),
      delete: (id) async {
        deleted.add(id);
        jobs.remove(id);
      },
      normalize: StylistChatService.normalizeJobResult,
      hydrationMissingGrace: const Duration(milliseconds: 50),
    );
    await tester.pumpWidget(
      MaterialApp(
        home: StylistChatScreen.offline(
          (
            agent: service,
            store: store,
            chat: StylistChatService(jobConsumer: consumer),
            watchItem: (id) {
              lookups.add(id);
              return Stream<Json?>.value(null);
            },
            newJobId: () => 'job-${++jobSerial}',
          ),
          watchSemantic: semantic == null ? null : (_,__) => semantic!.stream,
          loadWardrobe: () async => [
            {'id': 'dark-jeans', 'name': 'Tmavé rifle'},
            {'id': 'grey-sweater', 'name': 'Sivý sveter'},
            {'id': 'white-tee', 'name': 'Biele tričko'},
          ],
        ),
      ),
    );
    await tester.pump();
  }

  Future<void> send(WidgetTester tester, String text) async {
    await tester.enterText(find.byType(TextField), text);
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 320));
  }

  Future<void> resolve(WidgetTester tester, Json reply) async {
    responses.last.complete(reply);
    await tester.pump();
    await tester.pumpAndSettle();
    expect(waiting, findsNothing);
  }

  Future<void> openHistory(WidgetTester tester, String title) async {
    await tester.tap(find.byType(DrawerButton));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(ListTile, title));
    await tester.pumpAndSettle();
  }
}

void main() {
  testWidgets('outfit card opens actions and sends exact clicked ID as a natural message', (tester) async {
    tester.view.physicalSize = const Size(700, 1400);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final entry = Entry();
    await entry.mount(tester);
    await entry.send(tester, 'Navrhni outfit do restauracie.');
    await entry.resolve(tester, answer('Tu je outfit.', ids: ['dark-jeans','grey-sweater','white-tee']));
    final card = find.byKey(const ValueKey('stylist-item-action-grey-sweater'));
    await tester.ensureVisible(card);
    await tester.tap(card);
    await tester.pumpAndSettle();
    expect(find.text('Info'), findsOneWidget);
    expect(find.byKey(const ValueKey('stylist-item-swap')), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('stylist-item-swap')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 350));
    expect(entry.requests.length, 2);
    expect(entry.requests.last['explicitUiActionId'], 'swap_item:grey-sweater');
    expect(entry.requests.last['message'], contains('Chcem vymeniť'));
    expect(entry.requests.last['message'], contains('grey-sweater'));
    expect(entry.requests.last['currentOutfitItemIds'], containsAll(['dark-jeans','grey-sweater','white-tee']));
    expect(entry.store.chats.values.single['messages'].last['explicitUiActionId'], 'swap_item:grey-sweater');
    expect(tester.widget<InkWell>(card).onTap, isNull); // disabled while sending; thumbnails stay mounted.
    final partial=answer('Mením len sveter.', ids: ['dark-jeans','other-sweater','white-tee']);
    partial['action']='edit_outfit';
    partial['displayItemIds']=['other-sweater'];
    partial['displayItems']=(partial['resultingOutfitItems'] as List).where((item)=>item['id']=='other-sweater').toList();
    await entry.resolve(tester, partial);
    final saved=entry.store.chats.values.single['messages'].last;
    expect((saved['suggestedItems'] as List).map((v)=>v['id']), ['other-sweater']);
    expect((saved['resultingOutfitItems'] as List).map((v)=>v['id']), ['dark-jeans','other-sweater','white-tee']);
    final replacementCard = find.byKey(const ValueKey('stylist-item-action-other-sweater'));
    expect(tester.widget<InkWell>(replacementCard).onTap, isNotNull);
    await tester.ensureVisible(replacementCard);
    await tester.tap(replacementCard);
    await tester.pumpAndSettle();
    expect(tester.widget<ListTile>(find.byKey(const ValueKey('stylist-item-swap'))).enabled, isTrue);
    await tester.tapAt(const Offset(5, 5));
    await tester.pumpAndSettle();
    await tester.ensureVisible(card);
    await tester.pumpAndSettle();
    await tester.tap(card);
    await tester.pumpAndSettle();
    expect(tester.widget<ListTile>(find.byKey(const ValueKey('stylist-item-swap'))).enabled, isFalse);
    await tester.tapAt(const Offset(5, 5));
    await tester.pumpAndSettle();
  });

  testWidgets('semantic preview is one immutable bubble; final extends it only once', (tester) async {
    final entry = Entry()..semantic = StreamController<Json?>.broadcast();
    await entry.mount(tester);
    await entry.send(tester, 'Navrhni outfit do restauracie.');
    final request = entry.requests.single;
    expect(request['supportsSemanticStreamV1'], isTrue);
    final prefix = 'Na planovany cas bude 12 stupnov.';
    final doc = {'version': 1, 'chatId': request['chatId'], 'turnId': request['turnId'], 'status': 'streaming', 'prefix':prefix, 'text':prefix};
    entry.semantic!.add({...doc, 'chatId':'foreign'}); await tester.pump();
    expect(find.text(prefix), findsNothing);
    entry.semantic!.add(doc); await tester.pump();
    expect(find.text(prefix), findsOneWidget);
    entry.semantic!.add(doc); await tester.pump();
    expect(find.text(prefix), findsOneWidget);
    expect(entry.store.chats.values.single['messages'].toString(), isNot(contains(prefix)));
    final longer = '$prefix Zvolil som vhodne kusky.';
    entry.semantic!.add({...doc,'text':longer,'prefix':longer}); await tester.pump();
    expect(find.text(prefix), findsNothing); expect(find.text(longer), findsOneWidget);
    entry.semantic!.add(doc); await tester.pump();
    expect(find.text(longer), findsOneWidget);
    await entry.resolve(tester, answer(longer,ids:['dark-jeans','grey-sweater']));
    expect(find.text(prefix), findsNothing);
    expect(find.text('$prefix Zvolil som vhodne kusky.'), findsOneWidget);
    entry.semantic!.add(doc); await tester.pump();
    expect(find.text('$prefix Zvolil som vhodne kusky.'), findsOneWidget);
    expect(find.text(prefix), findsNothing);
    await entry.semantic!.close();
  });

  testWidgets('visible semantic text keeps its viewport when cards arrive', (tester) async {
    tester.view.physicalSize = const Size(440, 680);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    tester.view.viewInsets = const FakeViewPadding(bottom: 140);
    addTearDown(tester.view.resetViewInsets);
    final entry = Entry()..semantic = StreamController<Json?>.broadcast();
    await entry.mount(tester);
    await entry.send(tester,'Navrhni outfit do restauracie.');
    final request=entry.requests.single;
    final prefix='Farebny zaklad tejto kombinacie tvori modra a siva.';
    final doc={'version':1,'chatId':request['chatId'],'turnId':request['turnId'],'status':'streaming','prefix':prefix,'text':prefix};
    entry.semantic!.add(doc);await tester.pump();await tester.pump(const Duration(milliseconds:300));
    expect(find.text(prefix),findsOneWidget);
    final before=tester.getTopLeft(find.text(prefix)).dy;
    final reply='$prefix Tieto farby spolu ladia a vytvaraju elegantny kontrast. Vysledok je vhodny na prijemnu veceru.';
    await entry.resolve(tester,answer(reply,ids:['a','b','c','d','e']));
    expect(find.text(reply),findsOneWidget);
    final after=tester.getTopLeft(find.text(reply)).dy;
    expect((after-before).abs(),lessThan(24));
    await entry.semantic!.close();
  });

  testWidgets('a pending semantic preview cannot follow the user into a new chat', (tester) async {
    final entry = Entry()..semantic = StreamController<Json?>.broadcast();
    await entry.mount(tester);
    await entry.send(tester,'Navrhni outfit do restauracie.');
    final request=entry.requests.single;
    final prefix='Pripravil som kombinaciu.';
    final doc={'version':1,'chatId':request['chatId'],'turnId':request['turnId'],'status':'streaming','prefix':prefix,'text':prefix};
    entry.semantic!.add(doc);await tester.pump();
    expect(find.text(prefix),findsOneWidget);
    entry.store.chats['other-chat']={'title':'Iny chat','messages':[],'userMessageCount':0};
    notifications.replace(const StylistNotificationIntent(chatId:'other-chat'));
    await tester.pump(); await tester.pump(const Duration(milliseconds:300));
    expect(find.text(prefix),findsNothing);
    entry.semantic!.add(doc);entry.responses.first.complete(answer('$prefix Finalna odpoved.'));
    await tester.pumpAndSettle();
    expect(find.text(prefix),findsNothing);
    expect(find.text('$prefix Finalna odpoved.'),findsNothing);
    await entry.semantic!.close();
  });

  setUp(notifications.resetForTest);
  tearDown(notifications.resetForTest);

  final retryButton = find.byKey(const ValueKey('stylist-retry-outfit'));
  Json timeoutReply({bool retryable = true}) => {
    'ok': false, 'simpleAgent': true, 'v2': true, 'failClosed': true,
    'stylistComment': 'Vyber sa nepodarilo dokoncit. Outfit nemenim.',
    if (retryable) ...{
      'retryableOutfitTimeout': true,
      'outfitRetryExpiresAtMs': DateTime.now().add(const Duration(minutes: 5)).millisecondsSinceEpoch,
    },
  };

  testWidgets('confirmed outfit deadline offers a new explicit retry preserving outfit and references', (tester) async {
    final app = Entry();
    await app.mount(tester);
    await app.send(tester, 'Navrhni mi outfit');
    await app.resolve(tester, answer('Tu je outfit', ids: ['white-tee', 'grey-sweater']));
    await tester.tap(find.byTooltip('Priložiť zo šatníka'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Tmavé rifle'));
    await tester.tap(find.text('Sivý sveter'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Priložiť (2/6)'));
    await tester.pumpAndSettle();
    await app.send(tester, 'Zmen outfit podla tychto kuskov');
    await app.resolve(tester, timeoutReply());
    expect(app.requests.length, 2);
    expect(retryButton, findsOneWidget);
    await tester.enterText(find.byType(TextField), 'Nieco ine');
    await tester.pump();
    expect(retryButton, findsNothing);
    await tester.enterText(find.byType(TextField), '');
    await tester.pump();
    expect(retryButton, findsOneWidget);
    await tester.tap(retryButton);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 320));
    expect(app.requests.length, 3);
    expect(app.requests.last['message'], app.requests[1]['message']);
    expect(app.requests.last['referencedWardrobeItemIds'], ['dark-jeans', 'grey-sweater']);
    expect(app.requests.last['currentOutfitItemIds'], ['white-tee', 'grey-sweater']);
    expect(app.requests.last['notifyJobId'], isNot(app.requests[1]['notifyJobId']));
    expect(retryButton, findsNothing);
    await app.resolve(tester, answer('Hotovo', ids: ['white-tee', 'dark-jeans']));
    expect(retryButton, findsNothing);
    expect(app.requests.length, 3);
  });

  testWidgets('deadline offer expires without an automatic retry', (tester) async {
    final app = Entry();
    await app.mount(tester);
    await app.send(tester, 'Vyber mi outfit do mesta');
    await app.resolve(tester, timeoutReply());
    expect(retryButton, findsOneWidget);
    await tester.pump(const Duration(minutes: 5));
    expect(retryButton, findsNothing);
    expect(app.requests.length, 1);
  });

  for (final expired in [false, true]) {
    testWidgets('saved pending deadline is recovered without sending again (expired=$expired)', (tester) async {
      final app = Entry();
      app.store.chats['saved'] = {
        'title': 'Outfit',
        'pendingTextJobId': 'pending',
        'messages': [
          {'text': 'Zmen nohavice', 'isUser': true,
           'wardrobeReferences': [{'id': 'dark-jeans', 'name': 'Rifle'}]},
        ],
      };
      app.jobs['pending'] = {
        ...timeoutReply(),
        'sessionId': 'saved',
        if (expired) 'outfitRetryExpiresAtMs': DateTime.now().subtract(const Duration(minutes: 1)).millisecondsSinceEpoch,
      };
      await app.mount(tester);
      await app.openHistory(tester, 'Outfit');
      expect(app.requests, isEmpty);
      expect(app.deleted, ['pending']);
      expect(retryButton, expired ? findsNothing : findsOneWidget);
      await tester.tap(find.byTooltip('Nový chat'));
      await tester.pumpAndSettle();
      expect(retryButton, findsNothing);
      expect(app.requests, isEmpty);
    });
  }

  for (final expired in [false, true]) {
    testWidgets('two notification taps restore a pinned edit exactly once (expired=$expired)', (tester) async {
      final app = Entry();
      await app.mount(tester);
      await app.send(tester, 'Navrhni outfit na koncert.');
      const original = ['jacket', 'dark-jeans', 'grey-sweater'];
      await app.resolve(tester, answer('Pôvodný outfit.', ids: original));
      app.transport = (_) async => throw TimeoutException('offline');
      const edit = 'Túto bundu nechaj, ostatné zmeň.';
      await app.send(tester, edit);
      await tester.pump(const Duration(minutes: 3, seconds: 1));
      await tester.pumpAndSettle();
      expect(app.store.chats['chat-1']!['pendingTextJobId'], 'job-2');
      expect(retryButton, findsNothing);
      app.transport = null;
      app.jobs['job-2'] = {
        ...timeoutReply(),
        'sessionId': 'chat-1',
        if (expired) 'outfitRetryExpiresAtMs': DateTime.now().millisecondsSinceEpoch - 1,
      };
      const tap = StylistNotificationIntent(jobId: 'job-2', chatId: 'chat-1');
      for (var i = 0; i < 2; i++) {
        notifications.replace(tap);
        await tester.pumpAndSettle();
      }
      expect(app.requests, hasLength(2));
      expect(app.deleted.where((id) => id == 'job-2'), hasLength(1));
      final messages = app.store.chats['chat-1']!['messages'] as List;
      expect(messages.where((m) => m['sourceJobId'] == 'job-2'), hasLength(1));
      expect(messages.where((m) => m['text'] == edit), hasLength(1));
      expect(retryButton, expired ? findsNothing : findsOneWidget);
      if (expired) return;
      await tester.tap(retryButton);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 320));
      expect(app.requests, hasLength(3));
      final sent = app.requests.last;
      expect(sent['v2SessionId'], 'chat-1');
      expect(sent['turnId'], 'job-3');
      expect(sent['notifyJobId'], 'job-3');
      expect(sent['currentOutfitItemIds'], original);
      expect(sent['message'], edit);
      await tester.pump(const Duration(milliseconds: 400));
      expect(waiting, findsOneWidget);
      expect(retryButton, findsNothing);
      await app.resolve(tester, answer('Bunda ostala.', ids: ['jacket', 'other-jeans', 'white-tee']));
      expect(find.text('Bunda ostala.'), findsOneWidget);
    });
  }

  for (final photo in [false, true]) {
    testWidgets('a saved retry retains exact catalog references and excludes photo conversations (photo=$photo)', (tester) async {
      final app = Entry();
      const edit = 'Zmeň outfit podľa týchto kúskov.';
      app.store.chats['saved'] = {
        'title': 'Outfit',
        'pendingTextJobId': 'pending',
        if (photo) 'photoStage': 'discussing',
        'messages': [
          {
            'isUser': true, 'text': edit,
            'wardrobeReferences': [
              {'id': 'dark-jeans', 'name': 'Rifle'},
              {'id': 'grey-sweater', 'name': 'Sveter'},
            ],
          },
        ],
      };
      app.jobs['pending'] = {...timeoutReply(), 'sessionId': 'saved'};
      await app.mount(tester);
      await app.openHistory(tester, 'Outfit');
      expect(app.requests, isEmpty);
      if (photo) {
        expect(retryButton, findsNothing);
        return;
      }
      expect(find.text('Skúsiť znova'), findsOneWidget);
      await tester.tap(retryButton);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 320));
      final sent = app.requests.single;
      expect(sent['message'], edit);
      expect(sent['v2SessionId'], 'saved');
      expect(sent['notifyJobId'], isNot('pending'));
      expect(sent['referencedWardrobeItemIds'], ['dark-jeans', 'grey-sweater']);
      await app.resolve(tester, answer('Hotovo.', ids: ['dark-jeans', 'grey-sweater']));
    });
  }

  testWidgets('ordinary failure does not offer a paid retry', (tester) async {
    final app = Entry();
    await app.mount(tester);
    await app.send(tester, 'Vyber mi outfit do mesta');
    await app.resolve(tester, timeoutReply(retryable: false));
    expect(retryButton, findsNothing);
    expect(app.requests.length, 1);
  });

  testWidgets(
    'composer attaches two exact wardrobe references without changing active outfit',
    (tester) async {
      final app = Entry();
      await app.mount(tester);
      await tester.tap(find.byTooltip('Priložiť zo šatníka'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Tmavé rifle'));
      await tester.tap(find.text('Sivý sveter'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Priložiť (2/6)'));
      await tester.pumpAndSettle();
      expect(
        find.byKey(const ValueKey('stylist-reference-preview-dark-jeans')),
        findsOneWidget,
      );
      expect(
        find.byKey(const ValueKey('stylist-reference-preview-grey-sweater')),
        findsOneWidget,
      );
      await app.send(tester, 'Potrebujem niečo k týmto rifliam.');
      expect(app.requests.single['referencedWardrobeItemIds'], [
        'dark-jeans',
        'grey-sweater',
      ]);
      expect(app.requests.single['currentOutfitItemIds'], isEmpty);
      expect(
        find.byKey(const ValueKey('stylist-reference-preview-dark-jeans')),
        findsNothing,
      );
      final chat = app.store.chats.values.single;
      final messages = chat['messages'] as List;
      final userTurn = messages
          .whereType<Map>()
          .where((entry) => entry['isUser'] == true)
          .single;
      expect(
        (userTurn['wardrobeReferences'] as List).map((item) => item['id']),
        ['dark-jeans', 'grey-sweater'],
      );
      final body = <String, dynamic>{
        'reply': 'K rifliam a svetru skús svetlejší kabát.',
        'simpleAgent': true,
      };
      await app.resolve(tester, body);
    },
  );

  testWidgets('history does not apply or delete a job from another chat', (
    tester,
  ) async {
    final app = Entry();
    app.store.chats['saved'] = {
      'title': 'Rozpracovaný chat',
      'pendingTextJobId': 'pending',
      'messages': [
        {'text': 'Poradíš mi?', 'isUser': true},
      ],
    };
    app.jobs['pending'] = answer('Cudzia odpoveď.', chatId: 'different');
    await app.mount(tester);
    await app.openHistory(tester, 'Rozpracovaný chat');
    expect(waiting, findsNothing);
    expect(find.text('Cudzia odpoveď.'), findsNothing);
    expect(app.store.chats['saved']!['messages'], hasLength(1));
    expect(app.deleted, isEmpty);
  });

  testWidgets(
    'a failed notification read keeps the pending job for a second tap',
    (tester) async {
      final app = Entry()..jobStreamOffline = true;
      app.store.chats['saved'] = {
        'title': 'Rozpracovaný chat',
        'pendingTextJobId': 'late',
        'messages': [
          {'text': 'Poradíš mi?', 'isUser': true},
        ],
      };
      app.jobs['late'] = answer('Skús modrú.', chatId: 'saved');
      await app.mount(tester);
      const tap = StylistNotificationIntent(jobId: 'late', chatId: 'saved');
      notifications.replace(tap);
      await tester.pumpAndSettle();
      expect(waiting, findsNothing);
      expect(app.deleted, isEmpty);
      expect(app.store.chats['saved']!['messages'], hasLength(1));
      expect(app.store.chats['saved']!['pendingTextJobId'], 'late');
      expect(notifications.wasHydrationHandled(tap.dedupeKey), isFalse);
      app.jobStreamOffline = false;
      notifications.replace(tap);
      await tester.pumpAndSettle();
      notifications.replace(tap);
      await tester.pumpAndSettle();
      expect(waiting, findsNothing);
      expect(find.text('Skús modrú.'), findsOneWidget);
      expect(app.store.chats['saved']!['messages'], hasLength(2));
      expect(app.store.chats['saved']!['messages'].last['sourceJobId'], 'late');
      expect(app.store.chats['saved']!['pendingTextJobId'], isNull);
      expect(app.deleted, ['late']);
      expect(app.requests, isEmpty);
    },
  );

  for (final wrongThread in [false, true]) {
    testWidgets(
      'interrupted callable recovers only its own late reply, mismatched job $wrongThread',
      (tester) async {
        final app = Entry();
        app.transport = (_) async => throw TimeoutException('offline');
        if (wrongThread) {
          app.jobs['job-1'] = answer('Cudzia odpoveď.', chatId: 'different');
        }
        await app.mount(tester);
        await app.send(tester, 'Pomôžeš s farbami?');
        await tester.pump(const Duration(minutes: 3, seconds: 1));
        await tester.pumpAndSettle();
        await tester.pump(const Duration(seconds: 1));
        expect(waiting, findsNothing);
        expect(find.text('Cudzia odpoveď.'), findsNothing);
        expect(app.deleted, isEmpty);
        expect(app.store.chats['chat-1']!['pendingTextJobId'], 'job-1');
        expect(app.store.chats['chat-1']!['messages'], hasLength(1));

        app.jobs['job-1'] = answer('Skús bielu.', chatId: 'chat-1');
        const tap = StylistNotificationIntent(jobId: 'job-1', chatId: 'chat-1');
        notifications.replace(tap);
        await tester.pumpAndSettle();
        notifications.replace(tap);
        await tester.pumpAndSettle();
        expect(find.text('Skús bielu.'), findsOneWidget);
        expect(app.store.chats['chat-1']!['messages'], hasLength(2));
        expect(
          app.store.chats['chat-1']!['messages'].last['sourceJobId'],
          'job-1',
        );
        expect(app.store.chats['chat-1']!['pendingTextJobId'], isNull);
        expect(app.deleted, ['job-1']);
      },
    );
  }

  testWidgets('a local greeting creates one complete thread without a job', (
    tester,
  ) async {
    final app = Entry();
    await app.mount(tester);
    await app.send(tester, 'Ahoj!');
    await tester.pumpAndSettle();
    await tester.pump(const Duration(seconds: 1));
    expect(find.text('Ahoj! Ako ti môžem pomôcť?'), findsOneWidget);
    expect(app.requests, isEmpty);
    expect(app.jobSerial, 0);
    expect(app.deleted, isEmpty);
    expect(app.store.writes, 1);
    expect(app.store.chats.values.single['messages'], hasLength(2));
  });

  testWidgets(
    'one waiting bubble, a shared comment, exact swaps and a clean new chat',
    (tester) async {
      final app = Entry();
      await app.mount(tester);
      await app.send(tester, 'Navrhni outfit.');
      expect(waiting, findsOneWidget);
      final initialBubble = tester.element(waiting);
      expect(find.textContaining(StylistWaitingCopy.outfit), findsOneWidget);
      expect(find.textContaining(StylistWaitingCopy.longWait), findsNothing);
      await tester.pump(const Duration(seconds: 12));
      expect(waiting, findsOneWidget);
      expect(tester.element(waiting), same(initialBubble));
      expect(find.textContaining(StylistWaitingCopy.longWait), findsOneWidget);
      expect(app.requests, hasLength(1));
      expect(app.store.chats['chat-1']!['messages'], hasLength(1));
      expect(app.store.chats['chat-1']!['pendingTextJobId'], 'job-1');
      expect(app.requests.single['v2SessionId'], 'chat-1');
      await app.resolve(
        tester,
        answer('K sebe ladia.', ids: ['jacket', 'pants', 'shoes']),
      );
      expect(find.text('K sebe ladia.'), findsOneWidget);
      expect(find.textContaining('Samostatný dôvod'), findsNothing);
      expect(app.lookups, containsAll(['jacket', 'pants', 'shoes']));
      expect(find.byType(StylistSuggestedOutfitList), findsOneWidget);
      await app.send(tester, 'Tá bunda sa mi páči, ostatné zmeň.');
      expect(app.requests.last['currentOutfitItemIds'], [
        'jacket',
        'pants',
        'shoes',
      ]);
      await app.resolve(
        tester,
        answer('Bunda zostáva.', ids: ['jacket', 'pants2', 'shoes2']),
      );
      await tester.tap(find.byTooltip('Nový chat'));
      await tester.pumpAndSettle();
      await app.send(tester, 'Iný outfit.');
      expect(app.requests.last['v2SessionId'], 'chat-2');
      expect(app.requests.last.containsKey('previousV2SessionId'), isFalse);
      expect(app.requests.last['currentOutfitItemIds'], isEmpty);
      await app.resolve(tester, answer('Nový výber.', ids: ['dress', 'heels']));
      await app.openHistory(tester, 'Navrhni outfit.');
      await app.send(tester, 'Vymeň nohavice.');
      expect(app.requests.last['v2SessionId'], 'chat-1');
      expect(app.requests.last['currentOutfitItemIds'], [
        'jacket',
        'pants2',
        'shoes2',
      ]);
      await app.resolve(
        tester,
        answer('Iné nohavice.', ids: ['jacket', 'pants', 'shoes2']),
      );
      expect(app.deleted, ['job-1', 'job-2', 'job-3', 'job-4']);
      expect(app.store.writes, 8);
    },
  );

  testWidgets(
    'a delayed write acknowledgement never blocks the next callable',
    (tester) async {
      final app = Entry();
      await app.mount(tester);
      app.store.ack = Completer<void>();
      await app.send(tester, 'Pomôž s farbami.');
      await app.resolve(tester, answer('Skús sivú.'));
      expect(app.deleted, isEmpty);
      await app.send(tester, 'A modrá?');
      final sent = app.requests.length;
      app.store.ack!.complete();
      await tester.pump();
      await app.resolve(tester, answer('Aj modrá sa hodí.'));
      expect(sent, 2);
      expect(app.deleted, containsAll(['job-1', 'job-2']));
    },
  );

  testWidgets(
    'a job-only tap finds its saved thread, including a repeated sentence',
    (tester) async {
      final app = Entry();
      app.store.chats['saved'] = {
        'title': 'Uložený chat',
        'pendingTextJobId': 'latest',
        'messages': [
          {'text': 'Pomôž mi.', 'isUser': true},
          {'text': 'Skús modrú.', 'isUser': false, 'sourceJobId': 'old'},
          {'text': 'Zopakuj tip.', 'isUser': true},
        ],
      };
      app.jobs['latest'] = answer('Skús modrú.', chatId: 'saved');
      await app.mount(tester);
      await app.send(tester, 'Iná otázka.');
      await app.resolve(tester, answer('Prvá odpoveď.'));
      const intent = StylistNotificationIntent(jobId: 'latest');
      notifications.replace(intent);
      await tester.pumpAndSettle();
      notifications.replace(intent);
      await tester.pumpAndSettle();
      expect(waiting, findsNothing);
      expect(find.text('Skús modrú.'), findsNWidgets(2));
      expect(find.text('Prvá odpoveď.'), findsNothing);
      expect(app.deleted.where((id) => id == 'latest'), hasLength(1));
      expect(app.store.chats['saved']!['pendingTextJobId'], isNull);
      expect(app.store.chats['chat-1']!['messages'], hasLength(2));
    },
  );

  testWidgets(
    'independent compromise cards never become the active outfit on reopen',
    (tester) async {
      final app = Entry();
      await app.mount(tester);
      await app.send(tester, 'Do lesa.');
      await app.resolve(
        tester,
        answer('Chýba obuv.', ids: ['tee', 'pants'], independent: true),
      );
      await tester.tap(find.byTooltip('Nový chat'));
      await tester.pumpAndSettle();
      await app.openHistory(tester, 'Do lesa.');
      await app.send(tester, 'Čo mi chýba?');
      expect(app.requests.last['currentOutfitItemIds'], isEmpty);
      await app.resolve(tester, answer('Vhodná obuv.'));
    },
  );
}
