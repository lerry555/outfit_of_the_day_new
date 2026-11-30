import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:outfitofTheDay/domain/style_preferences/user_style_preferences.dart';
import 'package:outfitofTheDay/domain/style_preferences/wardrobe_type.dart';

void main() {
  test('wardrobe type defaults safely and only accepts the three wire values', () {
    expect(UserStylePreferences.fromMap(null).wardrobeType, WardrobeType.unspecified);
    expect(UserStylePreferences.fromMap({'wardrobeType': 'male'}).wardrobeType, WardrobeType.male);
    expect(UserStylePreferences.fromMap({'wardrobeType': 'female'}).wardrobeType, WardrobeType.female);
    expect(UserStylePreferences.fromMap({'wardrobeType': 'anything else'}).wardrobeType, WardrobeType.unspecified);
  });

  test('new accounts are asked once while legacy profiles remain compatible', () {
    expect(
      shouldAskWardrobeTypeOnboarding(
        preferencesDocumentExists: false,
        onboardingCompleted: null,
      ),
      isTrue,
    );
    expect(
      shouldAskWardrobeTypeOnboarding(
        preferencesDocumentExists: true,
        onboardingCompleted: true,
      ),
      isFalse,
    );
    expect(
      shouldAskWardrobeTypeOnboarding(
        preferencesDocumentExists: true,
        onboardingCompleted: null,
      ),
      isFalse,
    );
  });

  test('profile editor, voluntary onboarding, and backend contracts stay wired', () {
    final editor = File('lib/screens/style_preferences_screen.dart').readAsStringSync();
    final gate = File('lib/screens/wardrobe_type_onboarding_gate.dart').readAsStringSync();
    final type = File('lib/domain/style_preferences/wardrobe_type.dart').readAsStringSync();
    final auth = File('lib/screens/auth_gate.dart').readAsStringSync();
    expect(editor.contains("'wardrobeType'"), isTrue);
    expect(editor.contains('Typ šatníka'), isTrue);
    expect(type.contains('Nechcem určiť'), isTrue);
    expect(gate.contains("'wardrobeTypeOnboardingCompleted'"), isTrue);
    expect(auth.contains('WardrobeTypeOnboardingGate'), isTrue);
  });
}
