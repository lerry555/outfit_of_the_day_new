import 'package:flutter/widgets.dart';

ImageProvider<Object> wardrobeDiskImage(String url) => NetworkImage(url);

Future<void> prefetchWardrobeDiskImage(String url) async {}

Future<bool> hasWardrobeDiskImage(String url) async => false;
