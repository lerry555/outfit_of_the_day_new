import 'dart:io';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:outfitofTheDay/Services/stylist_simple_agent_service_v1.dart';
import 'package:outfitofTheDay/Services/hourly_weather_service.dart';
import 'package:outfitofTheDay/screens/stylist_chat_screen.dart';
import 'package:outfitofTheDay/widgets/stylist_quick_reply_buttons.dart';

Map<String, dynamic> _item(String id, String name) => <String, dynamic>{
  'id': id,
  'name': name,
  'canonicalType': 'fixture_type',
  'canonicalFamily': 'fixture_family',
  'bodySlots': const <String>['upper_body'],
  'layerPosition': 'base',
  'colorProfile': const <String, dynamic>{
    'primary': <String, dynamic>{'family': 'blue'},
  },
};

void main() {
  testWidgets('yes and no quick replies emit ordinary chat messages', (
    tester,
  ) async {
    String? selected;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: SizedBox(
            width: 280,
            child: StylistQuickReplyButtons(
              onSelected: (value) => selected = value,
            ),
          ),
        ),
      ),
    );

    await tester.tap(find.byKey(const ValueKey('stylist-quick-reply-yes')));
    expect(selected, 'Áno');
    await tester.tap(find.byKey(const ValueKey('stylist-quick-reply-no')));
    expect(selected, 'Nie');
  });

  testWidgets('quick replies fit a narrow phone bubble without overflow', (
    tester,
  ) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: SizedBox(
            width: 180,
            child: StylistQuickReplyButtons(onSelected: (_) {}),
          ),
        ),
      ),
    );
    expect(find.text('Áno'), findsOneWidget);
    expect(find.text('Nie'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  test('quick replies are shown only for the latest actionable assistant turn', () {
    bool visible({
      String mode = 'yes_no',
      bool isUser = false,
      bool isLatest = true,
      bool isSending = false,
      bool hasPendingImage = false,
      bool photoActive = false,
      bool hasAlternativeActions = false,
    }) => shouldShowStylistQuickReplies(
      quickReplyMode: mode,
      isUser: isUser,
      isLatest: isLatest,
      isSending: isSending,
      hasPendingImage: hasPendingImage,
      isPhotoConversationActive: photoActive,
      hasAlternativeActions: hasAlternativeActions,
    );

    expect(visible(), isTrue);
    expect(visible(mode: 'none'), isFalse);
    expect(visible(isUser: true), isFalse);
    expect(visible(isLatest: false), isFalse);
    expect(visible(isSending: true), isFalse);
    expect(visible(hasPendingImage: true), isFalse);
    expect(visible(photoActive: true), isFalse);
    expect(visible(mode: 'photo_yes_no', photoActive: true), isTrue);
    expect(visible(mode: 'photo_yes_no'), isFalse);
    expect(visible(mode: 'photo_yes_no', photoActive: true, isSending: true), isFalse);
    expect(visible(hasAlternativeActions: true), isFalse);
  });

  test('server quick-reply mode survives parsing and chat persistence', () {
    final result = StylistSimpleAgentResultV1.fromCallableData({
      'simpleAgent': true,
      'stylistComment': 'Chceš poradiť, akú obuv hľadať?',
      'resultingOutfitItemIds': const <String>[],
      'displayItemIds': const <String>[],
      'outfitChanged': false,
      'resultingOutfitItems': const <Map<String, dynamic>>[],
      'displayItems': const <Map<String, dynamic>>[],
      'quickReplyMode': 'yes_no',
    });
    expect(result.quickReplyMode, 'yes_no');
    expect(result.toUiResponse()['quickReplyMode'], 'yes_no');

    final restored = StylistChatMessage.fromMap(
      StylistChatMessage(
        text: result.stylistComment,
        isUser: false,
        quickReplyMode: result.quickReplyMode,
      ).toMap(),
    );
    expect(restored.quickReplyMode, 'yes_no');
  });

  test('old, malformed and fail-closed results never invent quick replies', () {
    Map<String, dynamic> result({Object? mode}) => <String, dynamic>{
      'simpleAgent': true,
      'stylistComment': 'Rozumiem 🙂',
      'resultingOutfitItemIds': const <String>[],
      'displayItemIds': const <String>[],
      'outfitChanged': false,
      'resultingOutfitItems': const <Map<String, dynamic>>[],
      'displayItems': const <Map<String, dynamic>>[],
      if (mode != null) 'quickReplyMode': mode,
    };

    expect(
      StylistSimpleAgentResultV1.fromCallableData(result()).quickReplyMode,
      'none',
    );
    expect(
      StylistSimpleAgentResultV1.fromCallableData(
        result(mode: 'unsupported'),
      ).quickReplyMode,
      'none',
    );
    final failed = StylistSimpleAgentServiceV1.normalizeJobResult({
      'simpleAgent': true,
      'failClosed': true,
      'stylistComment': 'Aktuálny outfit nemením.',
      'quickReplyMode': 'yes_no',
    });
    expect(failed['quickReplyMode'], 'none');
  });

  test('shopping handoff survives background job normalization', () {
    final normalized = StylistSimpleAgentServiceV1.normalizeJobResult({
      'action': 'ASK_PERMISSION_TO_SHOP',
      'reply': 'Chceš, aby som pozrel možnosti v obchodoch?',
      'messageAttachments': <Map<String, dynamic>>[
        {
          'kind': 'shopping_clarification',
          'clarificationType': 'SHOPPING_PERMISSION',
          'options': <String>['SHOPPING', 'NO_THANKS'],
        },
      ],
      'shoppingContextPatch': <String, dynamic>{
        'activeClarification': 'SHOPPING_PERMISSION',
        'pendingNeedText': 'turistické topánky',
      },
    });
    expect(normalized['action'], 'ASK_PERMISSION_TO_SHOP');
    expect(normalized['messageAttachments'], isNotEmpty);
    expect(
      (normalized['shoppingContextPatch'] as Map)['activeClarification'],
      'SHOPPING_PERMISSION',
    );
  });

  test('text-only explanation retains full outfit state without restoring item cards', () {
    final items = [_item('top', 'Tričko'), _item('jeans', 'Rifle'), _item('shoes', 'Tenisky')];
    final result = StylistSimpleAgentResultV1.fromCallableData({
      'simpleAgent': true, 'stylistComment': 'Rifle zakryjú nohy; over si voľnosť pohybu.',
      'resultingOutfitItemIds': ['top', 'jeans', 'shoes'], 'displayItemIds': [],
      'outfitChanged': false, 'outfitRequested': false,
      'resultingOutfitItems': items, 'displayItems': [],
    });
    expect(result.ok, isTrue);
    expect(result.displayItems, isEmpty);
    final message = StylistChatMessage(text: result.stylistComment, isUser: false,
      suggestedItems: result.displayItems, resultingOutfitItems: result.resultingOutfitItems);
    final restored = StylistChatMessage.fromMap(
      Map<String, dynamic>.from(jsonDecode(jsonEncode(message.toMap())) as Map));
    expect(restored.suggestedItems, isEmpty);
    expect(restored.resultingOutfitItems.map((item) => item['id']), ['top', 'jeans', 'shoes']);
    expect(result.toUiResponse()['displayItems'], isEmpty);
  });

  test('partial outfit with honest footwear gap survives parsing and chat persistence', () {
    final items = [_item('top', 'Tričko'), _item('bottom', 'Nohavice')];
    const warning = 'Na mokrý terén ti chýba vhodná obuv; doplň turistický pár.';
    final result = StylistSimpleAgentResultV1.fromCallableData({
      'simpleAgent': true,
      'stylistComment': warning,
      'resultingOutfitItemIds': ['top', 'bottom'],
      'displayItemIds': ['top', 'bottom'],
      'outfitChanged': true,
      'resultingOutfitItems': items,
      'displayItems': items,
      'footwearAssessment': {
        'use': 'terrain', 'weatherWindow': 'morning',
        'status': 'missing', 'message': warning,
      },
    });
    expect(result.ok, isTrue);
    expect(result.failClosed, isFalse);
    final message = StylistChatMessage(text: result.stylistComment,
      isUser: false, suggestedItems: result.displayItems,
      resultingOutfitItems: result.resultingOutfitItems);
    final restored = StylistChatMessage.fromMap(
      Map<String, dynamic>.from(jsonDecode(jsonEncode(message.toMap())) as Map));
    expect(restored.text, warning);
    expect(restored.resultingOutfitItems.map((item) => item['id']), ['top', 'bottom']);
    expect(restored.suggestedItems.map((item) => item['id']), ['top', 'bottom']);
  });

  test('weather snapshots retain original hourly codes independently of UI labels', () {
    final codes = List<int?>.filled(24, null)..[8] = 75;
    final snapshot = OutfitWeatherDaySnapshot(
      cityName: 'Martin', date: DateTime(2026, 12, 3),
      morningTempC: -2, noonTempC: 3, eveningTempC: 0, minTempC: -3, maxTempC: 3,
      willRain: false, rainTimeText: null, outfitWhyWeatherNote: '',
      morningRainSegment: false, afternoonRainSegment: false, eveningRainSegment: false,
      isWindy: false, summaryText: '', fromOpenMeteo: true,
      mainChipTempC: 3, mainChipBasis: 'fixture', mainChipHour: 14,
      briefingMorningCondition: 'Oblačno', briefingAfternoonCondition: 'Oblačno',
      briefingEveningCondition: 'Oblačno', hourlyWeatherCodeByLocalHour: codes,
    );
    expect(snapshot.hourlyWeatherCodeByLocalHour?[8], 75);
    expect(snapshot.hourlyWeatherCodeByLocalHour?[9], isNull);
    final source = File('lib/screens/stylist_chat_screen.dart').readAsStringSync();
    final start = source.indexOf('Map<String, dynamic> _snapshotToWeatherContext(');
    final end = source.indexOf('Future<void> _ensureWeatherContext()', start);
    final transport = source.substring(start, end);
    expect(transport, contains("'hourlyWeatherCodeByLocalHour': snapshot.hourlyWeatherCodeByLocalHour"));
    expect(transport, contains("'hourlyTempCByLocalHour': snapshot.hourlyTempCByLocalHour"));
    final weatherSource = File('lib/Services/hourly_weather_service.dart').readAsStringSync();
    expect(weatherSource, contains('hourlyWeatherCodeByLocalHour: _hourlyWeatherCodeMap(weather.points)'));
    expect(weatherSource, contains('hourlyWeatherCodeByLocalHour: _hourlyWeatherCodeMap(points)'));
  });

  test('selection reason survives callable parsing and persisted chat restoration', () {
    final piece = _item('jeans', 'Rifle')
      ..['stylistSelectionReason'] = 'Rifle kvôli chladnejšiemu ránu.';
    final result = StylistSimpleAgentResultV1.fromCallableData({
      'simpleAgent': true,
      'stylistComment': 'Outfit na celý deň.',
      'resultingOutfitItemIds': ['jeans'],
      'displayItemIds': ['jeans'],
      'outfitChanged': true,
      'resultingOutfitItems': [piece],
      'displayItems': [piece],
    });
    final message = StylistChatMessage(
      text: result.stylistComment,
      isUser: false,
      resultingOutfitItems: result.resultingOutfitItems,
    );
    final restored = StylistChatMessage.fromMap(
      Map<String, dynamic>.from(jsonDecode(jsonEncode(message.toMap())) as Map),
    );
    expect(restored.resultingOutfitItems.single['stylistSelectionReason'],
        'Rifle kvôli chladnejšiemu ránu.');
    expect(restored.text, 'Outfit na celý deň.');
  });

  test('validated result preserves backend ID order for state and display', () {
    final data = <String, dynamic>{
      'simpleAgent': true,
      'stylistComment': 'Vymenil som iba spodok.',
      'resultingOutfitItemIds': const <String>[
        'blue-top',
        'shorts',
        'white-shoes',
      ],
      'displayItemIds': const <String>['shorts'],
      'outfitChanged': true,
      'resultingOutfitItems': <Map<String, dynamic>>[
        _item('white-shoes', 'biele tenisky'),
        _item('blue-top', 'modré tričko'),
        _item('shorts', 'krátke gate'),
      ],
      'displayItems': <Map<String, dynamic>>[_item('shorts', 'krátke gate')],
    };

    final result = StylistSimpleAgentResultV1.fromCallableData(data);
    expect(result.resultingOutfitItemIds, [
      'blue-top',
      'shorts',
      'white-shoes',
    ]);
    expect(result.resultingOutfitItems.map((item) => item['id']), [
      'blue-top',
      'shorts',
      'white-shoes',
    ]);
    expect(result.displayItemIds, ['shorts']);
    expect(result.displayItems.single['id'], 'shorts');
    expect(result.outfitChanged, isTrue);
  });

  test('invented or mismatched materialized IDs fail closed on the client', () {
    expect(
      () => StylistSimpleAgentResultV1.fromCallableData(<String, dynamic>{
        'simpleAgent': true,
        'stylistComment': 'Hotovo.',
        'resultingOutfitItemIds': const <String>['blue-top', 'invented'],
        'displayItemIds': const <String>['invented'],
        'outfitChanged': true,
        'resultingOutfitItems': <Map<String, dynamic>>[
          _item('blue-top', 'modré tričko'),
        ],
        'displayItems': <Map<String, dynamic>>[
          _item('invented', 'vymyslený kus'),
        ],
      }),
      throwsFormatException,
    );
  });

  test(
    'explicit server fail-closed result cannot mutate client outfit state',
    () {
      final normalized = StylistSimpleAgentServiceV1.normalizeJobResult(
        const <String, dynamic>{
          'simpleAgent': true,
          'failClosed': true,
          'stylistComment': 'Aktuálny outfit nemením.',
        },
      );
      expect(normalized['ok'], isFalse);
      expect(normalized['failClosed'], isTrue);
      expect(normalized['resultingOutfitItems'], isEmpty);
      expect(normalized['displayItems'], isEmpty);
      expect(normalized['outfitChanged'], isFalse);
    },
  );

  test(
    'ordinary Brain V1 UI turn bypasses every legacy outfit interpreter',
    () {
      final source = File(
        'lib/screens/stylist_chat_screen.dart',
      ).readAsStringSync();
      final start = source.indexOf('Future<void> _sendMessage() async');
      final end = source.indexOf('Future<void> _showImageSourceSheet()', start);
      expect(start, greaterThanOrEqualTo(0));
      expect(end, greaterThan(start));
      final scope = source.substring(start, end);
      expect(scope, contains('_stylistSimpleAgentService.sendTurn'));
      expect(scope, contains('_handleSimpleAgentResponse(response)'));
      expect(scope, isNot(contains('StylistSwapRequest')));
      expect(scope, isNot(contains('explicit_swap')));
      expect(scope, isNot(contains('outfitDirective')));
      expect(scope, isNot(contains('StylistOutfitDirectiveGuard')));
      expect(scope, isNot(contains('OutfitEditPlan')));
      expect(scope, isNot(contains('_stylistChatOutfitService')));
      expect(scope, isNot(contains('RegExp(')));
      expect(scope, isNot(contains('_handleAssistantResponse(')));
    },
  );


  test('nonmutating server wardrobe cards are shown without replacing the outfit', () {
    final data = <String, dynamic>{
      'v2': true,
      'simpleAgent': true,
      'failClosed': false,
      'action': 'show_items',
      'stylistComment': 'Najbližšia dostupná zostava. Dokúp vhodnú turistickú obuv.',
      'resultingOutfitItemIds': ['retained-top'],
      'resultingOutfitItems': [_item('retained-top', 'pôvodný vrch')],
      'displayItemIds': ['boots'],
      'displayItems': [
        {
          ..._item('boots', 'Zimné čižmy'),
          'stylistSelectionReason': 'Najbližšia voľba, nie na túto trasu.',
        },
      ],
      'outfitChanged': false,
    };

    final response = StylistSimpleAgentResultV1.fromCallableData(data);
    expect(response.outfitChanged, isFalse);
    expect(response.resultingOutfitItemIds, ['retained-top']);
    expect(response.displayItemIds, ['boots']);
    expect(response.displayItems.single['stylistSelectionReason'],
        contains('nie na túto trasu'));
    final job = StylistSimpleAgentServiceV1.normalizeJobResult(data);
    expect(job['failClosed'], isFalse);
    expect(job['displayItemIds'], ['boots']);
    expect(job['resultingOutfitItemIds'], ['retained-top']);

    expect(() => StylistSimpleAgentResultV1.fromCallableData({
      ...data,
      'outfitChanged': true,
    }), throwsFormatException);
    expect(() => StylistSimpleAgentResultV1.fromCallableData({
      ...data,
      'action': 'generate_outfit',
    }), throwsFormatException);
    expect(() => StylistSimpleAgentResultV1.fromCallableData({
      ...data,
      'displayItems': [_item('wrong-id', 'iný kus')],
    }), throwsFormatException);
  });
}
