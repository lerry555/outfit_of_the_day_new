import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import '../Services/user_location_service.dart';

Future<void> main() async {
  if (!kDebugMode) throw UnsupportedError('Debug device location QA only');
  WidgetsFlutterBinding.ensureInitialized();
  final service = UserLocationService.instance;
  await service.ensureResolved(requestPermission: false, refreshCached: true);
  final valid = await service.canUseCityForStylist();
  // Never emit precise coordinates, user identifiers, tokens or a model call.
  debugPrint('[LOCATION_NATIVE_QA] cityVerified=$valid hasFix=${service.hasGpsFix} hasObservedAt=${service.verifiedCityAt != null}');
  runApp(MaterialApp(home: Scaffold(body: Center(child: Text(
    valid ? 'Poloha overena' : 'Poloha neoverena',
  )))));
}
