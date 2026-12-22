import 'package:flutter_test/flutter_test.dart';
import 'package:geocoding/geocoding.dart';
import '../lib/Services/reverse_geocode_service.dart';

void main() {
  test(
    'native locality retains its country, does not use a street or district',
    () {
      final result = ReverseGeocodeService.resolvePlacemarks([
        const Placemark(street: 'Main Road', subAdministrativeArea: 'District'),
        const Placemark(locality: 'Martin', country: 'Slovensko'),
      ]);
      expect(result?.cityLabel, 'Martin, Slovensko');
      expect(
        ReverseGeocodeService.resolvePlacemarks([
          const Placemark(administrativeArea: 'Region', country: 'Slovensko'),
        ]),
        isNull,
      );
    },
  );
  test('same-name localities remain distinct, country is not invented', () {
    expect(
      ReverseGeocodeService.resolvePlacemarks([
        const Placemark(locality: 'Martin', country: 'United States'),
      ])?.cityLabel,
      'Martin, United States',
    );
    expect(
      ReverseGeocodeService.resolvePlacemarks([
        const Placemark(locality: 'Martin'),
      ])?.cityLabel,
      'Martin',
    );
    expect(ReverseGeocodeService.resolvePlacemarks([]), isNull);
  });
}
