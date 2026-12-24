import 'dart:async';
import 'package:flutter/material.dart';
import 'package:outfitofTheDay/Services/wishlist_web_service.dart';
import '../models/partner_web_results.dart';
import 'home/home_luxury_palette.dart';

class WishlistWebHeart extends StatefulWidget {
  const WishlistWebHeart({super.key, required this.product, this.controller});
  final PartnerWebProduct product;
  final WishlistWebController? controller;

  @override
  State<WishlistWebHeart> createState() => _WishlistWebHeartState();
}

class _WishlistWebHeartState extends State<WishlistWebHeart> {
  WishlistWebController get _controller =>
      widget.controller ?? WishlistWebController.instance;
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) unawaited(_controller.load());
    });
  }

  Future<void> _tap() async {
    final current = _controller.byUrl(widget.product.url);
    try {
      if (current != null) {
        final confirm = await showDialog<bool>(
          context: context,
          builder: (context) => AlertDialog(
            title: const Text('Odstrániť z wishlistu?'),
            content: const Text(
              'Zruší sa aj nastavené sledovanie ceny a veľkosti.',
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(context, false),
                child: const Text('Ponechať'),
              ),
              TextButton(
                onPressed: () => Navigator.pop(context, true),
                child: const Text('Odstrániť'),
              ),
            ],
          ),
        );
        if (confirm != true || !mounted) return;
        await _controller.remove(current);
        if (!mounted) return;
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Odstránené z wishlistu.')),
        );
      } else {
        final saved = await _controller.add(
          widget.product.url,
          preview: {
            'name': widget.product.name,
            if (widget.product.imageUrl != null)
              'imageUrl': widget.product.imageUrl,
          },
        );
        if (!mounted || saved == null) return;
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(const SnackBar(content: Text('Pridané do wishlistu.')));
      }
    } catch (e) {
      if (mounted)
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(SnackBar(content: Text(wishlistError(e))));
    }
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: _controller,
    builder: (context, _) {
      final item = _controller.byUrl(widget.product.url);
      final saved = item != null;
      final busy = _controller.busy(item?.itemId ?? widget.product.url);
      final palette = AppSurfacePalette.of(context);
      return IconButton(
        key: ValueKey('partner-wishlist-${widget.product.url}'),
        onPressed: busy || !_controller.available ? null : _tap,
        tooltip: saved ? 'Vo wishliste' : 'Pridať do wishlistu',
        icon: busy
            ? const SizedBox(
                width: 19,
                height: 19,
                child: CircularProgressIndicator(strokeWidth: 2),
              )
            : Icon(
                saved ? Icons.favorite_rounded : Icons.favorite_border_rounded,
                color: saved ? palette.accent : palette.textSecondary,
                size: 23,
              ),
      );
    },
  );
}
