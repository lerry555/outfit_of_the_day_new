import 'package:flutter_test/flutter_test.dart';
import 'package:outfitofTheDay/data/conversation_decision.dart';
import 'package:outfitofTheDay/debug/stylist_conversation_qa_runner.dart';
import 'package:outfitofTheDay/utils/activity_traits_inferencer.dart';
import 'package:outfitofTheDay/utils/conversation_reasoner.dart';
import 'package:outfitofTheDay/utils/dress_code_resolver.dart';

void main() {
  // Exercise the original failing inputs and their original expected actions.
  // Keep these visible separately from the aggregate QA runner assertion.
  const regressions = <String>{
    'routine_9',
    'routine_10',
    'routine_17',
    'routine_65',
    'routine_78',
    'routine_79',
    'routine_91',
    'routine_104',
    'routine_105',
    'veceru',
    'fitko',
    'koncert typo',
    'koncert GPS',
    'koncert hala',
    'koncert Bratislava',
    'koncert Praha',
  };
  final cases = StylistConversationQaRunner.allCases().where(
    (entry) => regressions.contains(entry.label),
  );
  test('all 16 affected cases are still present', () {
    expect(cases.map((entry) => entry.label), unorderedEquals(regressions));
  });
  for (final entry in cases) {
    test('local occasion ${entry.label} uses known time and location', () {
      final result = StylistConversationQaRunner.evaluateCase(entry);
      expect(entry.expected, ConversationAction.generate);
      expect(result.decision.action, entry.expected);
    });
  }

  test(
    'routine words never override a missing outdoor location or country',
    () {
      for (final text in [
        'Idem na večeru po túre o 18:00, potrebujem outfit.',
        'Idem do fitka v Austrálii o 9:00, potrebujem outfit.',
      ]) {
        final decision = ConversationReasoner.evaluate(
          conversation: text,
          gpsCityLabel: 'Martin, Slovakia',
        );
        expect(decision.action, ConversationAction.clarify);
        expect(
          decision.missingInformation,
          anyOf(
            MissingInformation.specificLocation,
            MissingInformation.destination,
          ),
        );
      }
      expect(
        ActivityTraitsInferencer.infer('Zajtra večer').routineLocal,
        isFalse,
      );
    },
  );

  test(
    'concert venue and start are distinct hints, invalid hours are not starts',
    () {
      expect(
        DressCodeResolver.needsVenueClarification('Koncert v hale'),
        isFalse,
      );
      expect(
        DressCodeResolver.needsVenueClarification('Koncert okolo 19:30'),
        isFalse,
      );
      for (final text in [
        'Koncert',
        'Koncert o 28:00',
        'Koncert o 19:80',
        'Koncert od 15.12.',
        'Koncert o 15 minút',
      ]) {
        expect(DressCodeResolver.needsVenueClarification(text), isTrue);
      }
      expect(
        ConversationReasoner.evaluate(
          conversation: 'Idem na koncert vonku, potrebujem outfit.',
          gpsCityLabel: 'Martin, Slovakia',
        ).action,
        ConversationAction.clarify,
      );
    },
  );
}
