import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:outfitofTheDay/widgets/wardrobe_questionnaire_save_button.dart';

void main() {
  testWidgets('acknowledges the first tap and ignores duplicates', (
    tester,
  ) async {
    final write = Completer<void>();
    final states = <bool>[];
    var saves = 0;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: WardrobeQuestionnaireSaveButton(
            onSave: () {
              saves++;
              return write.future;
            },
            onSavingChanged: states.add,
          ),
        ),
      ),
    );

    final save = find.text('Uložiť do šatníka');
    await tester.tap(save);
    await tester.tap(save); // Before the disabled state has painted.
    expect(saves, 1);
    expect(states, [true]);

    await tester.pump();
    expect(find.text('Ukladám…'), findsOneWidget);
    expect(find.byType(CircularProgressIndicator), findsOneWidget);
    await tester.tap(find.text('Ukladám…'));
    await tester.pump(const Duration(seconds: 2));
    expect(saves, 1);
    expect(find.text('Ukladám…'), findsOneWidget);

    write.complete();
    await tester.pumpAndSettle();
    expect(states, [true, false]);
    expect(find.byType(CircularProgressIndicator), findsNothing);
    expect(save, findsOneWidget);
  });

  testWidgets('an unsuccessful save leaves the button retryable', (
    tester,
  ) async {
    final write = Completer<void>();
    final states = <bool>[];
    var saves = 0;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: WardrobeQuestionnaireSaveButton(
            onSave: () async {
              saves++;
              // The screen handles save failures and keeps the form open.
              try {
                await write.future;
              } on StateError {
                return;
              }
            },
            onSavingChanged: states.add,
          ),
        ),
      ),
    );

    final save = find.text('Uložiť do šatníka');
    await tester.tap(save);
    await tester.pump();
    write.completeError(StateError('Network write failed'));
    await tester.pumpAndSettle();
    expect(save, findsOneWidget);
    await tester.tap(save);
    await tester.pumpAndSettle();
    expect(saves, 2);
    expect(states, [true, false, true, false]);
  });
}
