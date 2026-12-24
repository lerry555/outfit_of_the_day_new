import 'dart:async';

import 'package:cloud_functions/cloud_functions.dart';
import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/foundation.dart';

import '../domain/style_preferences/style_preferences_runtime.dart';
import 'user_style_preferences_reader.dart';
import '../models/stylist_style_consultation.dart';
import '../models/partner_web_results.dart';

class StylistSimpleAgentResultV1 {
  const StylistSimpleAgentResultV1({
    required this.ok,
    required this.failClosed,
    required this.stylistComment,
    required this.resultingOutfitItemIds,
    required this.displayItemIds,
    required this.outfitChanged,
    required this.quickReplyMode,
    required this.quickReplyPrompt,
    required this.resultingOutfitItems,
    required this.displayItems,
    this.styleConsultation,
    this.partnerWebResults,
    this.retryableOutfitTimeout = false,
    this.outfitRetryExpiresAtMs,
  });

  final StylistStyleConsultation? styleConsultation;
  final PartnerWebResults? partnerWebResults;
  final bool ok;
  final bool failClosed;
  final bool retryableOutfitTimeout;
  final int? outfitRetryExpiresAtMs;
  final String stylistComment;
  final List<String> resultingOutfitItemIds;
  final List<String> displayItemIds;
  final bool outfitChanged;
  final String quickReplyMode;
  final String? quickReplyPrompt;
  final List<Map<String, dynamic>> resultingOutfitItems;
  final List<Map<String, dynamic>> displayItems;

  static List<String>? _ids(Object? raw) {
    if (raw is! List) return null;
    if (!raw.every(_isItemId)) return null;
    final ids = raw.cast<String>().toList(growable: false);
    if (ids.length != raw.length || ids.toSet().length != ids.length) return null;
    return ids;
  }

  static bool _isItemId(Object? value) =>
      value is String && value.isNotEmpty && value.length <= 180 &&
      value == value.trim() && !value.contains(RegExp(r'[/\x00-\x1f]')) &&
      !const {'.', '..', 'null', 'undefined'}.contains(value.toLowerCase());

  static Map<String, Map<String, dynamic>>? _itemsById(Object? raw) {
    if (raw is! List) return null;
    final out = <String, Map<String, dynamic>>{};
    for (final value in raw) {
      if (value is! Map) return null;
      final item = Map<String, dynamic>.from(value);
      final id = item['id'];
      if (id is! String || !_isItemId(id) || out.containsKey(id)) return null;
      out[id] = item;
    }
    return out;
  }

