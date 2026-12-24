import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';
import '../models/partner_web_results.dart';
import 'home/home_luxury_palette.dart';

/// Separate presentation from real partner catalog offers. Nothing here opens
/// a cart, writes wishlist state or changes the current outfit.
class PartnerWebResultCard extends StatelessWidget {
  const PartnerWebResultCard({super.key, required this.results, this.openLink});
  final PartnerWebResults results;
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
          Text('Povolené obchody: ${results.searchedStores.join(' · ')}', style: secondary),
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
                          _PartnerThumbnail(product: product),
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

/// Never follow an image redirect or download from an unapproved origin.
/// Missing, blocked and oversized images intentionally use the same fallback.
class _PartnerThumbnail extends StatefulWidget {
  const _PartnerThumbnail({required this.product});
  final PartnerWebProduct product;
  @override
  State<_PartnerThumbnail> createState() => _PartnerThumbnailState();
}

class _PartnerThumbnailState extends State<_PartnerThumbnail> {
  HttpClient? _client;
  Future<Uint8List?>? _image;

  @override
  void initState() {
    super.initState();
    _start();
  }

  @override
  void didUpdateWidget(covariant _PartnerThumbnail oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.product.imageUrl != widget.product.imageUrl ||
        oldWidget.product.store != widget.product.store)
      _start();
  }

  void _start() {
    _client?.close(force: true);
    _client = null;
    final uri = PartnerWebLinkPolicy.imageUri(
      widget.product.store,
      widget.product.imageUrl,
    );
    if (uri == null) {
      _image = null;
      return;
    }
    final client = HttpClient()..connectionTimeout = const Duration(seconds: 4);
    _client = client;
    _image = _download(uri, client);
  }

  static Future<Uint8List?> _download(Uri uri, HttpClient client) async {
    try {
      return await (() async {
        final request = await client.getUrl(uri);
        request.followRedirects = false;
        request.maxRedirects = 0;
        final response = await request.close();
        const limit = 1024 * 1024;
        final mime = response.headers.contentType?.mimeType;
        if (response.statusCode != 200 ||
            response.contentLength > limit ||
            !const {'image/jpeg', 'image/png', 'image/webp'}.contains(mime))
          return null;
        final bytes = BytesBuilder(copy: false);
        await for (final chunk in response) {
          if (bytes.length + chunk.length > limit) return null;
          bytes.add(chunk);
        }
        return bytes.isEmpty ? null : bytes.takeBytes();
      })().timeout(const Duration(seconds: 7));
    } catch (_) {
      return null;
    } finally {
      client.close(force: true);
    }
  }

  @override
  void dispose() {
    _client?.close(force: true);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final palette = AppSurfacePalette.of(context);
    final placeholder = Semantics(
      label: 'Fotka nie je k dispozícii',
      child: Icon(
        Icons.image_not_supported_outlined,
        size: 22,
        color: palette.textSecondary,
      ),
    );
    return Container(
      width: 66,
      height: 76,
      clipBehavior: Clip.antiAlias,
      decoration: BoxDecoration(
        color: palette.surfaceSoft,
        borderRadius: BorderRadius.circular(7),
      ),
      child: _image == null
          ? placeholder
          : FutureBuilder<Uint8List?>(
              future: _image,
              builder: (_, snapshot) => snapshot.data == null
                  ? placeholder
                  : Image.memory(
                      snapshot.data!,
                      fit: BoxFit.contain,
                      cacheWidth: 132,
                      cacheHeight: 152,
                      excludeFromSemantics: true,
                      errorBuilder: (_, __, ___) => placeholder,
                    ),
            ),
    );
  }
}
