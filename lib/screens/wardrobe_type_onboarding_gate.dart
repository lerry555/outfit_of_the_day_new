import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';

import '../domain/style_preferences/wardrobe_type.dart';
import 'main_navigation.dart';

/// A lightweight first-sign-in question. Existing preference documents and
/// missing legacy values both remain safely [WardrobeType.unspecified].
class WardrobeTypeOnboardingGate extends StatefulWidget {
  const WardrobeTypeOnboardingGate({super.key, required this.user});

  final User user;

  @override
  State<WardrobeTypeOnboardingGate> createState() =>
      _WardrobeTypeOnboardingGateState();
}

class _WardrobeTypeOnboardingGateState extends State<WardrobeTypeOnboardingGate> {
  Future<bool>? _needsChoice;

  @override
  void initState() {
    super.initState();
    _needsChoice = _loadNeed();
  }

  Future<bool> _loadNeed() async {
    try {
      final doc = await FirebaseFirestore.instance
          .collection('users')
          .doc(widget.user.uid)
          .collection('stylePreferences')
          .doc('main')
          .get();
      // A new account has no preferences document yet. Existing legacy
      // profiles are never repeatedly interrupted; the explicit completion
      // marker preserves the distinction for accounts that answered later.
      return shouldAskWardrobeTypeOnboarding(
        preferencesDocumentExists: doc.exists,
        onboardingCompleted: doc.data()?['wardrobeTypeOnboardingCompleted'],
      );
    } catch (_) {
      return false;
    }
  }

  @override
  Widget build(BuildContext context) {
    return FutureBuilder<bool>(
      future: _needsChoice,
      builder: (context, snapshot) {
        if (snapshot.connectionState != ConnectionState.done) {
          return const Scaffold(body: Center(child: CircularProgressIndicator()));
        }
        if (snapshot.data != true) return const MainNavigation();
        return _WardrobeTypeOnboarding(user: widget.user);
      },
    );
  }
}

class _WardrobeTypeOnboarding extends StatefulWidget {
  const _WardrobeTypeOnboarding({required this.user});
  final User user;

  @override
  State<_WardrobeTypeOnboarding> createState() => _WardrobeTypeOnboardingState();
}

class _WardrobeTypeOnboardingState extends State<_WardrobeTypeOnboarding> {
  WardrobeType _selected = WardrobeType.unspecified;
  bool _saving = false;

  Future<void> _continue() async {
    if (_saving) return;
    setState(() => _saving = true);
    try {
      await FirebaseFirestore.instance
          .collection('users')
          .doc(widget.user.uid)
          .collection('stylePreferences')
          .doc('main')
          .set({
        'wardrobeType': _selected.wireName,
        'wardrobeTypeContextVersion': 'wardrobe-type-context-v1',
        'wardrobeTypeOnboardingCompleted': true,
        'updatedAt': FieldValue.serverTimestamp(),
      }, SetOptions(merge: true));
      if (!mounted) return;
      Navigator.of(context).pushReplacement(
        MaterialPageRoute<void>(builder: (_) => const MainNavigation()),
      );
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Nastavenie sa nepodarilo uložiť. Skús to znova.')),
      );
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    return Scaffold(
      backgroundColor: theme.scaffoldBackgroundColor,
      body: SafeArea(
        child: Center(
          child: Padding(
            padding: const EdgeInsets.all(24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 440),
              child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text('Pre koho budeš vytvárať šatník?', style: theme.textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
                const SizedBox(height: 10),
                Text('Pomôže nám to lepšie rozpoznávať a prezentovať tvoje oblečenie. Je to dobrovoľné nastavenie typu šatníka, nie údaj o tvojej identite.', style: theme.textTheme.bodyMedium?.copyWith(height: 1.4)),
                const SizedBox(height: 20),
                ...WardrobeType.values.map((type) => Padding(
                  padding: const EdgeInsets.only(bottom: 8),
                  child: RadioListTile<WardrobeType>(
                    value: type,
                    groupValue: _selected,
                    activeColor: colors.primary,
                    title: Text(type.slovakLabel),
                    onChanged: _saving ? null : (value) => setState(() => _selected = value ?? WardrobeType.unspecified),
                  ),
                )),
                const SizedBox(height: 12),
                SizedBox(width: double.infinity, child: ElevatedButton(
                  onPressed: _saving ? null : _continue,
                  style: ElevatedButton.styleFrom(backgroundColor: colors.primary, foregroundColor: colors.onPrimary),
                  child: _saving ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2)) : const Text('Pokračovať'),
                )),
              ]),
            ),
          ),
        ),
      ),
    );
  }
}
