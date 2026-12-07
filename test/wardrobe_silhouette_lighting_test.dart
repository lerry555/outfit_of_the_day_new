import 'dart:async';
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import '../lib/app/app_appearance.dart';
import '../lib/widgets/wardrobe_arc_cover_flow.dart';

class _DecodedGarment extends ImageProvider<_DecodedGarment> {
  const _DecodedGarment(this.image);

  final ui.Image image;

  @override
  Future<_DecodedGarment> obtainKey(ImageConfiguration configuration) =>
      SynchronousFuture(this);

  @override
  ImageStreamCompleter loadImage(
    _DecodedGarment key,
    ImageDecoderCallback decode,
  ) => OneFrameImageStreamCompleter(
    SynchronousFuture(ImageInfo(image: image.clone())),
  );
}

void main() {
  test(
    'lower floor blends into the footer without an intermediate edge',
    () async {
      final appearance = WardrobeAppearance.forest;
      final recorder = ui.PictureRecorder();
      WardrobeGlassStagePainter(
        appearance,
        extendsToFooter: true,
      ).paint(Canvas(recorder), const Size(300, 240));
      final picture = recorder.endRecording();
      final result = await picture.toImage(300, 240);
      final pixels = (await result.toByteData())!;
      final footer = WardrobeGlassStagePainter.floorFrontColor(appearance);
      for (final x in [0, 149, 299]) {
        final rgba = pixels.getUint32((239 * 300 + x) * 4);
        expect(rgba & 255, 255);
        expect((rgba >> 24) & 255, closeTo(footer.r * 255, 2));
        expect((rgba >> 16) & 255, closeTo(footer.g * 255, 2));
        expect((rgba >> 8) & 255, closeTo(footer.b * 255, 2));
      }
      result.dispose();
      picture.dispose();
    },
  );

  testWidgets('a decoded cutout and its lighting become visible in one frame', (
    tester,
  ) async {
    final image = await tester.runAsync(() async {
      final recorder = ui.PictureRecorder();
      Canvas(recorder).drawRect(
        const Rect.fromLTRB(2, 2, 6, 6),
        Paint()..color = Colors.black,
      );
      final picture = recorder.endRecording();
      try {
        return await picture.toImage(8, 8);
      } finally {
        picture.dispose();
      }
    });
    final provider = _DecodedGarment(image!);
    addTearDown(image.dispose);

    final gate = Completer<Rect?>();
    final cache = WardrobeLightingCache();
    final pending = cache.prepare(provider, () => gate.future);
    expect(
      cache.prepare(provider, () => throw StateError('duplicate read')),
      same(pending),
    );
    final mesh = find.byWidgetPredicate(
      (w) => w is CustomPaint && w.painter is WardrobeWindMeshPainter,
    );
    Widget scene(Key key) => MaterialApp(
      home: WardrobeWindMeshImage(
        key: key,
        provider: provider,
        lightingCache: cache,
        windPhase: 0,
        windStrength: 0,
        glowStrength: 1,
        glassHemFraction: .84,
      ),
    );
    await tester.pumpWidget(scene(const ValueKey(1)));
    await tester.pump();
    expect(mesh, findsNothing);
    expect(find.byType(Image), findsNothing, reason: 'no unlit fallback frame');
    const bounds = Rect.fromLTRB(.25, .25, .75, .75);
    gate.complete(bounds);
    await pending;
    await tester.idle();
    await tester.pump();
    expect(
      (tester.widget<CustomPaint>(mesh).painter as WardrobeWindMeshPainter)
          .alphaBounds,
      bounds,
    );
    expect(
      (tester.widget<CustomPaint>(mesh).painter as WardrobeWindMeshPainter)
          .glassHemFraction,
      .84,
    );

    await tester.pumpWidget(scene(const ValueKey(2)));
    expect(
      (tester.widget<CustomPaint>(mesh).painter as WardrobeWindMeshPainter)
          .alphaBounds,
      bounds,
      reason: 'returning to a prewarmed item does not wait a frame',
    );
  });
  test(
    'carousel paints themed silhouette and floor, not the image rectangle',
    () async {
      final recorder = ui.PictureRecorder();
      Canvas(recorder).drawRect(
        const Rect.fromLTRB(30, 20, 70, 80),
        Paint()..color = const Color(0xFF202020),
      );
      final source = recorder.endRecording();
      final garment = await source.toImage(100, 100);
      source.dispose();

      Future<ui.Image> render(Color accent, Rect? bounds) async {
        final recorder = ui.PictureRecorder();
        WardrobeWindMeshPainter(
          garment,
          0,
          0,
          accent,
          1,
          bounds,
        ).paint(Canvas(recorder), const Size(140, 140));
        final picture = recorder.endRecording();
        final image = await picture.toImage(140, 140);
        picture.dispose();
        return image;
      }

      const bounds = Rect.fromLTRB(.30, .20, .70, .80);
      final gold = await render(const Color(0xFFFFCB60), bounds);
      final ice = await render(const Color(0xFF55AAFF), bounds);
      final noAlphaBounds = await render(Colors.white, null);
      final goldData = (await gold.toByteData())!;
      final iceData = (await ice.toByteData())!;
      final noGlowData = (await noAlphaBounds.toByteData())!;
      int index(int x, int y) => (y * 140 + x) * 4;
      int alpha(int x, int y) => goldData.getUint8(index(x, y) + 3);
      expect(alpha(40, 65), greaterThan(20), reason: 'near the silhouette');
      expect(
        alpha(70, 103),
        greaterThan(alpha(97, 103)),
        reason: 'floor light fades toward the sides',
      );
      expect(alpha(8, 24), 0, reason: 'empty image corner stays empty');
      expect(alpha(70, 102), greaterThan(20), reason: 'soft light below hem');
      expect(
        goldData.getUint8(index(70, 65)),
        32,
        reason: 'fabric stays unmodified',
      );
      expect(
        goldData.getUint8(index(40, 65)),
        greaterThan(iceData.getUint8(index(40, 65))),
      );
      expect(
        iceData.getUint8(index(70, 103) + 2),
        greaterThan(goldData.getUint8(index(70, 103) + 2)),
      );
      expect(noGlowData.getUint8(index(40, 65) + 3), 0);

      gold.dispose();
      ice.dispose();
      noAlphaBounds.dispose();
      garment.dispose();
    },
  );
  test('glass mirrors garment texture below its hem and fades out', () async {
    final recorder = ui.PictureRecorder();
    final canvas = Canvas(recorder);
    canvas.drawRect(
      const Rect.fromLTRB(30, 20, 70, 80),
      Paint()..color = const Color(0xFF202020),
    );
    canvas.drawRect(
      const Rect.fromLTRB(39, 72, 49, 80),
      Paint()..color = const Color(0xFFE53030),
    );
    final source = recorder.endRecording();
    final garment = await source.toImage(100, 100);
    source.dispose();
    final result = ui.PictureRecorder();
    WardrobeWindMeshPainter(
      garment,
      0,
      0,
      const Color(0xff55aaff),
      1,
      const Rect.fromLTRB(.30, .20, .70, .80),
    ).paint(Canvas(result), const Size(140, 140));
    final picture = result.endRecording();
    final output = await picture.toImage(140, 140);
    final data = (await output.toByteData())!;
    int red(int x, int y) => data.getUint8((y * 140 + x) * 4);
    int alpha(int x, int y) => data.getUint8((y * 140 + x) * 4 + 3);
    expect(red(60, 94), 229, reason: 'original print, above the hem');
    expect(
      red(60, 102),
      greaterThan(red(79, 102)),
      reason: 'the same print appears on the glass',
    );
    expect(
      alpha(60, 102),
      greaterThan(alpha(60, 114)),
      reason: 'disappears into the floor',
    );
    expect(alpha(60, 119), 0);
    output.dispose();
    picture.dispose();
    garment.dispose();
  });
  test(
    'one bright glass plane spans the carousel and follows its theme',
    () async {
      Future<ByteData> render(WardrobeAppearance appearance) async {
        final recorder = ui.PictureRecorder();
        WardrobeGlassStagePainter(
          appearance,
        ).paint(Canvas(recorder), const Size(300, 240));
        final picture = recorder.endRecording();
        final result = await picture.toImage(300, 240);
        final pixels = (await result.toByteData())!;
        result.dispose();
        picture.dispose();
        return pixels;
      }

      int channel(ByteData data, int x, int y, int c) =>
          data.getUint8((y * 300 + x) * 4 + c);
      final gold = await render(WardrobeAppearance.dark);
      final mint = await render(WardrobeAppearance.forest);
      final ice = await render(WardrobeAppearance.winter);
      for (final data in [gold, mint, ice]) {
        for (final x in [0, 149, 299]) {
          expect(channel(data, x, 181, 3), 255);
          expect(channel(data, x, 181, 1), greaterThan(175));
          expect(
            channel(data, x, 225, 3),
            0,
            reason: 'control and caption area stays off the glass',
          );
        }
      }
      expect(
        channel(gold, 149, 181, 0),
        greaterThan(channel(mint, 149, 181, 0)),
      );
      expect(
        channel(ice, 149, 181, 2),
        greaterThan(channel(gold, 149, 181, 2)),
      );
    },
  );

  test(
    'short and tall catalog cutouts share the same reflection line',
    () async {
      for (final top in [10.0, 60.0]) {
        final garmentRecorder = ui.PictureRecorder();
        Canvas(garmentRecorder).drawRect(
          Rect.fromLTRB(30, top, 70, 90),
          Paint()..color = const Color(0xFF202020),
        );
        final source = garmentRecorder.endRecording();
        final garment = await source.toImage(100, 100);
        source.dispose();
        final result = ui.PictureRecorder();
        WardrobeWindMeshPainter(
          garment,
          0,
          0,
          Colors.white,
          1,
          Rect.fromLTRB(.30, top / 100, .70, .90),
          glassHemFraction: .84,
        ).paint(Canvas(result), const Size(140, 140));
        final picture = result.endRecording();
        final output = await picture.toImage(140, 140);
        final pixels = (await output.toByteData())!;
        int alpha(int x, int y) => pixels.getUint8((y * 140 + x) * 4 + 3);
        expect(alpha(70, 114), 255);
        expect(alpha(70, 121), inInclusiveRange(20, 120));
        expect(alpha(2, 114), 0, reason: 'no rim light on the shared stage');
        expect(
          alpha(70, 137),
          0,
          reason: 'reflection fades before the caption',
        );
        output.dispose();
        picture.dispose();
        garment.dispose();
      }
    },
  );

  test(
    'transparent padding does not determine the garment display size',
    () async {
      Future<Rect> render(
        Size sourceSize,
        Rect garment, {
        required bool thumbnail,
      }) async {
        final sourceRecorder = ui.PictureRecorder();
        Canvas(
          sourceRecorder,
        ).drawRect(garment, Paint()..color = const Color(0xFF202020));
        final sourcePicture = sourceRecorder.endRecording();
        final image = await sourcePicture.toImage(
          sourceSize.width.toInt(),
          sourceSize.height.toInt(),
        );
        final recorder = ui.PictureRecorder();
        WardrobeWindMeshPainter(
          image,
          0,
          0,
          Colors.transparent,
          0,
          Rect.fromLTRB(
            garment.left / sourceSize.width,
            garment.top / sourceSize.height,
            garment.right / sourceSize.width,
            garment.bottom / sourceSize.height,
          ),
          glassHemFraction: thumbnail ? null : .7,
          thumbnail: thumbnail,
        ).paint(Canvas(recorder), const Size(140, 180));
        final picture = recorder.endRecording();
        final output = await picture.toImage(140, 180);
        final bytes = (await output.toByteData())!;
        var left = 140, top = 180, right = -1, bottom = -1;
        for (var y = 0; y < 180; y++) {
          for (var x = 0; x < 140; x++) {
            if (bytes.getUint8((y * 140 + x) * 4 + 3) < 128) continue;
            if (x < left) left = x;
            if (y < top) top = y;
            if (x > right) right = x;
            if (y > bottom) bottom = y;
          }
        }
        output.dispose();
        picture.dispose();
        image.dispose();
        sourcePicture.dispose();
        return Rect.fromLTRB(
          left.toDouble(),
          top.toDouble(),
          (right + 1).toDouble(),
          (bottom + 1).toDouble(),
        );
      }

      for (final thumbnail in [true, false]) {
        final loose = await render(
          const Size(180, 160),
          const Rect.fromLTWH(10, 50, 80, 60),
          thumbnail: thumbnail,
        );
        final tight = await render(
          const Size(100, 100),
          const Rect.fromLTWH(10, 20, 80, 60),
          thumbnail: thumbnail,
        );
        expect(loose.width, closeTo(tight.width, 1));
        expect(loose.height, closeTo(tight.height, 1));
        expect(loose.center.dx, closeTo(70, 1));
        expect(loose.width / loose.height, closeTo(4 / 3, .025));
        expect(loose.bottom, closeTo(thumbnail ? tight.bottom : 126, 1));
        final tall = await render(
          const Size(120, 160),
          const Rect.fromLTWH(30, 20, 60, 120),
          thumbnail: thumbnail,
        );
        expect(tall.width / tall.height, closeTo(.5, .025));
        expect(tall.width, lessThan(loose.width));
        expect(tall.height, greaterThan(loose.height));
      }
    },
  );
}
