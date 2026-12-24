import 'package:cloud_functions/cloud_functions.dart';
import 'package:firebase_auth/firebase_auth.dart';

/// Separate from real payments: release builds never expose this by default.
const ootdCreditDemoEnabled = bool.fromEnvironment('OOTD_CREDIT_DEMO_ENABLED');

abstract interface class OotdCreditDemoGateway {
  Future<CreditDemoSnapshot> call(Map<String, dynamic> request);
}

class OotdCreditDemoService implements OotdCreditDemoGateway {
  @override
  Future<CreditDemoSnapshot> call(Map<String, dynamic> request) async {
    final uid = FirebaseAuth.instance.currentUser?.uid;
    if (uid == null) throw StateError('UNAUTHENTICATED');
    final result = await FirebaseFunctions.instanceFor(
      region: 'us-east1',
    ).httpsCallable('ootdCreditDemoV1').call(request);
    if (FirebaseAuth.instance.currentUser?.uid != uid) {
      throw StateError('UNAUTHENTICATED');
    }
    return CreditDemoSnapshot.fromMap(
      Map<String, dynamic>.from(result.data as Map),
    );
  }
}

class CreditDemoSnapshot {
  CreditDemoSnapshot.fromMap(this.data) {
    if (data['demo'] != true ||
        data['currency'] != 'EUR' ||
        data['revision'] is! int ||
        data['ownCode'] is! String) {
      throw StateError('INVALID_STATE');
    }
  }
  final Map<String, dynamic> data;
  int number(String key) => (data[key] as num?)?.toInt() ?? 0;
  bool flag(String key) => data[key] == true;
  String? text(String key) => data[key] is String ? data[key] as String : null;
  List<String> get supportCodes =>
      (data['sampleSupportCodes'] as List? ?? []).whereType<String>().toList();
  List<Map<String, dynamic>> rows(String key) => (data[key] as List? ?? [])
      .whereType<Map>()
      .map(Map<String, dynamic>.from)
      .toList();
}

String creditEuro(int minor) {
  final whole = minor.abs() ~/ 100;
  final cents = (minor.abs() % 100).toString().padLeft(2, '0');
  return '${minor < 0 ? '-' : ''}$whole,$cents €';
}

String creditDemoError(Object error) {
  final code = error is FirebaseFunctionsException
      ? error.message
      : error.toString();
  if (code?.contains('SELF_REFERRAL') == true)
    return 'Vlastný kód sa nedá použiť.';
  if (code?.contains('INVALID_CODE') == true)
    return 'Tento testovací kód neexistuje.';
  if (code?.contains('INSUFFICIENT') == true)
    return 'Nemáš dosť dostupných testovacích kreditov.';
  if (code?.contains('INVALID_VOUCHER') == true)
    return 'Táto hodnota poukážky nie je dostupná.';
  if (code?.contains('PILOT_DISABLED') == true)
    return 'Testovanie kreditov nie je pre tento účet dostupné.';
  if (code?.contains('STALE') == true)
    return 'Údaje sa zmenili. Načítali sme aktuálny stav.';
  if (code?.contains('DEMO_LIMIT') == true)
    return 'Dosiahol si hranicu simulácie. Test môžeš resetovať.';
  return 'Nepodarilo sa aktualizovať kredity. Skús to znova.';
}
