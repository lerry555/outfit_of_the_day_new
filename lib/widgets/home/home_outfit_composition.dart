import 'package:flutter/material.dart';

enum HomeOutfitPiece { top, bottom, shoes, outerwear, midLayer }

/// A conditional middle layer has its own slot. A mid-weight garment selected
/// as the core upper piece (with no base top) still belongs in the top slot.
bool isHomeOutfitMiddleLayer({
  required String layer,
  required String group,
  required bool isCore,
}) => group == 'layer_mid' || (layer == 'mid' && !isCore);

/// One open canvas. The trousers balance the top and shoes; an extra layer
/// sits above the top in the left column without covering its tap target.
class HomeOutfitComposition extends StatelessWidget {
  const HomeOutfitComposition({super.key, required this.pieces});

  final Map<HomeOutfitPiece, Widget> pieces;

  @override
  Widget build(BuildContext context) {
    if (pieces.isEmpty) return const SizedBox.expand();
    return LayoutBuilder(
      builder: (context, constraints) {
        final size = constraints.biggest;
        if (pieces.length == 1) {
          return Center(
            child: SizedBox(
              width: size.width * .76,
              height: size.height * .82,
              child: pieces.values.single,
            ),
          );
        }
        final uppers = [
          HomeOutfitPiece.outerwear,
          HomeOutfitPiece.midLayer,
          HomeOutfitPiece.top,
        ].where(pieces.containsKey).toList(growable: false);
        final layered = uppers.length > 1;
        final hasBottom = pieces.containsKey(HomeOutfitPiece.bottom);
        final leftRight = hasBottom ? .55 : .78;
        const left = .015;
        const gap = .01;
        final slotHeight = layered
            ? (.755 - left - gap * (uppers.length - 1)) / uppers.length
            : .485;
        final fivePiece =
            uppers.length == 3 &&
            hasBottom &&
            pieces.containsKey(HomeOutfitPiece.shoes);
        final frames = fivePiece
            ? const <HomeOutfitPiece, Rect>{
                HomeOutfitPiece.outerwear: Rect.fromLTRB(.015, .015, .55, .39),
                HomeOutfitPiece.midLayer: Rect.fromLTRB(.045, .40, .54, .695),
                HomeOutfitPiece.top: Rect.fromLTRB(.015, .705, .52, .97),
                HomeOutfitPiece.bottom: Rect.fromLTRB(.555, .045, .955, .76),
                HomeOutfitPiece.shoes: Rect.fromLTRB(.56, .775, .99, .985),
              }
            : <HomeOutfitPiece, Rect>{
                for (var i = 0; i < uppers.length; i++)
                  uppers[i]: Rect.fromLTWH(
                    left,
                    uppers.length == 2 && i == 1
                        ? .40
                        : (layered ? left + i * (slotHeight + gap) : .075),
                    leftRight - left,
                    uppers.length == 2 ? (i == 0 ? .375 : .355) : slotHeight,
                  ),
                HomeOutfitPiece.bottom: const Rect.fromLTRB(
                  .555,
                  .045,
                  .99,
                  .955,
                ),
                HomeOutfitPiece.shoes: Rect.fromLTRB(
                  .025,
                  layered ? .765 : .61,
                  hasBottom ? .53 : .76,
                  .985,
                ),
              };
        return Stack(
          fit: StackFit.expand,
          children: [
            for (final entry in frames.entries)
              if (pieces[entry.key] case final piece?)
                Positioned.fromRect(
                  key: ValueKey(entry.key),
                  rect: Rect.fromLTRB(
                    entry.value.left * size.width,
                    entry.value.top * size.height,
                    entry.value.right * size.width,
                    entry.value.bottom * size.height,
                  ),
                  child: piece,
                ),
          ],
        );
      },
    );
  }
}
