import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart';

import '../lib/Services/user_location_service.dart';

Position fix(DateTime date, {bool mocked = false, double accuracy = 12}) =>
    Position(
      longitude: 18.9,
      latitude: 49,
      timestamp: date,
      accuracy: accuracy,
      altitude: 0,
      altitudeAccuracy: 0,
      heading: 0,
      headingAccuracy: 0,
      speed: 0,
      speedAccuracy: 0,
      isMocked: mocked,
    );

void main() {
  test(
    'stale startup fix is refreshed on demand and retains real timestamp',
    () async {
      final now = DateTime.utc(2026, 12, 22, 8);
      var position = fix(now.subtract(const Duration(minutes: 40)));
      var reads = 0;
      final service = UserLocationService.forTesting(
        lastKnown: () async {
          reads++;
          return position;
        },
        locationEnabled: () async => true,
        permission: () async => LocationPermission.whileInUse,
        geocode: (_, __) async => 'Martin, Slovensko',
        clock: () => now,
      );
      await service.ensureResolved(requestPermission: false);
      expect(service.verifiedCityAt, position.timestamp);
      position = fix(now.subtract(const Duration(minutes: 2)));
      expect(await service.canUseCityForStylist(), isTrue);
      expect(service.verifiedCityAt, position.timestamp);
      expect(service.verifiedAccuracyMeters, 12);
      expect(await service.canUseCityForStylist(), isTrue);
      expect(reads, 2);
    },
  );
  test(
    'a previously deferred permission can recover without a new prompt',
    () async {
      final now = DateTime.utc(2026, 12, 22, 8);
      var permission = LocationPermission.denied;
      var reads = 0;
      final service = UserLocationService.forTesting(
        lastKnown: () async {
          reads++;
          return fix(now);
        },
        locationEnabled: () async => true,
        permission: () async => permission,
        geocode: (_, __) async => 'Žilina, Slovensko',
        clock: () => now,
      );
      await service.ensureResolved(requestPermission: false);
      expect(await service.canUseCityForStylist(), isFalse);
      expect(reads, 0);
      permission = LocationPermission.whileInUse;
      expect(await service.canUseCityForStylist(), isTrue);
      expect(service.cityShortLabel, 'Žilina');
      expect(reads, 1);
    },
  );
  test(
    'missing reverse result, mock or low-quality position never becomes city evidence',
    () async {
      final now = DateTime.utc(2026, 12, 22, 8);
      for (final position in [
        fix(now),
        fix(now, mocked: true),
        fix(now, accuracy: 6000),
        null,
      ]) {
        var reads = 0;
        final service = UserLocationService.forTesting(
          lastKnown: () async {
            reads++;
            return position;
          },
          locationEnabled: () async => true,
          permission: () async => LocationPermission.whileInUse,
          geocode: (_, __) async =>
              position == null || position.accuracy == 12 ? null : 'Martin',
          clock: () => now,
        );
        expect(await service.canUseCityForStylist(), isFalse);
        expect(service.verifiedCityAt, isNull);
        expect(service.hasGpsFix, isFalse);
        expect(await service.canUseCityForStylist(), isFalse);
        expect(reads, 1);
      }
    },
  );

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
