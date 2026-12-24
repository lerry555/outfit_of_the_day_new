import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:outfitofTheDay/Services/ootd_credit_demo_service.dart';
import 'package:outfitofTheDay/screens/shopping/ootd_credit_demo_screen.dart';

class FakeCredits implements OotdCreditDemoGateway {
  final calls = <Map<String, dynamic>>[];
  int rev = 0, available = 0, pending = 0, count = 2, cycle = 0;
  String? next, last;
  final rows = <Map<String, dynamic>>[];
  @override
  Future<CreditDemoSnapshot> call(Map<String, dynamic> request) async {
    calls.add(request);
    if (request['operation'] != 'GET') {
      expect(request['revision'], rev);
      rev++;
    }
    switch (request['operation']) {
      case 'SET_COUNT':
        count = request['count'] as int;
        break;
      case 'SET_SUPPORT':
        next = request['code'] as String?;
        break;
      case 'RENEW':
        pending += count * 100;
        cycle++;
        last = next;
        break;
      case 'SETTLE':
        available += pending;
        pending = 0;
        break;
      case 'REDEEM':
        available -= request['amountMinor'] as int;
        rows.insert(0, {
          'type': 'redeem',
          'voucherRef': 'SIM-TEST',
          'amountMinor': -(request['amountMinor'] as int),
          'cycle': cycle,
        });
        break;
    }
    return CreditDemoSnapshot.fromMap({
      'demo': true,
      'currency': 'EUR',
      'revision': rev,
      'ownCode': 'DEMO-OWNER',
      'nextSupportCode': next,
      'supportLastCycle': last,
      'simulatedSubscriberCount': count,
      'cycle': cycle,
      'availableMinor': available,
      'pendingMinor': pending,
      'rewardMinor': 100,
      'canRefund': cycle > 0,
      'canRenew': true,
      'canSettle': pending > 0,
      'history': rows,
      'sampleSupportCodes': ['DEMO-BERTA', 'DEMO-CYRIL'],
      'stores': [
        {
          'id': 'flex',
          'name': 'Demo butik',
          'minimumMinor': 500,
          'stepMinor': 100,
          'fixedMinor': null,
        },
        {
          'id': 'fixed',
          'name': 'Demo šport',
          'minimumMinor': 2000,
          'stepMinor': 2000,
          'fixedMinor': 2000,
        },
      ],
    });
  }
}

void main() {
  test('format credit euro as exact cents, reject non-demo DTO', () {
    expect(creditEuro(1001), '10,01 €');
    expect(creditEuro(-105), '-1,05 €');
    expect(() => CreditDemoSnapshot.fromMap({'demo': false}), throwsStateError);
  });
  testWidgets(
    'support code, 10 simulated renewals, settlement and flexible voucher',
    (tester) async {
      tester.view.physicalSize = const Size(412, 900);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final gateway = FakeCredits();
      await tester.pumpWidget(
        MaterialApp(home: OotdCreditDemoScreen(gateway: gateway)),
      );
      await tester.pumpAndSettle();
      expect(find.text('0,00 €'), findsNWidgets(2));
      Future<void> tapVisible(Key key) async {
        await tester.scrollUntilVisible(
          find.byKey(key),
          200,
          scrollable: find.byType(Scrollable).first,
        );
        await tester.ensureVisible(find.byKey(key));
        await tester.pumpAndSettle();
        await tester.tap(find.byKey(key));
        await tester.pumpAndSettle();
      }

      await tapVisible(const Key('credit-change-code'));
      await tester.tap(find.text('DEMO-BERTA'));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('credit-save-code')));
      await tester.pumpAndSettle();
      expect(gateway.next, 'DEMO-BERTA');
      await tapVisible(const ValueKey('credit-count-10'));
      await tapVisible(const Key('credit-renew'));
      expect(gateway.pending, 1000);
      expect(gateway.available, 0);
      await tapVisible(const Key('credit-settle'));
      expect(gateway.available, 1000);
      // Scroll back toward the stores, not a second payment.
      await tester.scrollUntilVisible(
        find.byKey(const ValueKey('credit-store-fixed')),
        -200,
        scrollable: find.byType(Scrollable).first,
      );
      expect(
        tester
            .widget<OutlinedButton>(
              find.byKey(const ValueKey('credit-store-fixed')),
            )
            .onPressed,
        isNull,
      );
      await tester.scrollUntilVisible(
        find.byKey(const ValueKey('credit-store-flex')),
        -200,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.ensureVisible(
        find.byKey(const ValueKey('credit-store-flex')),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('credit-store-flex')));
      await tester.pumpAndSettle();
      await tester.enterText(
        find.byKey(const Key('credit-voucher-amount')),
        '10',
      );
      await tester.tap(find.byKey(const Key('credit-confirm-redeem')));
      await tester.pumpAndSettle();
      expect(gateway.available, 0);
      expect(gateway.calls.last['storeId'], 'flex');
      expect(gateway.calls.last['amountMinor'], 1000);
      expect(tester.takeException(), isNull);
    },
  );
}
