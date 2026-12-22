import 'package:flutter/foundation.dart';
import 'package:geocoding/geocoding.dart';

// Use the device's supported geocoding service, not an undocumented endpoint.
// Coordinates are not sent to an additional HTTP provider by this app.
abstract final class ReverseGeocodeService {
  ReverseGeocodeService._();

  @visibleForTesting
  static ReverseGeocodeResolution? resolvePlacemarks(List<Placemark> places) {
    for (final place in places) {
      final city = place.locality?.trim();
      if (city == null || city.isEmpty) continue;
      final country = place.country?.trim();
      final label = country == null || country.isEmpty || city == country
          ? city
          : '$city, $country';
      return ReverseGeocodeResolution(
        cityLabel: label,
        debugLine: 'platform_geocoding_city_available',
      );
    }
    // A region, postal code or street is not a verified city.
    return null;
  }

  static Future<ReverseGeocodeResolution?> resolveCityLabelWithDetails(
    double latitude,
    double longitude,
  ) async {
    if (!latitude.isFinite ||
        !longitude.isFinite ||
        latitude.abs() > 90 ||
        longitude.abs() > 180)
      return null;
    try {
      final places = await placemarkFromCoordinates(
        latitude,
        longitude,
      ).timeout(const Duration(seconds: 4));
      return resolvePlacemarks(places);
    } catch (_) {
      debugPrint('[REVERSE_GEO] platform_unavailable');
      return null;
    }
  }

  static Future<String?> cityNameFromLatLon(
    double latitude,
    double longitude,
  ) async {
    final r = await resolveCityLabelWithDetails(latitude, longitude);
    return r?.cityLabel;
  }
}

class ReverseGeocodeResolution {
  const ReverseGeocodeResolution({
    required this.cityLabel,
    required this.debugLine,
  });
  final String? cityLabel;
  final String debugLine;
}
