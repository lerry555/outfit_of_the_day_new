import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:outfitofTheDay/widgets/stylist_suggested_item_card.dart';
import 'package:outfitofTheDay/widgets/stylist_wardrobe_reference_picker.dart';
import 'package:outfitofTheDay/Services/stylist_simple_agent_service_v1.dart';
import 'package:outfitofTheDay/screens/stylist_chat_screen.dart';
import 'package:outfitofTheDay/models/stylist_style_consultation.dart';
import 'package:outfitofTheDay/widgets/stylist_style_consultation_card.dart';

void main() {
  final items = [
    for (var index = 1; index <= 6; index++)
      {'id': 'i$index', 'name': 'Garment $index'},
  ];
  final metadata = {
    'intro': 'Tento styl ti sadne.',
    'bestItemIds': ['i1', 'i2', 'i3', 'i4', 'i5'],
    'compromiseItemIds': ['i6'],
    'recommendedText': 'Dopln sako.',
    'offerPrompt': 'Chces ukazkovy outfit?',
  };
  Map<String, dynamic> response() => {
    'v2': true,
    'action': 'show_items',
    'simpleAgent': true,
    'ok': true,
    'failClosed': false,
    'stylistComment': 'Fallback reply.',
    'resultingOutfitItemIds': <String>[],
    'resultingOutfitItems': [],
    'displayItemIds': items.map((item) => item['id']).toList(),
    'displayItems': items,
    'outfitChanged': false,
    'styleConsultation': metadata,
  };
  test(
    'structured consultation survives DTO, history, and notification copy',
    () {
      final dto = StylistSimpleAgentResultV1.fromCallableData(response());
      expect(dto.styleConsultation?.bestItemIds, metadata['bestItemIds']);
      final message = StylistChatMessage.fromMap({
        ...dto.toUiResponse(),
        'text': dto.stylistComment,
        'isUser': false,
        'independentDisplay': true,
      });
      final restored = StylistChatMessage.fromMap(
        message.copyWith(sourceJobId: 'job1').toMap(),
      );
      expect(restored.styleConsultation?.toMap(), metadata);
      expect(restored.text, 'Fallback reply.');
      expect(restored.independentDisplay, isTrue);
      expect(restored.resultingOutfitItems, isEmpty);
    },
  );
  test('malformed group IDs fail safely and preserve plain reply', () {
    final raw = response()
      ..['styleConsultation'] = {
        ...metadata,
        'bestItemIds': ['foreign'],
      };
    final result = StylistSimpleAgentResultV1.fromCallableData(raw);
    expect(result.styleConsultation, isNull);
    expect(result.stylistComment, 'Fallback reply.');
    expect(result.displayItems.length, 6);
  });
  test('empty wardrobe consultation can still offer an example', () {
    final raw = response()
      ..['action'] = 'chat'
      ..['displayItems'] = []
      ..['displayItemIds'] = []
      ..['styleConsultation'] = {
        ...metadata,
        'bestItemIds': [],
        'compromiseItemIds': [],
      };
    expect(
      StylistSimpleAgentResultV1.fromCallableData(raw).styleConsultation,
      isNotNull,
    );
  });
  testWidgets(
    'approved catalog thumbnail resolves Firestore snapshot without id',
    (tester) async {
      const source = 'wardrobe/account/source.jpg';
      final document = <String, dynamic>{
        'storagePath': source,
        'imageUrl': 'https://example.test/original.jpg',
        'catalogPhoto': {
          'state': 'APPROVED',
          'displayEligible': true,
          'sourceOwnerId': 'account',
          'sourceStoragePath': source,
          'sourceSha256': '1' * 64,
          'candidateStoragePath':
              'wardrobe_ai_candidates/account/shirt/q/out.png',
          'candidateSha256': '2' * 64,
          'candidateImageUrl': 'https://example.test/approved.png',
          'cutoutVersion': 'contrast-v2',
          'catalogInputSha256': '3' * 64,
          'validation': {
            'overallVerdict': 'PASS',
            'catalogQualityVerdict': 'PASS',
            'practicalRecognizabilityVerdict': 'ACCEPT',
          },
        },
      };
      expect(document.containsKey('id'), isFalse);
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Row(
              children: [
                StylistSavedWardrobeReferenceThumbnail(
                  item: const {'id': 'shirt'},
                  watchItem: (_) => Stream.value(document),
                ),
                StylistSavedWardrobeReferenceThumbnail(
                  item: const {'id': 'different'},
                  watchItem: (_) => Stream.value(document),
                ),
              ],
            ),
          ),
        ),
      );
      await tester.pump();
      final thumbnail = tester.widget<StylistCatalogThumbnail>(
        find.byType(StylistCatalogThumbnail),
      );
      expect(thumbnail.image.url, 'https://example.test/approved.png');
      expect(
        thumbnail.image.storagePath,
        'wardrobe_ai_candidates/account/shirt/q/out.png',
      );
      final rendered = tester.widget<Image>(find.byType(Image));
      final provider = rendered.image as ResizeImage;
      expect((provider.imageProvider as NetworkImage).url, thumbnail.image.url);
      // Mismatched identity cannot display the catalog or original image.
      expect(find.byType(StylistCatalogThumbnail), findsOneWidget);
      expect(document.containsKey('__id'), isFalse);
    },
  );
  testWidgets(
    'four compact tiles per row wrap, use catalog watcher and send ordinary replies',
    (tester) async {
      final watched = <String>{};
      final tapped = <String>[];
      final replies = <String>[];
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Align(
              alignment: Alignment.topLeft,
              child: SizedBox(
                width: 350,
                child: StylistStyleConsultationCard(
                  consultation: StylistStyleConsultation.parse(
                    metadata,
                    items.map((item) => item['id']!),
                  )!,
                  items: items,
                  watchItem: (id) {
                    watched.add(id);
                    return Stream.value(null);
                  },
                  onItemTap: (item) => tapped.add(item['id'] as String),
                  onQuickReply: replies.add,
                ),
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(watched, items.map((item) => item['id']).toSet());
      expect(find.byType(Wrap), findsNWidgets(2));
      final first = tester.getTopLeft(
        find.byKey(const ValueKey('consultation-tile-i1')),
      );
      final fourth = tester.getTopLeft(
        find.byKey(const ValueKey('consultation-tile-i4')),
      );
      final fifth = tester.getTopLeft(
        find.byKey(const ValueKey('consultation-tile-i5')),
      );
      expect(fourth.dy, first.dy);
      expect(fifth.dy, greaterThan(first.dy));
      expect(fifth.dx, first.dx);
      expect(find.text('Dopln sako.'), findsOneWidget);
      expect(find.text('Chces ukazkovy outfit?'), findsOneWidget);
      await tester.tap(find.byKey(const ValueKey('consultation-tile-i1')));
      expect(tapped, ['i1']);
      await tester.tap(find.byKey(const ValueKey('consultation-yes')));
      await tester.tap(find.byKey(const ValueKey('consultation-no')));
      expect(replies, ['Áno', 'Nie']);
    },
  );
}