  factory StylistSimpleAgentResultV1.fromCallableData(Map data) {
    final failClosed = data['failClosed'] == true;
    final comment = (data['stylistComment'] ?? data['reply'] ?? '').toString().trim();
    if (data['simpleAgent'] != true || comment.isEmpty) throw const FormatException('simple_agent_contract_invalid');
    if (failClosed) {
      return StylistSimpleAgentResultV1(ok: false, failClosed: true, stylistComment: comment,
        resultingOutfitItemIds: const [], displayItemIds: const [], outfitChanged: false,
        quickReplyMode: 'none', quickReplyPrompt: null, resultingOutfitItems: const [], displayItems: const [],
        retryableOutfitTimeout: data['v2'] == true && data['ok'] == false &&
            data['retryableOutfitTimeout'] == true && data['offline'] != true &&
            data['outfitRetryExpiresAtMs'] is int,
        outfitRetryExpiresAtMs: data['outfitRetryExpiresAtMs'] is int
            ? data['outfitRetryExpiresAtMs'] as int : null);
    }
    final resultIds = _ids(data['resultingOutfitItemIds']);
    final displayIds = _ids(data['displayItemIds']);
    final resultById = _itemsById(data['resultingOutfitItems']);
    final displayById = _itemsById(data['displayItems']);
    if (resultIds == null || displayIds == null || resultById == null || displayById == null || data['outfitChanged'] is! bool) {
      throw const FormatException('simple_agent_contract_invalid');
    }
    // A wardrobe comparison/compromise can display authorized pieces
    // without replacing the current outfit. Mutating replies stay strict.
    final independentWardrobeDisplay =
        data['v2'] == true &&
        data['action'] == 'show_items' &&
        data['outfitChanged'] == false;
    if (resultById.keys.toSet().length != resultIds.length || !resultIds.every(resultById.containsKey) ||
        displayById.keys.toSet().length != displayIds.length || !displayIds.every(displayById.containsKey) ||
        (data['outfitChanged'] == true && resultIds.isEmpty) ||
        (!independentWardrobeDisplay && !displayIds.every(resultIds.contains))) {
      throw const FormatException('simple_agent_id_materialization_mismatch');
    }
    final quickReplyPromptRaw = (data['quickReplyPrompt'] ?? '').toString().trim();
    return StylistSimpleAgentResultV1(ok: true, failClosed: false, stylistComment: comment,
      styleConsultation: data['v2'] == true && data['outfitChanged'] == false &&
          (data['action'] == 'show_items' || (data['action'] == 'chat' && displayIds.isEmpty))
          ? StylistStyleConsultation.parse(data['styleConsultation'], displayIds) : null,
      partnerWebResults: data['ok'] == true && data['v2'] == true && data['action'] == 'shop' &&
          data['outfitChanged'] == false && displayIds.isEmpty
          ? PartnerWebResults.parse(data['partnerWebResults']) : null,
      resultingOutfitItemIds: List<String>.unmodifiable(resultIds), displayItemIds: List<String>.unmodifiable(displayIds),
      outfitChanged: data['outfitChanged'] as bool, quickReplyMode: data['quickReplyMode'] == 'yes_no' ? 'yes_no' : 'none',
      quickReplyPrompt: quickReplyPromptRaw.isEmpty ? null : quickReplyPromptRaw,
      resultingOutfitItems: List<Map<String, dynamic>>.unmodifiable(resultIds.map((id) => Map<String, dynamic>.from(resultById[id]!))),
      displayItems: List<Map<String, dynamic>>.unmodifiable(displayIds.map((id) => Map<String, dynamic>.from(displayById[id]!))));
  }

  Map<String, dynamic> toUiResponse() => <String, dynamic>{
    'ok': ok, 'simpleAgent': true, 'failClosed': failClosed, 'reply': stylistComment, 'stylistComment': stylistComment,
    'resultingOutfitItemIds': resultingOutfitItemIds, 'displayItemIds': displayItemIds, 'outfitChanged': outfitChanged,
    'quickReplyMode': quickReplyMode, if (quickReplyPrompt != null) 'quickReplyPrompt': quickReplyPrompt,
    'resultingOutfitItems': resultingOutfitItems, 'displayItems': displayItems,
    if (styleConsultation != null) 'styleConsultation': styleConsultation!.toMap(),
    if (partnerWebResults != null) 'partnerWebResults': partnerWebResults!.toMap(),
    if (failClosed && retryableOutfitTimeout) ...{
      'retryableOutfitTimeout': true,
      'outfitRetryExpiresAtMs': outfitRetryExpiresAtMs,
    },
    'action': failClosed ? 'simple_agent_fail_closed' : 'simple_agent_result',
  };
}

typedef StylistCallable = Future<Map> Function(Map<String, dynamic> payload);

class StylistSimpleAgentServiceV1 {
  StylistSimpleAgentServiceV1({FirebaseAuth? auth, UserStylePreferencesReader? stylePreferences,
    StylistCallable? callable})
      : _authOverride = auth,
        _callable = callable,
        _stylePreferences = stylePreferences ?? UserStylePreferencesReader(auth: auth),
        _provisionalV2SessionId = _newProvisionalSessionId();

