import 'dart:io';
import 'dart:typed_data';
import 'dart:ui' as ui;
import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';
import 'package:http/http.dart' as http;
import 'package:path_provider/path_provider.dart';

final _inFlight = <String, Future<Uint8List>>{};
Future<Directory>? _directory;
const _limit = 10 * 1024 * 1024;

ImageProvider<Object> wardrobeDiskImage(String url) => _DiskImage(url);
Future<void> prefetchWardrobeDiskImage(String url) async {
  await _load(url);
}

String _fileKey(String url) =>
    sha256.convert(Uri.encodeFull(url).codeUnits).toString();

Future<bool> hasWardrobeDiskImage(String url) async {
  try {
    final dir = await (_directory ??= _openCache());
    final size = await File('${dir.path}/${_fileKey(url)}').length();
    return size > 0 && size <= _limit;
  } on FileSystemException {
    return false;
  }
}

Future<Directory> _openCache() async {
  final temp = await getTemporaryDirectory();
  final dir = await Directory('${temp.path}/wardrobe-catalog-v1').create();
  final files = <(File, FileStat)>[];
  await for (final entity in dir.list(followLinks: false)) {
    if (entity is File) files.add((entity, await entity.stat()));
  }
  files.sort((a, b) => b.$2.modified.compareTo(a.$2.modified));
  var bytes = 0;
  for (final (file, stat) in files) {
    bytes += stat.size;
    if (bytes > 160 * 1024 * 1024 ||
        DateTime.now().difference(stat.modified) > const Duration(days: 14)) {
      try {
        await file.delete();
      } on FileSystemException {
        /* cache only */
      }
    }
  }
  return dir;
}

Future<Uint8List> _load(String url) => _inFlight.putIfAbsent(url, () async {
  try {
    File? file;
    try {
      final dir = await (_directory ??= _openCache());
      final key = _fileKey(url);
      file = File('${dir.path}/$key');
      if (await file.exists()) {
        final bytes = await file.readAsBytes();
        if (bytes.isNotEmpty && bytes.length <= _limit) return bytes;
      }
    } catch (_) {
      _directory = null;
    }
    final client = http.Client();
    late Uint8List bytes;
    try {
      final response = await client
          .send(http.Request('GET', Uri.parse(url)))
          .timeout(const Duration(seconds: 15));
      if (response.statusCode != 200 ||
          (response.contentLength ?? 0) > _limit) {
        throw StateError(
          'Wardrobe image not available (${response.statusCode})',
        );
      }
      final builder = BytesBuilder(copy: false);
      await for (final chunk in response.stream.timeout(
        const Duration(seconds: 15),
      )) {
        if (builder.length + chunk.length > _limit)
          throw StateError('Wardrobe image too large');
        builder.add(chunk);
      }
      bytes = builder.takeBytes();
      if (bytes.isEmpty) throw StateError('Empty Wardrobe image');
    } finally {
      client.close();
    }
    if (file != null) {
      try {
        final partial = await File('${file.path}.partial').writeAsBytes(bytes);
        await partial.rename(file.path);
      } on FileSystemException {
        /* render without storage */
      }
    }
    return bytes;
  } finally {
    _inFlight.remove(url);
  }
});

class _DiskImage extends ImageProvider<_DiskImage> {
  const _DiskImage(this.url);
  final String url;
  @override
  Future<_DiskImage> obtainKey(ImageConfiguration configuration) =>
      SynchronousFuture(this);
  @override
  ImageStreamCompleter loadImage(_DiskImage key, ImageDecoderCallback decode) =>
      MultiFrameImageStreamCompleter(codec: _decode(key, decode), scale: 1);

  Future<ui.Codec> _decode(_DiskImage key, ImageDecoderCallback decode) async {
    return decode(await ui.ImmutableBuffer.fromUint8List(await _load(key.url)));
  }

  @override
  bool operator ==(Object other) => other is _DiskImage && other.url == url;
  @override
  int get hashCode => url.hashCode;
}
