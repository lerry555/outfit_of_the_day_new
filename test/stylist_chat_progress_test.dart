import 'package:flutter_test/flutter_test.dart';

import '../lib/models/stylist_chat_progress.dart';

void main() {
  test(
    'waiting copy rotates within the request without claiming completion',
    () {
      expect(StylistWaitingCopy.rotationInterval, const Duration(seconds: 5));
      expect(StylistWaitingCopy.sequence(StylistWaitingCopy.outfit), [
        'Skladám outfit z tvojho šatníka',
        'Prezerám kúsky v šatníku',
        'Porovnávam, čo spolu ladí',
        'Hľadám kombináciu, ktorá dáva zmysel',
      ]);
      expect(StylistWaitingCopy.sequence('Hľadám inú mikinu'), [
        'Hľadám inú mikinu',
        'Pozerám možné náhrady v šatníku',
        'Porovnávam ich so zvyškom outfitu',
        'Hľadám náhradu bez zmeny ostatných kúskov',
      ]);
      for (final label in [
        StylistWaitingCopy.photoUpload,
        StylistWaitingCopy.recovery,
        StylistWaitingCopy.reconnecting,
      ]) {
        expect(StylistWaitingCopy.sequence(label), [label]);
      }
      for (final label in [
        StylistWaitingCopy.advice,
        StylistWaitingCopy.shopping,
        StylistWaitingCopy.photoReview,
        StylistWaitingCopy.photoWardrobe,
        StylistWaitingCopy.reply,
      ]) {
        final labels = StylistWaitingCopy.sequence(label);
        expect(labels, hasLength(2));
        expect(labels.first, label);
        expect(labels.last, isNot(contains('hotov')));
      }
    },
  );

  test('clear single edits get a steady garment-specific waiting label', () {
    const edits = {
      'Môžeš mi k tomu dať inú mikinu?': 'Hľadám inú mikinu',
      'Mozes mi k tomu dat ine nohavice?': 'Hľadám iné nohavice',
      'Prosím vymeň mi topánky.': 'Hľadám iné topánky',
      'Skús iné tričko': 'Hľadám iné tričko',
      'Daj inú košeľu': 'Hľadám inú košeľu',
    };
    for (final entry in edits.entries) {
      expect(
        stylistTextWaitingLabelSk(entry.key, hasOutfit: true),
        entry.value,
      );
      expect(
        stylistTextWaitingLabelSk(entry.key, hasOutfit: false),
        'Pripravujem odpoveď',
      );
    }
  });

  test(
    'outfit requests and regular chat do not pretend to have progressed',
    () {
      expect(
        stylistTextWaitingLabelSk(
          'Vyber mi pohodlný outfit na bežný deň.',
          hasOutfit: false,
        ),
        'Skladám outfit z tvojho šatníka',
      );
      for (final message in [
        'Ďakujem',
        'Nevymieňaj mikinu',
        'Vymeň mikinu a topánky',
        'Vymeň mikinu za zelenú',
        'Vyber mi iné topánky, ale nemen nohavice',
        'Mám ísť v tom do divadla?',
      ]) {
        expect(
          stylistTextWaitingLabelSk(message, hasOutfit: true),
          'Pripravujem odpoveď',
          reason: message,
        );
      }
    },
  );

  test('advice and shopping are distinct from wardrobe generation', () {
    expect(
      stylistTextWaitingLabelSk('Hodí sa k tomu iná mikina?', hasOutfit: true),
      StylistWaitingCopy.advice,
    );
    expect(
      stylistTextWaitingLabelSk('Kde kúpim zimné topánky?', hasOutfit: false),
      StylistWaitingCopy.shopping,
    );
  });

  test('slow work and recovery never promise a notification or completion', () {
    expect(StylistWaitingCopy.longWait, 'Trvá to trochu dlhšie');
    expect(StylistWaitingCopy.photoUpload, 'Nahrávam fotku');
    expect(
      StylistWaitingCopy.photoReview,
      isNot(StylistWaitingCopy.photoWardrobe),
    );
    expect(StylistWaitingCopy.recovery, isNot(StylistWaitingCopy.reconnecting));
    for (final copy in [
      StylistWaitingCopy.longWait,
      StylistWaitingCopy.recovery,
      StylistWaitingCopy.reconnecting,
      StylistWaitingCopy.photoUpload,
      StylistWaitingCopy.photoReview,
      StylistWaitingCopy.photoWardrobe,
    ]) {
      expect(copy, isNot(contains('upozornenie')));
      expect(copy, isNot(contains('hotov')));
    }
  });

  test('Stylist progress uses one calm stable user-facing status', () {
    final labels = StylistChatProgressPhase.values
        .map((phase) => phase.labelSk)
        .toList(growable: false);

    expect(labels.every((label) => label == 'Pripravujem odpoveď…'), isTrue);
    expect(labels.toSet(), <String>{'Pripravujem odpoveď…'});
  });

  test(
    'Stylist progress contract keeps the expected internal pipeline order',
    () {
      expect(StylistChatProgressPhase.values, <StylistChatProgressPhase>[
        StylistChatProgressPhase.resolvingContext,
        StylistChatProgressPhase.checkingWeather,
        StylistChatProgressPhase.thinkingWithContext,
        StylistChatProgressPhase.analyzingWardrobe,
        StylistChatProgressPhase.buildingOutfit,
        StylistChatProgressPhase.finalizing,
      ]);
    },
  );

  test('user-facing progress never leaks implementation/debug language', () {
    final combined = StylistChatProgressPhase.values
        .map((phase) => phase.labelSk.toLowerCase())
        .join(' ');

    for (final forbidden in <String>[
      'gpt',
      'validator',
      'candidate',
      'kontext',
      'počasie',
      'satnik',
      'šatník',
      'vyhodnocujem',
      'kontrolujem',
    ]) {
      expect(combined, isNot(contains(forbidden)), reason: forbidden);
    }
  });
}
