import 'dart:async';
import 'dart:io';
import 'dart:typed_data';
import 'package:flutter/material.dart';
import '../models/partner_web_results.dart';
import 'home/home_luxury_palette.dart';

/// Never follow an image redirect or download from an unapproved origin.
/// Missing, blocked and oversized images intentionally use the same fallback.
class PartnerProductThumbnail extends StatefulWidget {
  const PartnerProductThumbnail({
    required this.store,
    required this.imageUrl,
    this.width = 66,
    this.height = 76,
    this.decodeWidth = 132,
    this.decodeHeight = 152,
  });
  final String store;
  final String? imageUrl;
  final double width, height;
  final int decodeWidth;
  final int? decodeHeight;
  @override
  State<PartnerProductThumbnail> createState() =>
      _PartnerProductThumbnailState();
}

class _PartnerProductThumbnailState extends State<PartnerProductThumbnail> {
  HttpClient? _client;
  Future<Uint8List?>? _image;

  @override
  void initState() {
    super.initState();
    _start();
  }

  @override
  void didUpdateWidget(covariant PartnerProductThumbnail oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.imageUrl != widget.imageUrl ||
        oldWidget.store != widget.store)
      _start();
  }

  void _start() {
    _client?.close(force: true);
    _client = null;
    final uri = PartnerWebLinkPolicy.imageUri(widget.store, widget.imageUrl);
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
      width: widget.width,
      height: widget.height,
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
                      cacheWidth: widget.decodeWidth,
                      cacheHeight: widget.decodeHeight,
                      excludeFromSemantics: true,
                      errorBuilder: (_, __, ___) => placeholder,
                    ),
            ),
    );
  }
}