  final FirebaseAuth? _authOverride;
  final StylistCallable? _callable;
  final UserStylePreferencesReader _stylePreferences;
  String _provisionalV2SessionId;
  String? _lastV2SessionId;
  String? _boundRealChatId;
  int _turnCounter = 0;
  Map<String, dynamic>? _cachedStylePreferencesPayload;
  DateTime? _stylePreferencesLoadedAt;
  Future<void>? _stylePreferencesLoad;
  String? _preferencesOwner;

  FirebaseAuth get _auth => _authOverride ?? FirebaseAuth.instance;

  static int _provisionalV2SessionSerial = 0;

  static String _newProvisionalSessionId() =>
      'v2_${DateTime.now().microsecondsSinceEpoch}_${_provisionalV2SessionSerial++}';

  /// Starts a clean backend conversation boundary for a visually new chat.
  void startNewConversation() {
    _provisionalV2SessionId = _newProvisionalSessionId();
    _lastV2SessionId = null;
    _boundRealChatId = null;
    _turnCounter = 0;
  }

  @visibleForTesting
  String get debugProvisionalV2SessionId => _provisionalV2SessionId;

  static const Set<String> _localGreetingTexts = <String>{
    'ahoj', 'čau', 'cau', 'čauko', 'cauko', 'nazdar', 'dobrý deň', 'dobry den', 'servus', 'hello', 'hi', 'hey',
  };
  static const Set<String> _localThanksTexts = <String>{
    'ďakujem', 'dakujem', 'díky', 'diky', 'vďaka', 'vdaka',
  };

  static String _normalizeLocalFastText(String value) => value
      .toLowerCase()
      .replaceAll(RegExp(r'[^a-z0-9áäčďéíĺľňóôŕšťúýž\s]'), ' ')
      .replaceAll(RegExp(r'\s+'), ' ')
      .trim();

  static bool _isFriendlyLocalGreeting(String normalized) {
    if (_localGreetingTexts.contains(normalized)) return true;
    return RegExp(
      r'^(ahoj|čau|cau|čauko|cauko|nazdar|servus|hello|hi|hey)\s+(divočák|divocak|kamo|kamarát|kamarat|stylista)$',
    ).hasMatch(normalized);
  }

  static bool _isGenericAdviceIntro(String normalized) => RegExp(
        r'^(ahoj|čau|cau|čauko|cauko|nazdar|servus|hello|hi|hey)'
        r'(?:\s+(divočák|divocak|kamo|kamarát|kamarat|stylista))?'
        r'\s+(potrebujem|chcem|mohol by si|môžeš mi|mozes mi)'
        r'\s+(poradiť|poradit|poradíš|poradis)$',
      ).hasMatch(normalized);

  static Map<String, dynamic>? localFastReplyForMessage(String message) {
    final normalized = _normalizeLocalFastText(message);
    String? reply;
    if (_isGenericAdviceIntro(normalized)) {
      reply = 'Ahoj! Jasné 🙂 S čím ti môžem pomôcť?';
    } else if (_isFriendlyLocalGreeting(normalized) ||
        (normalized.isEmpty && message.contains('👋'))) {
      reply = 'Ahoj! Ako ti môžem pomôcť?';
    } else if (_localThanksTexts.contains(normalized)) {
      reply = 'Rado sa stalo 🙂';
    }
    if (reply == null) return null;
    return <String, dynamic>{
      'ok': true,
      'simpleAgent': true,
      'v2': true,
      'failClosed': false,
      'modelPath': 'local_fast',
      'reply': reply,
      'stylistComment': reply,
      'resultingOutfitItemIds': const <String>[],
      'displayItemIds': const <String>[],
      'resultingOutfitItems': const <Map<String, dynamic>>[],
      'displayItems': const <Map<String, dynamic>>[],
      'outfitChanged': false,
      'quickReplyMode': 'none',
      'action': 'simple_agent_result',
    };
  }

