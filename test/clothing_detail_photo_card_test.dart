import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:outfitofTheDay/widgets/clothing_detail_photo_card.dart';

const _source = 'wardrobe/account/source.jpg';
const _photo =
    'https://firebasestorage.googleapis.com/v0/b/example/o/wardrobe%2Faccount%2Fsource.jpg?alt=media';
const _catalog = 'https://example.test/approved.png';

Map<String, dynamic> _item() => {
  '__id': 'hoodie',
  'storagePath': _source,
  'originalImageUrl': _photo,
  'catalogPhoto': {
    'state': 'APPROVED',
    'displayEligible': true,
    'sourceOwnerId': 'account',
    'sourceStoragePath': _source,
    'sourceSha256': '1' * 64,
    'candidateStoragePath': 'wardrobe_ai_candidates/account/hoodie/q/out.png',
    'candidateSha256': '2' * 64,
    'candidateImageUrl': _catalog,
    'cutoutVersion': 'contrast-v2',
    'catalogInputSha256': '3' * 64,
    'validation': {
      'overallVerdict': 'PASS',
      'catalogQualityVerdict': 'PASS',
      'practicalRecognizabilityVerdict': 'ACCEPT',
    },
  },
};

Finder _image(String url) => find.byKey(ValueKey(url));

Widget _host(
  ClothingDetailPhotos photos, {
  Future<String> Function(String)? resolve,
  bool pending = false,
  bool reduceMotion = false,
}) => MaterialApp(
  home: MediaQuery(
    data: MediaQueryData(disableAnimations: reduceMotion),
    child: Scaffold(
      body: ClothingDetailPhotoCard(
        photos: photos,
        resolveOriginal: resolve ?? (_) => throw StateError('unexpected load'),
        isProcessing: pending,
      ),
    ),
  ),
);

void main() {
  test('only the approved catalogue and the owned source are paired', () {
    final item = _item()..['imageUrl'] = 'https://example.test/stale.jpg';
    expect(clothingDetailPhotos(item, ownerId: 'account'), (
      catalogUrl: _catalog,
      originalUrl: _photo,
      originalStoragePath: null,
    ));
    expect(clothingDetailPhotos(item, ownerId: 'another').originalUrl, isNull);
    expect(
      clothingDetailPhotos(item, ownerId: 'another').originalStoragePath,
      isNull,
    );
  });

  test('resolve the source and reject a draft or a legacy derivative', () {
    final item = _item()..['originalImageUrl'] = _catalog;
    expect(
      clothingDetailPhotos(item, ownerId: 'account').originalStoragePath,
      _source,
    );
    (item['catalogPhoto'] as Map)['state'] = 'GENERATED';
    expect(clothingDetailPhotos(item, ownerId: 'account').catalogUrl, isNull);
    expect(
      clothingDetailPhotos({
        'originalImageUrl': _photo,
        'productImageUrl': _photo.replaceFirst('source', 'derived'),
      }, ownerId: 'account').originalUrl,
      _photo,
    );
    expect(
      clothingDetailPhotos({
        'originalImageUrl': _catalog,
        'productImageUrl': _catalog,
      }, ownerId: 'account').originalUrl,
      isNull,
    );
  });

  testWidgets('catalogue opens first and the corner control flips both ways', (
    tester,
  ) async {
    await tester.pumpWidget(
      _host(clothingDetailPhotos(_item(), ownerId: 'account')),
    );
    expect(_image(_catalog), findsOneWidget);
    expect(_image(_photo), findsNothing);
    await tester.tap(find.text('Originál'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 80));
    expect(_image(_photo), findsNothing);
    await tester.pump(const Duration(milliseconds: 260));
    expect(_image(_photo), findsOneWidget);
    expect(_image(_catalog), findsNothing);
    await tester.tap(find.text('Katalógová fotka'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 330));
    expect(_image(_catalog), findsOneWidget);
    expect(_image(_photo), findsNothing);
  });

  testWidgets(
    'load an older owned source once, only on reveal; respect reduced motion',
    (tester) async {
      final url = Completer<String>();
      var loads = 0;
      await tester.pumpWidget(
        _host(
          (catalogUrl: null, originalUrl: null, originalStoragePath: _source),
          pending: true,
          reduceMotion: true,
          resolve: (path) {
            expect(path, _source);
            loads++;
            return url.future;
          },
        ),
      );
      expect(loads, 0);
      expect(
        find.text('Prebieha vytváranie katalógovej fotky'),
        findsOneWidget,
      );
      await tester.tap(find.text('Originál'));
      await tester.pump();
      expect(loads, 1);
      expect(find.byType(CircularProgressIndicator), findsOneWidget);
      url.complete(_photo);
      await tester.pump();
      expect(_image(_photo), findsOneWidget);
      await tester.tap(find.text('Katalógová fotka'));
      await tester.pump();
      await tester.tap(find.text('Originál'));
      await tester.pump();
      expect(loads, 1);
    },
  );

  testWidgets('no original means no flip control', (tester) async {
    await tester.pumpWidget(
      _host((catalogUrl: null, originalUrl: null, originalStoragePath: null)),
    );
    expect(find.text('Originál'), findsNothing);
    expect(find.text('Katalógová fotka nie je dostupná'), findsOneWidget);
  });
}
