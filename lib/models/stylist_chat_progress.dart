/// Internal phases of the AI Stylist pipeline.
///
/// The pipeline can still report detailed phases for diagnostics, but the UI
/// deliberately keeps one calm status per request. A phase is not evidence that
/// the server has actually finished a step.
enum StylistChatProgressPhase {
  resolvingContext,
  checkingWeather,
  thinkingWithContext,
  analyzingWardrobe,
  buildingOutfit,
  finalizing,
}

extension StylistChatProgressPhaseUi on StylistChatProgressPhase {
  /// Stable, user-facing copy. Phase detail stays internal/observable only.
  String get labelSk => '${StylistWaitingCopy.reply}…';
}

typedef StylistChatProgressCallback =
    void Function(StylistChatProgressPhase phase);

abstract final class StylistWaitingCopy {
  static const reply = 'Pripravujem odpoveď';
  static const outfit = 'Skladám outfit z tvojho šatníka';
  static const advice = 'Rozmýšľam, čo sa k tomu hodí';
  static const shopping = 'Pozerám možnosti';
  static const photoUpload = 'Nahrávam fotku';
  static const photoReview = 'Prezerám si tvoj outfit';
  static const photoWardrobe = 'Hľadám vhodný kúsok v šatníku';
  static const recovery = 'Načítavam odpoveď';
  static const reconnecting = 'Skúšam načítať odpoveď';
  static const longWait = 'Trvá to trochu dlhšie';

  static const rotationInterval = Duration(seconds: 5);

  /// Contextual ways to describe the same request, not server milestones.
  static List<String> sequence(String initialLabel) {
    final alternatives = switch (initialLabel) {
      outfit => const [
        'Prezerám kúsky v šatníku',
        'Porovnávam, čo spolu ladí',
        'Hľadám kombináciu, ktorá dáva zmysel',
      ],
      advice => const ['Hľadám praktický tip'],
      shopping => const ['Porovnávam možnosti podľa tvojho zadania'],
      photoReview => const ['Všímam si farby a strih'],
      photoWardrobe => const ['Porovnávam, čo k outfitu sadne'],
      reply => const ['Ešte nad tým premýšľam'],
      _ when initialLabel.startsWith('Hľadám in') => const [
        'Pozerám možné náhrady v šatníku',
        'Porovnávam ich so zvyškom outfitu',
        'Hľadám náhradu bez zmeny ostatných kúskov',
      ],
      _ => const <String>[],
    };
    return [initialLabel, ...alternatives];
  }
}

/// Client-only wording for a clear request, not a second intent router.
/// Ambiguous, negative, or multi-piece messages stay neutral.
String stylistTextWaitingLabelSk(String message, {required bool hasOutfit}) {
  final normalized = message
      .toLowerCase()
      .replaceAllMapped(_progressDiacritics, (match) {
        return _progressFold[match[0]]!;
      })
      .replaceAll(RegExp(r'[\u0300-\u036f]'), '')
      .trim()
      .replaceFirst(RegExp(r'[.!?]+$'), '')
      .replaceAll(RegExp(r'\s+'), ' ')
      .trim();
  if (hasOutfit) {
    final replace = _explicitProgressSwap.firstMatch(normalized);
    final item = _progressGarments[replace?.group(1)];
    if (item != null) return 'Hľadám $item';
  }
  if (_explicitProgressOutfit.hasMatch(normalized)) {
    return StylistWaitingCopy.outfit;
  }
  if (_explicitProgressShopping.hasMatch(normalized)) {
    return StylistWaitingCopy.shopping;
  }
  if (_explicitProgressAdvice.hasMatch(normalized)) {
    return StylistWaitingCopy.advice;
  }
  return StylistWaitingCopy.reply;
}

const _progressFold = <String, String>{
  'á': 'a',
  'ä': 'a',
  'č': 'c',
  'ď': 'd',
  'é': 'e',
  'í': 'i',
  'ľ': 'l',
  'ĺ': 'l',
  'ň': 'n',
  'ó': 'o',
  'ô': 'o',
  'ŕ': 'r',
  'š': 's',
  'ť': 't',
  'ú': 'u',
  'ý': 'y',
  'ž': 'z',
};
final _progressDiacritics = RegExp('[${_progressFold.keys.join()}]');

const _progressGarments = <String, String>{
  'mikinu': 'inú mikinu',
  'sveter': 'iný sveter',
  'tricko': 'iné tričko',
  'koselu': 'inú košeľu',
  'bluzku': 'inú blúzku',
  'bundu': 'inú bundu',
  'kabat': 'iný kabát',
  'nohavice': 'iné nohavice',
  'rifle': 'iné rifle',
  'gate': 'iné nohavice',
  'teplaky': 'iné tepláky',
  'kratasy': 'iné kraťasy',
  'suknu': 'inú sukňu',
  'topanky': 'iné topánky',
  'tenisky': 'iné tenisky',
  'cizmy': 'iné čižmy',
  'obuv': 'inú obuv',
  'saty': 'iné šaty',
  'overal': 'iný overal',
};
final _explicitProgressSwap = RegExp(
  r'^(?:(?:prosim )?(?:vymen|zmen|nahrad)(?: mi)? (?:(?:ine|inu|iny) )?|'
  r'(?:prosim )?(?:(?:mozes|mohol by si|vedel by si)(?: mi)?(?: k tomu)? dat|'
  r'daj(?: mi)?(?: k tomu)?|skus(?: mi)?(?: k tomu)?) (?:ine|iny|inu) )'
  r'([a-z]+)(?: prosim)?$',
);
final _explicitProgressOutfit = RegExp(
  r'^(?:prosim )?(?:vyber|vyskladaj|poskladaj|navrhni|daj)(?: mi)? '
  r'(?:(?:novy|iny|cely|pohodlny|bezny) )?outfit(?:$| (?:na|do|pre|zo|bez)\b)',
);
final _explicitProgressShopping = RegExp(
  r'^(?:prosim )?(?:kde (?:kupim|zozeniem)|chcem kupit|najdi mi (?:v obchode|na kupu))\b',
);
final _explicitProgressAdvice = RegExp(
  r'^(?:hodi sa|ladia|ladi|s cim (?:nosit|skombinovat)|ako (?:nosit|skombinovat))\b',
);
