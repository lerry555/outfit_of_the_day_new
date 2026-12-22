import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:geolocator/geolocator.dart';

import 'hourly_weather_service.dart';
import 'reverse_geocode_service.dart';

typedef UserLocationListener = void Function(String cityLabel);

/// Zdieľaná poloha usera v celej appke (Home, Stylist chat…).
/// Počasie a outfit idú podľa GPS. Martin len ak GPS zlyhá / je zamietnuté.
class UserLocationService {
  UserLocationService._({
    Future<Position?> Function()? lastKnown,
    Future<bool> Function()? locationEnabled,
    Future<LocationPermission> Function()? permission,
    Future<String?> Function(double, double)? geocode,
    DateTime Function()? clock,
  }) : _lastKnown = lastKnown ?? Geolocator.getLastKnownPosition,
       _locationEnabled =
           locationEnabled ?? Geolocator.isLocationServiceEnabled,
       _checkPermission = permission ?? Geolocator.checkPermission,
       _geocode = geocode ?? ReverseGeocodeService.cityNameFromLatLon,
       _clock = clock ?? DateTime.now;

  @visibleForTesting
  factory UserLocationService.forTesting({
    required Future<Position?> Function() lastKnown,
    required Future<bool> Function() locationEnabled,
    required Future<LocationPermission> Function() permission,
    required Future<String?> Function(double, double) geocode,
    required DateTime Function() clock,
  }) => UserLocationService._(
    lastKnown: lastKnown,
    locationEnabled: locationEnabled,
    permission: permission,
    geocode: geocode,
    clock: clock,
  );

  final Future<Position?> Function() _lastKnown;
  final Future<bool> Function() _locationEnabled;
  final Future<LocationPermission> Function() _checkPermission;
  final Future<String?> Function(double, double) _geocode;
  final DateTime Function() _clock;

  static final UserLocationService instance = UserLocationService._();

  String _cityLabel = HourlyWeatherService.defaultWeatherCityShortLabel;
  double? _latitude;
  double? _longitude;
  DateTime? _verifiedCityAt;
  double? _verifiedAccuracyMeters;
  DateTime? _lastStylistCacheRefresh;
  bool _resolveAttempted = false;
  bool _permissionDenied = false;
  Future<void>? _resolveInFlight;
  final List<UserLocationListener> _listeners = <UserLocationListener>[];

  /// Mesto pre UI a weather API (napr. „London“, „Žilina“ alebo „London, United Kingdom“).
  String get cityLabel => _cityLabel.isNotEmpty
      ? _cityLabel
      : HourlyWeatherService.defaultWeatherCityShortLabel;

  String get cityShortLabel {
    final label = cityLabel;
    final comma = label.indexOf(',');
    if (comma <= 0) return label.trim();
    return label.substring(0, comma).trim();
  }

  double? get latitude => _latitude;
  double? get longitude => _longitude;
  bool get hasGpsFix => _latitude != null && _longitude != null;
  bool get isReadyForWeather => _resolveAttempted;
  bool get permissionDenied => _permissionDenied;
  DateTime? get verifiedCityAt => _verifiedCityAt;
  double? get verifiedAccuracyMeters => _verifiedAccuracyMeters;

  bool _hasFreshVerifiedCity() =>
      hasGpsFix &&
      !_permissionDenied &&
      isRecentCityFix(_verifiedCityAt, _clock());

  /// Never mistake the default city for GPS. Refresh the OS cached fix only
  /// when permission is already granted. No permission prompts or active
  /// GNSS session from a Stylist send, and no long wait on reverse geocoding.
  Future<bool> canUseCityForStylist() async {
    try {
      final checks = await Future.wait([
        _locationEnabled(),
        _checkPermission().then(
          (p) =>
              p == LocationPermission.always ||
              p == LocationPermission.whileInUse,
        ),
      ]).timeout(const Duration(milliseconds: 250));
      if (!checks.every((allowed) => allowed)) return false;
      _permissionDenied = false;
      if (_hasFreshVerifiedCity()) return true;
      final now = _clock();
      final last = _lastStylistCacheRefresh;
      if (last == null || now.difference(last) >= const Duration(seconds: 15)) {
        _lastStylistCacheRefresh = now;
        try {
          await ensureResolved(
            requestPermission: false,
            refreshCached: true,
          ).timeout(const Duration(milliseconds: 900));
        } catch (_) {
          // A slow cached-fix resolution can finish in the background. The
          // current turn must ask instead of sending unverified coordinates.
        }
      }
      return _hasFreshVerifiedCity();
    } catch (_) {
      return false;
    }
  }

