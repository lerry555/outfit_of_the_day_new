import 'package:flutter/foundation.dart';

/// Server-owned, non-outfit style consultation display. Malformed or stale
/// metadata must never hide the ordinary assistant reply.
@immutable
class StylistStyleConsultation {
  const StylistStyleConsultation._({
    required this.intro,
    required this.bestItemIds,
    required this.compromiseItemIds,
    required this.recommendedText,
    required this.offerPrompt,
  });
  final String intro;
  final List<String> bestItemIds;
  final List<String> compromiseItemIds;
  final String recommendedText;
  final String offerPrompt;

  static StylistStyleConsultation? parse(
    Object? raw,
    Iterable<String> displayIds,
  ) {
    if (raw is! Map) return null;
    String? stringField(String key) {
      final value = raw[key];
      return value is String && value.trim().isNotEmpty && value.length <= 8000
          ? value.trim()
          : null;
    }

    List<String>? group(String key) {
      final value = raw[key];
      if (value is! List ||
          !value.every((id) => id is String && id.isNotEmpty)) {
        return null;
      }
      return List<String>.unmodifiable(value.cast<String>());
    }

    final intro = stringField('intro');
    final recommended =
        raw['recommendedText'] is String &&
            (raw['recommendedText'] as String).length <= 8000
        ? (raw['recommendedText'] as String).trim()
        : null;
    final prompt = stringField('offerPrompt');
    final best = group('bestItemIds');
    final compromise = group('compromiseItemIds');
    if (intro == null ||
        recommended == null ||
        prompt == null ||
        best == null ||
        compromise == null)
      return null;
    final ids = [...best, ...compromise];
    final materialized = displayIds.toSet();
    if (ids.length != ids.toSet().length ||
        ids.length != materialized.length ||
        !ids.every(materialized.contains))
      return null;
    return StylistStyleConsultation._(
      intro: intro,
      bestItemIds: best,
      compromiseItemIds: compromise,
      recommendedText: recommended,
      offerPrompt: prompt,
    );
  }

  Map<String, dynamic> toMap() => {
    'intro': intro,
    'bestItemIds': bestItemIds,
    'compromiseItemIds': compromiseItemIds,
    'recommendedText': recommendedText,
    'offerPrompt': offerPrompt,
  };
}
