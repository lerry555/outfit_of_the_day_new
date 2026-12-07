import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:outfitofTheDay/screens/stylist_chat_screen.dart';

void main() {
  test('saved history restores all turns and retains outfit-only cards', () {
    const piece = {'id': 'jacket', 'stylistSelectionReason': 'Teplá vrstva.'};
    final messages = [
      for (var index = 0; index < 14; index++)
        StylistChatMessage(text: 'Turn $index', isUser: index.isEven),
      const StylistChatMessage(
        text: '',
        isUser: false,
        suggestedItems: [piece],
      ),
      const StylistChatMessage(
        text: '',
        isUser: false,
        resultingOutfitItems: [piece],
      ),
      const StylistChatMessage(
        text: '',
        isUser: true,
        imageUrl: 'https://example.test/photo',
      ),
      const StylistChatMessage(
        text: 'Temporary hint',
        isUser: false,
        ephemeral: true,
      ),
    ];
    final restored = StylistChatMessage.restoreHistory([
      for (final message in messages)
        if (message.isPersistable) message.toMap(),
    ]);

    expect(restored, hasLength(17));
    expect(restored.first.text, 'Turn 0');
    expect(restored[13].text, 'Turn 13');
    expect(restored[14].suggestedItems.single, piece);
    expect(restored[15].suggestedItems.single, piece);
    expect(restored.last.imageUrl, 'https://example.test/photo');
  });

  test(
    'saved display records restore, but plain follow-ups do not repeat outfit',
    () {
      const piece = {'id': 'jacket'};
      final restored = StylistChatMessage.restoreHistory([
        {
          'text': 'Outfit',
          'displayItems': [piece],
          'sourceJobId': 'job-42',
        },
        {
          'text': 'The colors work together.',
          'resultingOutfitItems': [piece],
        },
      ]);
      expect(restored.first.sourceJobId, 'job-42');
      expect(restored.first.suggestedItems.single, piece);
      expect(restored.last.suggestedItems, isEmpty);
      expect(restored.last.resultingOutfitItems.single, piece);
    },
  );

  test(
    'ordinary entry does not resume a thread; history can recover its own job',
    () {
      final source = File(
        'lib/screens/stylist_chat_screen.dart',
      ).readAsStringSync();
      expect(source, contains('if (intent == null) return;'));
      expect(source, isNot(contains('_openMostRecentChat')));
      final textTurn = source
          .split('Future<void> _sendMessage()')[1]
          .split('Future<void> _sendQuickReply(')
          .first;
      expect(
        textTurn.indexOf('await _persistNow()'),
        lessThan(textTurn.indexOf('_stylistSimpleAgentService.sendTurn(')),
      );
      expect(textTurn, contains('chatId: sendingChatId'));
      expect(
        source,
        contains('_recoverTextJobFromHistory(chatId, pendingJobId)'),
      );
      expect(source, contains('_scrollToBottom(persist: false)'));
    },
  );
}