  void _refreshStylePreferencesInBackground() {
    final uid = _callable != null && _authOverride == null ? null : _auth.currentUser?.uid;
    if (uid != _preferencesOwner) {
      _preferencesOwner = uid;
      _cachedStylePreferencesPayload = null;
      _stylePreferencesLoadedAt = null;
      _stylePreferencesLoad = null;
    }
    if (uid == null) return;
    final loadedAt = _stylePreferencesLoadedAt;
    if (_stylePreferencesLoad != null) return;
    if (loadedAt != null && DateTime.now().difference(loadedAt) < const Duration(minutes: 5)) return;
    final future = _loadStylePreferences(uid);
    _stylePreferencesLoad = future;
    unawaited(future.whenComplete(() {
      if (_stylePreferencesLoad == future) _stylePreferencesLoad = null;
    }));
  }

  Future<void> _loadStylePreferences(String uid) async {
    try {
      final prefs = await _stylePreferences.loadForUid(uid)
          .timeout(const Duration(seconds: 3));
      if (_preferencesOwner != uid) return;
      _cachedStylePreferencesPayload = StylePreferencesRuntime.stylistPayload(prefs);
    } catch (_) {
      // Optional personalization must never hold the chat response hostage to
      // Firestore/App Check/network retries.
    } finally {
      if (_preferencesOwner == uid) _stylePreferencesLoadedAt = DateTime.now();
    }
  }

  Future<Map> _callFirebase(Map<String, dynamic> payload) async {
    final callable = FirebaseFunctions.instanceFor(region: 'us-east1').httpsCallable(
      'stylistChatV2', options: HttpsCallableOptions(timeout: const Duration(seconds: 120)),
    );
    final response = await callable.call(payload);
    if (response.data is! Map) throw const FormatException('simple_agent_response_not_map');
    return response.data as Map;
  }

  Future<Map<String, dynamic>> recoverSemanticStream({required String chatId, required String jobId}) async {
    try {
      final raw = Map<String, dynamic>.from(await (_callable ?? _callFirebase)({
        'semanticStreamRecoveryV1': true, 'supportsIndependentDisplayItems': true,
        'message': 'Obnovujem odpoved', 'chatId': chatId, 'v2SessionId': chatId,
        'turnId': jobId, 'notifyJobId': jobId,
      }).timeout(const Duration(seconds: 15)));
      if (raw['sessionId'] != null && raw['sessionId'] != chatId) return {'offline': true};
      if (raw['offline'] == true) return {'offline': true};
      return StylistSimpleAgentResultV1.fromCallableData(raw).toUiResponse();
    } catch (_) { return {'offline': true}; }
  }