  @visibleForTesting
  static bool isRecentCityFix(DateTime? timestamp, DateTime now) {
    if (timestamp == null) return false;
    final age = now.difference(timestamp);
    return !age.isNegative && age <= const Duration(minutes: 30);
  }

  void addListener(UserLocationListener listener) {
    if (!_listeners.contains(listener)) {
      _listeners.add(listener);
    }
  }

  void removeListener(UserLocationListener listener) {
    _listeners.remove(listener);
  }

  /// Resolves the shared location at most once for the current app session.
  ///
  /// Startup callers must not open an Android permission activity over the
  /// first interactive frame. They pass [requestPermission] as false and use
  /// the established fallback city until a user-initiated flow requests a
  /// location permission explicitly.
  Future<void> ensureResolved({
    bool requestPermission = true,
    bool refreshCached = false,
  }) {
    final inFlight = _resolveInFlight;
    if (inFlight != null) return inFlight;
    if (_resolveAttempted &&
        !refreshCached &&
        !(requestPermission && _permissionDenied))
      return Future<void>.value();
    final future = _resolveImpl(requestPermission: requestPermission);
    _resolveInFlight = future;
    future.whenComplete(() => _resolveInFlight = null);
    return future;
  }

  Future<void> _resolveImpl({required bool requestPermission}) async {
    final previousCity = _cityLabel;
    try {
      var permission = await _checkPermission();
      if (permission == LocationPermission.denied) {
        if (!requestPermission) {
          _permissionDenied = true;
          _resolveAttempted = true;
          debugPrint('[USER_LOCATION] permission_deferred');
          return;
        }
        permission = await Geolocator.requestPermission();
      }
      if (permission == LocationPermission.denied ||
          permission == LocationPermission.deniedForever) {
        _permissionDenied = true;
        if (_cityLabel.isEmpty) {
          _cityLabel = HourlyWeatherService.defaultWeatherCityShortLabel;
        }
        debugPrint('[USER_LOCATION] permission_denied');
        _resolveAttempted = true;
        _notifyIfCityChanged(previousCity);
        return;
      }
      _permissionDenied = false;
      // Prefer the cached fix. Besides being faster for Home/Stylist startup,
      // this avoids repeatedly registering a GNSS/NMEA listener merely to
      // refresh weather. Some Android emulator images can block the platform
      // main thread while that listener is synchronously unregistered.
      final position = await _lastKnown();
      if (position == null) {
        // Startup weather resolution is best-effort. Do not start an active
        // GNSS session from this shared Home/Stylist service: on affected
        // Android builds the platform blocks while unregistering its NMEA
        // callback and makes the whole Flutter activity ANR. Flows that
        // explicitly require live location still own that request themselves.
        debugPrint('[USER_LOCATION] cached_fix_unavailable');
        return;
      }
      if (!position.latitude.isFinite ||
          !position.longitude.isFinite ||
          position.latitude.abs() > 90 ||
          position.longitude.abs() > 180 ||
          position.isMocked ||
          position.accuracy <= 0 ||
          position.accuracy > 5000) {
        debugPrint('[USER_LOCATION] unusable_cached_fix');
        return;
      }
      // Don't re-geocode the same stale fix or mix new coordinates with the
      // verified timestamp of a different fix.
      if (_verifiedCityAt == position.timestamp &&
          _latitude == position.latitude &&
          _longitude == position.longitude)
        return;
      final city = await _geocode(position.latitude, position.longitude);
      if (city != null && city.trim().isNotEmpty) {
        _latitude = position.latitude;
        _longitude = position.longitude;
        _cityLabel = city.trim();
        _verifiedCityAt = position.timestamp;
        _verifiedAccuracyMeters = position.accuracy;
      } else {
        debugPrint('[USER_LOCATION] city_unavailable');
        return;
      }
      debugPrint('[USER_LOCATION] resolved');
    } catch (_) {
      if (_cityLabel.isEmpty) {
        _cityLabel = HourlyWeatherService.defaultWeatherCityShortLabel;
      }
      debugPrint('[USER_LOCATION] resolve_failed');
    } finally {
      _resolveAttempted = true;
      _notifyIfCityChanged(previousCity);
    }
  }

  void _notifyIfCityChanged(String previousCity) {
    if (previousCity == _cityLabel) return;
    final listeners = List<UserLocationListener>.from(_listeners);
    for (final listener in listeners) {
      listener(_cityLabel);
    }
  }
}
