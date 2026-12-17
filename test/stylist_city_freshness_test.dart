import 'package:flutter_test/flutter_test.dart';

import '../lib/Services/user_location_service.dart';

void main() {
  test('Stylist excludes future, stale and absent city observations', () async {
    final now = DateTime.utc(2026, 7, 13, 14);
    bool recent(DateTime? at) => UserLocationService.isRecentCityFix(at, now);
    expect(recent(now), isTrue);
    expect(recent(now.subtract(const Duration(minutes: 30))), isTrue);
    expect(recent(now.subtract(const Duration(minutes: 31))), isFalse);
    expect(recent(now.add(const Duration(minutes: 1))), isFalse);
    expect(recent(null), isFalse);
    expect(await UserLocationService.instance.canUseCityForStylist(), isFalse);
  });
}
