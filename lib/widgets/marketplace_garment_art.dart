import 'package:flutter/material.dart';
import '../Services/marketplace_service.dart';
import 'home/home_luxury_palette.dart';

/// Vector illustrations for the simulated catalog, never real listing photos.
class MarketGarmentArt extends StatelessWidget {
  const MarketGarmentArt({super.key, required this.product});
  final MarketProduct product;
  @override
  Widget build(BuildContext context) {
    final p = AppSurfacePalette.of(context);
    return DecoratedBox(
      decoration: BoxDecoration(
        gradient: RadialGradient(
          colors: [
            p.isLight ? const Color(0xFFF9F7F1) : const Color(0xFF3B3B40),
            p.isLight ? const Color(0xFFE9E6E0) : const Color(0xFF28282C),
          ],
        ),
      ),
      child: CustomPaint(
        painter: _GarmentPainter(product.category, product.color),
        child: const SizedBox.expand(),
      ),
    );
  }
}

class _GarmentPainter extends CustomPainter {
  const _GarmentPainter(this.category, this.color);
  final String category, color;
  Color get fabric => switch (color) {
    'white' => const Color(0xFFF2F0EA),
    'black' => const Color(0xFF292A2E),
    'navy' => const Color(0xFF25334E),
    'grey' => const Color(0xFF7D8185),
    'beige' => const Color(0xFFC9B397),
    'blue' => const Color(0xFF56799A),
    'green' => const Color(0xFF52745A),
    'red' => const Color(0xFFAF4C4D),
    _ => const Color(0xFF848484),
  };
  @override
  void paint(Canvas canvas, Size size) {
    final scale = (size.width < size.height ? size.width : size.height) / 150;
    canvas.save();
    canvas.translate(size.width / 2, size.height / 2);
    canvas.scale(scale);
    canvas.translate(-75, -75);
    final cloth = fabric;
    final fill = Paint()
      ..shader = LinearGradient(
        begin: Alignment.topLeft,
        end: Alignment.bottomRight,
        colors: [
          Color.lerp(cloth, Colors.white, .17)!,
          cloth,
          Color.lerp(cloth, Colors.black, .20)!,
        ],
      ).createShader(const Rect.fromLTWH(10, 10, 130, 130));
    final seam = Paint()
      ..color = Color.lerp(cloth, Colors.black, .45)!.withValues(alpha: .5)
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.5;
    final shape = Path();
    if (category == 'jeans' || category == 'trousers' || category == 'shorts') {
      final hem = category == 'shorts' ? 100.0 : 138.0;
      shape.moveTo(43, 15);
      shape.lineTo(107, 15);
      shape.lineTo(118, hem);
      shape.lineTo(81, hem);
      shape.lineTo(75, 58);
      shape.lineTo(69, hem);
      shape.lineTo(32, hem);
      shape.close();
      canvas.drawShadow(shape, Colors.black45, 4, false);
      canvas.drawPath(shape, fill);
      canvas.drawLine(const Offset(43, 26), const Offset(107, 26), seam);
      canvas.drawLine(const Offset(75, 26), const Offset(75, 58), seam);
      canvas.drawLine(const Offset(45, 28), const Offset(56, 48), seam);
      canvas.drawLine(const Offset(105, 28), const Offset(94, 48), seam);
    } else if (category == 'sneakers' || category == 'boots') {
      final boot = category == 'boots';
      shape.moveTo(20, 93);
      shape.quadraticBezierTo(23, 72, 48, 70);
      shape.lineTo(boot ? 57 : 68, boot ? 28 : 58);
      shape.lineTo(boot ? 98 : 94, boot ? 28 : 60);
      shape.lineTo(102, 80);
      shape.quadraticBezierTo(125, 84, 135, 97);
      shape.lineTo(137, 113);
      shape.lineTo(19, 113);
      shape.close();
      canvas.drawShadow(shape, Colors.black54, 4, false);
      canvas.drawPath(shape, fill);
      canvas.drawRRect(
        RRect.fromRectAndRadius(
          const Rect.fromLTWH(17, 107, 122, 10),
          const Radius.circular(4),
        ),
        Paint()
          ..color = boot ? const Color(0xFF373536) : const Color(0xFFF0EBE1),
      );
      for (var i = 0; i < 4; i++) {
        canvas.drawLine(
          Offset(67 + i * 5, 72 + i * 3),
          Offset(85 + i * 5, 70 + i * 3),
          seam,
        );
      }
    } else {
      final long = category != 't_shirt';
      shape.moveTo(48, 22);
      shape.lineTo(62, 16);
      shape.quadraticBezierTo(75, 32, 88, 16);
      shape.lineTo(102, 22);
      shape.lineTo(long ? 126 : 138, long ? 103 : 55);
      shape.lineTo(long ? 110 : 113, long ? 110 : 65);
      shape.lineTo(104, 48);
      shape.lineTo(108, 132);
      shape.lineTo(42, 132);
      shape.lineTo(46, 48);
      shape.lineTo(long ? 40 : 37, long ? 110 : 65);
      shape.lineTo(long ? 24 : 12, long ? 103 : 55);
      shape.close();
      canvas.drawShadow(shape, Colors.black45, 4, false);
      canvas.drawPath(shape, fill);
      canvas.drawPath(shape, seam);
      canvas.drawArc(
        const Rect.fromLTWH(59, 10, 32, 24),
        0,
        3.14159,
        false,
        seam,
      );
      if (category == 'hoodie') {
        final hood = Path()
          ..moveTo(53, 24)
          ..quadraticBezierTo(53, -1, 75, 2)
          ..quadraticBezierTo(97, -1, 97, 24)
          ..quadraticBezierTo(75, 42, 53, 24);
        canvas.drawPath(hood, fill);
        canvas.drawPath(hood, seam);
        canvas.drawRRect(
          RRect.fromRectAndRadius(
            const Rect.fromLTWH(57, 95, 36, 23),
            const Radius.circular(7),
          ),
          seam,
        );
      }
      if (category == 'dress_shirt' || category == 'jacket') {
        canvas.drawLine(const Offset(75, 29), const Offset(75, 131), seam);
        for (var y = 43.0; y < 125; y += 16) {
          canvas.drawCircle(
            Offset(77, y),
            1.6,
            Paint()..color = Colors.black38,
          );
        }
      }
      if (long)
        canvas.drawLine(const Offset(43, 124), const Offset(107, 124), seam);
    }
    canvas.restore();
  }

  @override
  bool shouldRepaint(_GarmentPainter old) =>
      old.category != category || old.color != color;
}
