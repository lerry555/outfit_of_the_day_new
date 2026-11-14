import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:outfitofTheDay/widgets/home/home_quick_action_orb.dart';

void main() {
  testWidgets('idle orb has no permanently running animation', (tester) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Stack(
            children: [
              HomeQuickActionOrb(
                actions: [(emoji: '✓', label: 'Test action', onTap: () {})],
              ),
            ],
          ),
        ),
      ),
    );

    expect(tester.hasRunningAnimations, isFalse);

    await tester.tap(find.byIcon(Icons.bolt_rounded));
    await tester.pump();
    expect(tester.hasRunningAnimations, isTrue);

    await tester.pumpAndSettle();
    expect(tester.hasRunningAnimations, isFalse);
  });
}