  Future<Map<String, dynamic>> sendTurn({
    required String message,
    required List<Map<String, String>> history,
    required List<String> currentOutfitItemIds,
    List<Map<String, String>> currentSelectionReasons = const [],
    List<String> referencedWardrobeItemIds = const [],
    String? explicitUiActionId,
    required Map<String, dynamic> weatherContext,
    required Map<String, dynamic> clientContext,
    Map<String, dynamic>? eventContext,
    Map<String, dynamic>? shoppingContext,
    bool shoppingEnabled = false,
    bool supportsSemanticStreamV1 = false,
    String? notifyJobId,
    String? chatId,
  }) async {
    // A first-turn greeting is conversation-only even if stale shopping context
    // was hydrated while the new chat UI was being created. Never spend a
    // callable/model round trip on a friendly hello.
    if (explicitUiActionId == null && history.length <= 1 && currentOutfitItemIds.isEmpty && referencedWardrobeItemIds.isEmpty) {
      final localFast = localFastReplyForMessage(message);
      if (localFast != null) {
        debugPrint('SIMPLE_AGENT_LOCAL_FAST history=${history.length}');
        return localFast;
      }
    }

    final stopwatch = Stopwatch()..start();
    debugPrint('SIMPLE_AGENT_REQUEST history=${history.length} current=${currentOutfitItemIds.length}');
    try {
      final realChatId = chatId?.trim() ?? '';
      if (realChatId.isEmpty && _boundRealChatId != null) {
        _provisionalV2SessionId = _newProvisionalSessionId();
        _boundRealChatId = null;
        _lastV2SessionId = null;
      }
      final targetSessionId = realChatId.isNotEmpty ? realChatId : _provisionalV2SessionId;
      final conversation = _provisionalV2SessionId;
      final previousSessionId = realChatId.isNotEmpty &&
              _lastV2SessionId == _provisionalV2SessionId &&
              _lastV2SessionId != targetSessionId
          ? _lastV2SessionId
          : null;
      final stableTurnId = notifyJobId != null && notifyJobId.trim().isNotEmpty
          ? notifyJobId.trim()
          : 'turn_${DateTime.now().microsecondsSinceEpoch}_${_turnCounter++}';
      final payload = <String, dynamic>{
        'message': message,
        if (explicitUiActionId != null) 'explicitUiActionId': explicitUiActionId,
        'supportsIndependentDisplayItems': true,
        if (supportsSemanticStreamV1) 'supportsSemanticStreamV1': true,
        if (supportsSemanticStreamV1) 'supportsPlainAdviceStreamV1': true,
        'history': history,
        'currentOutfitItemIds': currentOutfitItemIds,
        if (referencedWardrobeItemIds.isNotEmpty)
          'referencedWardrobeItemIds': referencedWardrobeItemIds.toSet().take(6).toList(),
        if (currentSelectionReasons.isNotEmpty) 'currentSelectionReasons': currentSelectionReasons,
        'weatherContext': weatherContext,
        'clientContext': clientContext,
        if (eventContext != null && eventContext.isNotEmpty) 'eventContext': eventContext,
        if (shoppingContext != null && shoppingContext.isNotEmpty) 'shoppingContext': shoppingContext,
        'shoppingEnabled': shoppingEnabled,
        if (shoppingEnabled) 'supportsPartnerWebResults': true,
        'v2SessionId': targetSessionId,
        'turnId': stableTurnId,
        if (previousSessionId != null) 'previousV2SessionId': previousSessionId,
        if (notifyJobId != null && notifyJobId.trim().isNotEmpty) 'notifyJobId': notifyJobId.trim(),
        if (realChatId.isNotEmpty) 'chatId': realChatId,
      };

      _refreshStylePreferencesInBackground();
      final stylePayload = _cachedStylePreferencesPayload;
      if (stylePayload != null) payload['userStylePreferences'] = Map<String, dynamic>.from(stylePayload);

      final response = await (_callable ?? _callFirebase)(_jsonSafeMap(payload))
          .timeout(const Duration(seconds: 120));
      final rawData = Map<String, dynamic>.from(response);
      if (rawData['sessionId'] != null && rawData['sessionId'] != targetSessionId) {
        throw const FormatException('simple_agent_wrong_thread');
      }
      if (_provisionalV2SessionId == conversation) {
        _lastV2SessionId = targetSessionId;
        if (realChatId.isNotEmpty) _boundRealChatId = realChatId;
      }
      if (_shoppingActions.contains((rawData['action'] ?? '').toString())) {
        debugPrint('SIMPLE_AGENT_SHOPPING_HANDOFF action=${rawData['action']} latencyMs=${stopwatch.elapsedMilliseconds}');
        return rawData;
      }
      debugPrint('SIMPLE_AGENT_RESULT received=true latencyMs=${stopwatch.elapsedMilliseconds}');
      final result = StylistSimpleAgentResultV1.fromCallableData(rawData);
      if (result.failClosed) {
        debugPrint('SIMPLE_AGENT_FAIL_CLOSED server=true');
      } else {
        debugPrint('SIMPLE_AGENT_VALIDATED result=${result.resultingOutfitItemIds.length} display=${result.displayItemIds.length}');
      }
      return {...result.toUiResponse(), if (rawData['streamPending'] == true) 'streamPending': true,
        if (rawData['offline'] == true) 'offline': true};
    } catch (error) {
      debugPrint('SIMPLE_AGENT_FAIL_CLOSED client=${error.runtimeType} latencyMs=${stopwatch.elapsedMilliseconds}');
      final offline = error is TimeoutException ||
          (error is FirebaseFunctionsException && const {'unavailable', 'deadline-exceeded', 'internal'}.contains(error.code));
      return <String, dynamic>{
        'ok': false, 'offline': offline, 'simpleAgent': true, 'failClosed': true,
        'reply': 'Túto požiadavku sa mi nepodarilo bezpečne dokončiť, takže aktuálny outfit nemením.',
        'stylistComment': 'Túto požiadavku sa mi nepodarilo bezpečne dokončiť, takže aktuálny outfit nemením.',
        'resultingOutfitItemIds': const <String>[], 'displayItemIds': const <String>[],
        'resultingOutfitItems': const <Map<String, dynamic>>[], 'displayItems': const <Map<String, dynamic>>[],
        'outfitChanged': false, 'quickReplyMode': 'none', 'action': 'simple_agent_fail_closed',
      };
    }
  }

