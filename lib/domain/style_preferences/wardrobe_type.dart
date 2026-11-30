/// Voluntary wardrobe context. It describes the collection, not a person's
/// biological sex or gender identity, and defaults safely to [unspecified].
enum WardrobeType {
  male,
  female,
  unspecified;

  String get wireName => name;

  String get slovakLabel => switch (this) {
    WardrobeType.male => 'Mužský šatník',
    WardrobeType.female => 'Ženský šatník',
    WardrobeType.unspecified => 'Nechcem určiť',
  };

  static WardrobeType parse(Object? value) {
    return switch (value?.toString().trim().toLowerCase()) {
      'male' => WardrobeType.male,
      'female' => WardrobeType.female,
      _ => WardrobeType.unspecified,
    };
  }
}

/// A missing document means a first-time account. Existing legacy profiles
/// remain compatible and are never repeatedly interrupted; their missing
/// wardrobe type safely resolves to [WardrobeType.unspecified].
bool shouldAskWardrobeTypeOnboarding({
  required bool preferencesDocumentExists,
  required Object? onboardingCompleted,
}) {
  if (!preferencesDocumentExists) return true;
  if (onboardingCompleted == true) return false;
  return false;
}
