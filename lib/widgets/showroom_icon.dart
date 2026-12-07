import 'package:flutter/material.dart';

enum ShowroomGlyph {
  menu,
  search,
  tee,
  shirt,
  sweater,
  hoodie,
  coat,
  trousers,
  shorts,
  dress,
  shoe,
  bag,
  cap,
  scarf,
  hanger,
  home,
  add,
  stylist,
  filters,
}

class ShowroomIcon extends StatelessWidget {
  const ShowroomIcon(this.glyph, {super.key, this.color, this.size = 24});

  final ShowroomGlyph glyph;
  final Color? color;
  final double size;

  @override
  Widget build(BuildContext context) => CustomPaint(
    size: Size.square(size),
    painter: _ShowroomIconPainter(
      glyph,
      color ?? IconTheme.of(context).color ?? const Color(0xFF211E1C),
    ),
  );
}

class _ShowroomIconPainter extends CustomPainter {
  const _ShowroomIconPainter(this.glyph, this.color);

  final ShowroomGlyph glyph;
  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    canvas.save();
    canvas.scale(size.width / 24, size.height / 24);
    final pen = Paint()
      ..color = color
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.15
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round;
    void line(List<double> xy, {bool close = false}) {
      final path = Path()..moveTo(xy[0], xy[1]);
      for (var i = 2; i < xy.length; i += 2) {
        path.lineTo(xy[i], xy[i + 1]);
      }
      if (close) path.close();
      canvas.drawPath(path, pen);
    }

    void circle(double x, double y, double radius) =>
        canvas.drawCircle(Offset(x, y), radius, pen);