  static const Set<String> _shoppingActions = <String>{
    'SHOPPING_CLARIFY_SOURCE', 'ASK_PERMISSION_TO_SHOP', 'START_SHOPPING_SEARCH', 'REFINE_SHOPPING_SEARCH',
    'SHOW_MORE_SHOPPING', 'SHOW_ALL_SHOPPING', 'FOCUS_SHOPPING_PRODUCT', 'OFFER_WISHLIST', 'WISHLIST_EDITOR',
    'RETURN_TO_WARDROBE_STYLIST', 'ASK_SHOPPING_MAX_PRICE', 'SHOPPING_CLARIFY_STYLE', 'UNSUPPORTED_STRUCTURED_CONSTRAINT',
  };

  static Map<String, dynamic> normalizeJobResult(Map<String, dynamic> data) {
    if (_shoppingActions.contains((data['action'] ?? '').toString())) return Map<String, dynamic>.from(data);
    try {
      final result = StylistSimpleAgentResultV1.fromCallableData(data).toUiResponse();
      final sessionId = data['sessionId'] ?? data['chatId'];
      if (sessionId is String && sessionId.trim().isNotEmpty) result['chatId'] = sessionId.trim();
      return result;
    } catch (_) {
      return const <String, dynamic>{
        'ok': false, 'simpleAgent': true, 'failClosed': true,
        'reply': 'Túto požiadavku sa mi nepodarilo bezpečne dokončiť, takže aktuálny outfit nemením.',
        'stylistComment': 'Túto požiadavku sa mi nepodarilo bezpečne dokončiť, takže aktuálny outfit nemením.',
        'resultingOutfitItemIds': <String>[], 'displayItemIds': <String>[],
        'resultingOutfitItems': <Map<String, dynamic>>[], 'displayItems': <Map<String, dynamic>>[],
        'outfitChanged': false, 'quickReplyMode': 'none', 'action': 'simple_agent_fail_closed',
      };
    }
  }

  static Map<String, dynamic> _jsonSafeMap(Map<String, dynamic> input) {
    dynamic convert(dynamic value) {
      if (value == null || value is num || value is bool || value is String) return value;
      if (value is Timestamp) return value.millisecondsSinceEpoch;
      if (value is DateTime) return value.toIso8601String();
      if (value is Map) return value.map((key, child) => MapEntry(key.toString(), convert(child)));
      if (value is Iterable) return value.map(convert).toList(growable: false);
      return value.toString();
    }
    return Map<String, dynamic>.from(convert(input) as Map);
  }
}
