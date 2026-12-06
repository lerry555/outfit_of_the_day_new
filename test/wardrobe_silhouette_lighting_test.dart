import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import '../lib/widgets/wardrobe_arc_cover_flow.dart';

void main() {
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
      expect(alpha(8, 24), 0, reason: 'empty image corner stays empty');
      expect(alpha(70, 112), greaterThan(20), reason: 'bright ring below hem');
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
        iceData.getUint8(index(70, 112) + 2),
        greaterThan(goldData.getUint8(index(70, 112) + 2)),
      );
      expect(noGlowData.getUint8(index(40, 65) + 3), 0);

      gold.dispose();
      ice.dispose();
      noAlphaBounds.dispose();
      garment.dispose();
    },
  );
}
