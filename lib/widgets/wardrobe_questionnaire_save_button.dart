import 'package:flutter/material.dart';

import 'ootd_cta_system.dart';

/// Confirms the first tap before any upload or write completes.
class WardrobeQuestionnaireSaveButton extends StatefulWidget {
  const WardrobeQuestionnaireSaveButton({
    super.key,
    required this.onSave,
    required this.onSavingChanged,
  });

  final Future<void> Function() onSave;
  final ValueChanged<bool> onSavingChanged;

  @override
  State<WardrobeQuestionnaireSaveButton> createState() =>
      _WardrobeQuestionnaireSaveButtonState();
}

class _WardrobeQuestionnaireSaveButtonState
    extends State<WardrobeQuestionnaireSaveButton> {
  bool _saving = false;

  Future<void> _submit() async {
    // A second tap can arrive before Flutter redraws the disabled button.
    if (_saving) return;
    setState(() => _saving = true);
    widget.onSavingChanged(true);
    FocusManager.instance.primaryFocus?.unfocus();
    try {
      await widget.onSave();
    } finally {
      if (mounted) {
        setState(() => _saving = false);
        widget.onSavingChanged(false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    return Semantics(
      liveRegion: _saving,
      child: OotdPrimaryButton(
        text: _saving ? 'Ukladám…' : 'Uložiť do šatníka',
        onPressed: _saving ? null : _submit,
        isLoading: _saving,
        showTrailingArrow: false,
        height: 52,
        borderRadius: 18,
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
      ),
    );
  }
}