    switch (glyph) {
      case ShowroomGlyph.menu:
        for (final y in [6.0, 12.0, 18.0]) {
          line([3, y, 21, y]);
        }
      case ShowroomGlyph.search:
        circle(10, 10, 6);
        line([14.5, 14.5, 21, 21]);
      case ShowroomGlyph.tee:
        line([
          8,
          4,
          4.5,
          5.5,
          1.5,
          9.5,
          5,
          12,
          7,
          10,
          7,
          21,
          17,
          21,
          17,
          10,
          19,
          12,
          22.5,
          9.5,
          19.5,
          5.5,
          16,
          4,
          14,
          6.5,
          10,
          6.5,
        ], close: true);
      case ShowroomGlyph.shirt ||
          ShowroomGlyph.sweater ||
          ShowroomGlyph.hoodie ||
          ShowroomGlyph.coat:
        line([
          8,
          4.5,
          4.5,
          6,
          2,
          19,
          5,
          20,
          7,
          10,
          7,
          21,
          17,
          21,
          17,
          10,
          19,
          20,
          22,
          19,
          19.5,
          6,
          16,
          4.5,
        ]);
        switch (glyph) {
          case ShowroomGlyph.shirt:
            line([
              8,
              4.5,
              9.5,
              2.5,
              14.5,
              2.5,
              16,
              4.5,
              14.5,
              8,
              12,
              5.5,
              9.5,
              8,
              8,
              4.5,
            ]);
            line([12, 6, 12, 21]);
          case ShowroomGlyph.hoodie:
            line([
              8,
              5,
              8,
              3.5,
              10,
              1.8,
              14,
              1.8,
              16,
              3.5,
              16,
              5,
              12,
              8,
            ], close: true);
            line([10, 8, 10, 11]);
            line([14, 8, 14, 11]);
            line([9, 17, 10.5, 15, 13.5, 15, 15, 17]);
          case ShowroomGlyph.coat:
            line([8, 4.5, 9.5, 2.5, 14.5, 2.5, 16, 4.5, 12, 11, 8, 4.5]);
            line([12, 11, 12, 21]);
            line([8.5, 15, 10, 14]);
            line([15.5, 15, 14, 14]);
          default:
            line([8, 4.5, 10, 6.5, 14, 6.5, 16, 4.5]);
            line([7.5, 18.5, 16.5, 18.5]);
        }
      case ShowroomGlyph.trousers || ShowroomGlyph.shorts:
        final hem = glyph == ShowroomGlyph.shorts ? 15.0 : 22.0;
        line([
          6.5,
          2,
          17.5,
          2,
          19,
          hem,
          14,
          hem,
          12,
          9,
          10,
          hem,
          5,
          hem,
        ], close: true);
        line([6.5, 5, 17.5, 5]);
        line([8, 5.5, 7.5, 8]);
        line([16, 5.5, 16.5, 8]);
      case ShowroomGlyph.dress:
        line([
          8,
          2,
          10,
          2,
          10,
          5,
          14,
          5,
          14,
          2,
          16,
          2,
          16,
          8,
          14.5,
          10,
          19,
          21,
          5,
          21,
          9.5,
          10,
          8,
          8,
        ], close: true);
      case ShowroomGlyph.shoe:
        line([
          2,
          10,
          5,
          11,
          9,
          9,
          14,
          13,
          20,
          15,
          22,
          17,
          22,
          20,
          2,
          20,
        ], close: true);
        line([2, 17, 22, 17]);
        line([11, 12, 9.5, 13.5]);
        line([14, 13.5, 12.5, 15]);
      case ShowroomGlyph.bag:
        line([5, 8, 19, 8, 21, 21, 3, 21], close: true);
        final handle = Path()
          ..moveTo(8, 9)
          ..lineTo(8, 6)
          ..quadraticBezierTo(12, -1, 16, 6)
          ..lineTo(16, 9);
        canvas.drawPath(handle, pen);
      case ShowroomGlyph.cap:
        final crown = Path()
          ..moveTo(3, 15)
          ..quadraticBezierTo(3, 4, 12, 4)
          ..quadraticBezierTo(18, 5, 18, 14)
          ..quadraticBezierTo(24, 15, 22, 17)
          ..quadraticBezierTo(14, 20, 10, 15)
          ..close();
        canvas.drawPath(crown, pen);
      case ShowroomGlyph.scarf:
        line([
          9,
          3,
          15,
          3,
          17,
          8,
          16,
          21,
          12,
          21,
          12,
          12,
          8,
          20,
          4,
          18,
          8,
          9,
        ], close: true);
        line([8, 9, 17, 8]);
      case ShowroomGlyph.hanger:
        final hanger = Path()
          ..moveTo(9.5, 6)
          ..cubicTo(9.5, 2, 15, 2, 15, 5)
          ..quadraticBezierTo(15, 7, 12, 8)
          ..lineTo(12, 11)
          ..lineTo(2.5, 17)
          ..quadraticBezierTo(1, 19, 3.5, 19)
          ..lineTo(20.5, 19)
          ..quadraticBezierTo(23, 19, 21.5, 17)
          ..lineTo(12, 11);
        canvas.drawPath(hanger, pen);
      case ShowroomGlyph.home:
        line([2, 11, 12, 3, 22, 11]);
        line([5, 9, 5, 21, 10, 21, 10, 15, 14, 15, 14, 21, 19, 21, 19, 9]);
      case ShowroomGlyph.add:
        circle(12, 12, 9);
        line([7.5, 12, 16.5, 12]);
        line([12, 7.5, 12, 16.5]);
      case ShowroomGlyph.stylist:
        line([
          11,
          2,
          13.5,
          8,
          20,
          11,
          13.5,
          13.5,
          11,
          20,
          8.5,
          13.5,
          2,
          11,
          8.5,
          8,
        ], close: true);
        line([19, 2, 19, 7]);
        line([16.5, 4.5, 21.5, 4.5]);
      case ShowroomGlyph.filters:
        line([3, 6, 21, 6]);
        line([3, 12, 21, 12]);
        line([3, 18, 21, 18]);
        line([8, 4, 8, 8]);
        line([16, 10, 16, 14]);
        line([10, 16, 10, 20]);
    }
    canvas.restore();
  }

  @override
  bool shouldRepaint(covariant _ShowroomIconPainter oldDelegate) =>
      glyph != oldDelegate.glyph || color != oldDelegate.color;
}
