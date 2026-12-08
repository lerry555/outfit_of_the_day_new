import 'dart:async';
import 'dart:convert';

import 'package:flutter/widgets.dart';
import '../domain/wardrobe_v2/home_daily_plan_policy.dart';
import '../utils/wardrobe_disk_image.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// The prefs instance is already loaded before the first Flutter frame.
abstract final class HomeReadyPlanStore {
  static SharedPreferences? _preferences;

  static void initialize(SharedPreferences preferences) {
    _preferences = preferences;
  }

  static String _key(String uid) => 'home_ready_plan_v1:$uid';

  static Map<String, Map<String, dynamic>> read(String uid) {
    if (uid.isEmpty) return {};
    try {
      final raw = _preferences?.getString(_key(uid));
      if (raw == null) return {};
      final decoded = jsonDecode(raw) as Map<String, dynamic>;
      return {
        for (final entry in decoded.entries)
          if (entry.value is Map)
            entry.key: Map<String, dynamic>.from(entry.value as Map),
      };
    } catch (_) {
      return {};
    }
  }

  static const imageCacheWidth = 720;

  static ImageProvider<Object> image(String url) =>
      ResizeImage.resizeIfNeeded(imageCacheWidth, null, wardrobeDiskImage(url));

  static Future<void> warmVisibleImages(String uid, DateTime date) async {
    final cached = read(uid);
    final urls = <String>{};
    for (final day in HomeDailyPlanPolicy.window(date).take(2)) {
      final key = day.toIso8601String().substring(0, 10);
      final maps = cached[key]?['items'];
      if (maps is! List) continue;
      for (final item in maps) {
        if (item is Map && item['imageUrl'] is String) {
          urls.add(item['imageUrl'] as String);
        }
      }
    }
    await Future.wait(urls.map((url) => warmImage(url, cachedOnly: true)));
  }

  /// Decode with the exact key the widget uses. Prewarming never blocks on a
  /// download at launch; new plans are published only after their fetch succeeds.
  static Future<bool> warmImage(String url, {bool cachedOnly = false}) async {
    try {
      if (cachedOnly && !await hasWardrobeDiskImage(url)) return false;
      final complete = Completer<bool>();
      final stream = image(url).resolve(ImageConfiguration.empty);
      late final ImageStreamListener listener;
      listener = ImageStreamListener(
        (frame, _) {
          frame.dispose();
          if (!complete.isCompleted) complete.complete(true);
        },
        onError: (error, stack) {
          if (!complete.isCompleted) complete.complete(false);
        },
      );
      stream.addListener(listener);
      try {
        return await complete.future.timeout(
          const Duration(seconds: 12),
          onTimeout: () => false,
        );
      } finally {
        stream.removeListener(listener);
      }
    } catch (_) {
      return false;
    }
  }

  static Future<void> write(
    String uid,
    Map<String, Map<String, dynamic>> days,
  ) async {
    if (uid.isEmpty) return;
    await _preferences?.setString(_key(uid), jsonEncode(days));
  }
}
