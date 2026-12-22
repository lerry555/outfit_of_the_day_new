// Run only as a test, via the isolated Android shell or a local widget test.
// The real FirebaseFunctions#call has already been checked by runComposerAb.
import 'dart:convert';
import 'dart:io';
import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'stylist_compact_ab.dart' as scenario;

void main() => scenario.runComposerAb(loopback: _post);

// AutomatedTestWidgetsFlutterBinding otherwise returns a synthetic HTTP 400.
// Never change global overrides or allow redirects, proxies or another host.
class _Local extends HttpOverrides {}

Future<Map<String, dynamic>> _post(Map payload) async {
  if (!kDebugMode) throw UnsupportedError('Debug test only');
  final context = payload['clientContext'] as Map;
  expect(
    context.keys,
    unorderedEquals([
      'todayDateKey',
      'tomorrowDateKey',
      'timezoneOffsetMinutes',
      'now',
    ]),
  );
  final data = {
    ...payload,
    'clientContext': {
      'todayDateKey': '2026-09-10',
      'tomorrowDateKey': '2026-09-11',
      'timezoneOffsetMinutes': 120,
    },
  };
  // Reject anything other than the synthetic first turn before opening a socket.
  final expected = {
    'message': 'Co si mam dnes vecer obliect do divadla v Bratislave?',
    'chatId': 'chat-1',
    'v2SessionId': 'chat-1',
    'turnId': 'qa-job',
    'notifyJobId': 'qa-job',
    'history': [],
    'currentOutfitItemIds': [],
    'weatherContext': {},
    'supportsIndependentDisplayItems': true,
    'shoppingEnabled': false,
    'shoppingContext': {'presentedVariantIds': [], 'presentedCandidates': []},
    'clientContext': data['clientContext'],
  };
  if (!equals(expected).matches(data, {})) {
    throw StateError('Non-synthetic request');
  }
  final client = _Local().createHttpClient(null);
  client.findProxy = (_) => 'DIRECT';
  client.connectionTimeout = const Duration(seconds: 3);
  try {
    final request = await client.post(
      '127.0.0.1',
      48761,
      '/demo-stylist-local/us-east1/stylistChatV2',
    );
    final bytes = utf8.encode(jsonEncode({'data': data}));
    request.followRedirects = false;
    request.headers.set(HttpHeaders.contentTypeHeader, 'application/json');
    request.contentLength = bytes.length;
    request.add(bytes);
    final reply = await request.close().timeout(const Duration(seconds: 15));
    expect(reply.statusCode, 200);
    final raw = await reply
        .transform(utf8.decoder)
        .join()
        .timeout(const Duration(seconds: 3));
    expect(
      raw,
      isNot(
        matches(
          RegExp(r'https?:|gs:|storagePath|imageUrl', caseSensitive: false),
        ),
      ),
    );
    return jsonDecode(raw)['result'] as Map<String, dynamic>;
  } finally {
    client.close(force: true);
  }
}
