import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';
import '../models/partner_web_results.dart';
import 'home/home_luxury_palette.dart';
import 'package:outfitofTheDay/Services/wishlist_web_service.dart';
import 'partner_product_thumbnail.dart';
import 'wishlist_web_heart.dart';

/// Separate presentation from real partner catalog offers. Nothing here opens
/// a cart or changes the current outfit. Wishlist saves require explicit tap.
class PartnerWebResultCard extends StatelessWidget {
  const PartnerWebResultCard({
    super.key,
    required this.results,
    this.openLink,
    this.wishlistController,
  });
  final PartnerWebResults results;
  final WishlistWebController? wishlistController;
  final Future<bool> Function(Uri)? openLink;

  Future<void> _open(BuildContext context, PartnerWebProduct product) async {
    final uri = PartnerWebLinkPolicy.productUri(product.store, product.url);
    if (uri == null) return;
    var opened = false;
    try {
      opened =
          await (openLink?.call(uri) ??
              launchUrl(uri, mode: LaunchMode.externalApplication));
    } catch (_) {
      // A failed launch is not a successful visit to the merchant.
    }
    if (!opened && context.mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Odkaz na obchod sa nepodarilo otvoriť.')),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final palette = AppSurfacePalette.of(context);
    final body = TextStyle(
      color: palette.textPrimary,
      fontSize: 13,
      height: 1.25,
    );
    final secondary = body.copyWith(color: palette.textSecondary, fontSize: 12);
    return Column(
      key: const ValueKey('partner-web-results'),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(
          results.status == 'results'
              ? 'Výsledky z testovacích obchodov'
              : 'Testovacie obchody',
          style: body.copyWith(fontWeight: FontWeight.w700),
        ),
        const SizedBox(height: 4),
        if (results.searchedStores.isNotEmpty)
          Text(
            'Povolené obchody: ${results.searchedStores.join(' · ')}',
            style: secondary,
          ),
        const SizedBox(height: 5),
        if (results.status == 'empty')
          Text(
            'Nenašli sa overené produkty zodpovedajúce požiadavke.',
            style: body,
          )
        else if (results.status == 'unavailable')
          Text(
            'Vyhľadávanie sa nepodarilo spoľahlivo dokončiť. Skús to neskôr.',
            style: body,
          )
        else ...[
          Text(
            'Údaje z vyhľadávania. Ceny a dostupnosť si over v obchode.',
            style: secondary,
          ),
          const SizedBox(height: 6),
          for (final product in results.products)
            Padding(
              padding: const EdgeInsets.only(bottom: 7),
              child: DecoratedBox(
                key: ValueKey('partner-product-${product.url}'),
                decoration: BoxDecoration(
                  color: palette.surfaceElevated,
                  borderRadius: BorderRadius.circular(10),
                ),
                child: Padding(
                  padding: const EdgeInsets.all(9),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          PartnerProductThumbnail(
                            store: product.store,
                            imageUrl: product.imageUrl,
                          ),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  product.name,
                                  style: body.copyWith(
                                    fontWeight: FontWeight.w700,
                                  ),
                                ),
                                const SizedBox(height: 3),
                                Text(
                                  [
                                    product.store,
                                    if (product.brand != null) product.brand!,
                                  ].join(' · '),
                                  style: secondary,
                                ),
                                const SizedBox(height: 3),
                                Text(
                                  product.priceText ?? 'Cena neoverená',
                                  style: body,
                                ),
                                Text(
                                  product.sizeText ??
                                      'Dostupnosť veľkosti neoverená',
                                  style: secondary,
                                ),
                              ],
                            ),
                          ),
                          WishlistWebHeart(
                            product: product,
                            controller: wishlistController,
                          ),
                        ],
                      ),
                      if (product.reason != null) ...[
                        const SizedBox(height: 6),
                        Text(product.reason!, style: body),
                      ],
                      Align(
                        alignment: AlignmentDirectional.centerEnd,
                        child: TextButton.icon(
                          key: ValueKey('partner-open-${product.url}'),
                          onPressed: () => _open(context, product),
                          style: TextButton.styleFrom(
                            foregroundColor: palette.accent,
                          ),
                          icon: const Icon(Icons.open_in_new, size: 15),
                          label: const Text('Pozrieť v obchode'),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
        ],
      ],
    );
  }
}
