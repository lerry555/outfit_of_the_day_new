import 'dart:async';

import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// One shared layout choice for the whole wardrobe, not one per category tab.
/// Store only the preference so leaving Wardrobe can still release its images.
class WardrobeViewPreference extends StatefulWidget {
  const WardrobeViewPreference({super.key, required this.builder});

  final Widget Function(BuildContext, bool showGrid, VoidCallback toggleView)
  builder;

  @override
  State<WardrobeViewPreference> createState() => _WardrobeViewPreferenceState();
}

class _WardrobeViewPreferenceState extends State<WardrobeViewPreference> {
  static const _key = 'wardrobe_show_grid_v1';
  late final _preferences = SharedPreferences.getInstance();
  bool? _selectedGrid;

  Future<void> _save(SharedPreferences preferences, bool showGrid) async {
    try {
      await preferences.setBool(_key, showGrid);
    } catch (error) {
      debugPrint('Could not save wardrobe view preference: $error');
    }
  }

  @override
  Widget build(BuildContext context) {
    return FutureBuilder<SharedPreferences>(
      future: _preferences,
      builder: (context, snapshot) {
        if (snapshot.connectionState != ConnectionState.done) {
          return const SizedBox.expand();
        }
        final preferences = snapshot.data;
        final showGrid = _selectedGrid ?? preferences?.getBool(_key) ?? false;
        return widget.builder(context, showGrid, () {
          final next = !(_selectedGrid ?? showGrid);
          setState(() => _selectedGrid = next);
          if (preferences != null) unawaited(_save(preferences, next));
        });
      },
    );
  }
}
