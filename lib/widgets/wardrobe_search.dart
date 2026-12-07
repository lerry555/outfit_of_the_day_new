import 'package:flutter/material.dart';

import '../app/app_appearance.dart';
import 'showroom_icon.dart';

/// One route for typing and confirming. Dismissing its backdrop applies the
/// text too, so no search or sorting sheet is left underneath the keyboard.
Future<String> showWardrobeSearch(
  BuildContext context,
  String initialQuery,
) async {
  var draft = initialQuery;
  final appearance = WardrobeAppearance.of(context);
  final submitted = await showDialog<String>(
    context: context,
    barrierDismissible: true,
    barrierColor: Colors.black26,
    builder: (dialogContext) => Align(
      alignment: Alignment.topCenter,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 560),
          child: Material(
            elevation: 3,
            color: appearance.surface,
            borderRadius: BorderRadius.circular(20),
            clipBehavior: Clip.antiAlias,
            child: TextFormField(
              key: const ValueKey('wardrobe-search-field'),
              initialValue: initialQuery,
              autofocus: true,
              textInputAction: TextInputAction.done,
              maxLines: 1,
              style: TextStyle(color: appearance.text),
              cursorColor: appearance.accent,
              onChanged: (value) => draft = value,
              onFieldSubmitted: (value) => Navigator.pop(dialogContext, value),
              decoration: InputDecoration(
                hintText: 'Hľadať v šatníku…',
                hintStyle: TextStyle(color: appearance.muted),
                prefixIcon: Padding(
                  padding: const EdgeInsets.all(14),
                  child: ShowroomIcon(
                    ShowroomGlyph.search,
                    color: appearance.muted,
                  ),
                ),
                suffixIcon: IconButton(
                  tooltip: 'Zobraziť výsledky',
                  onPressed: () => Navigator.pop(dialogContext, draft),
                  icon: Icon(Icons.check_rounded, color: appearance.accent),
                ),
                border: InputBorder.none,
                enabledBorder: InputBorder.none,
                focusedBorder: InputBorder.none,
                filled: true,
                fillColor: appearance.surface,
                contentPadding: const EdgeInsets.symmetric(vertical: 14),
              ),
            ),
          ),
        ),
      ),
    ),
  );
  return (submitted ?? draft).trim();
}

class WardrobeSearchChip extends StatelessWidget {
  const WardrobeSearchChip({
    super.key,
    required this.query,
    required this.onClear,
  });

  final String query;
  final VoidCallback onClear;

  @override
  Widget build(BuildContext context) {
    final appearance = WardrobeAppearance.of(context);
    final value = query.trim();
    if (value.isEmpty) return const SizedBox.shrink();
    return ConstrainedBox(
      constraints: const BoxConstraints(maxWidth: 220),
      child: InputChip(
        key: const ValueKey('wardrobe-active-search-filter'),
        label: Text(value, maxLines: 1, overflow: TextOverflow.ellipsis),
        labelStyle: TextStyle(color: appearance.text),
        deleteIcon: Icon(Icons.close, size: 16, color: appearance.text),
        deleteButtonTooltipMessage: 'Zrušiť filter: $value',
        onDeleted: onClear,
        backgroundColor: appearance.surface,
        side: BorderSide(color: appearance.accent.withValues(alpha: .64)),
        shape: const StadiumBorder(),
      ),
    );
  }
}
