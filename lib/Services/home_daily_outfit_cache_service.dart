import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:flutter/foundation.dart';

/// Persisted daily outfit for Home (`users/{uid}/daily_outfits/{dateKey}`).
class HomeDailyOutfitCacheDocument {
  final String dateKey;
  final List<String> itemIds;
  final List<Map<String, dynamic>> items;
  final String reasonText;
  final String weatherSignature;
  final String wardrobeSignature;
  final String stylePreferenceFingerprint;
  final String source;
  final bool userModified;
  final String? likedOutfitKey;
  final DateTime? updatedAt;
  final int? clientUpdatedAtMs;
  final List<String>? lastNewOutfitItemIds;
  final int? lastNewOutfitSavedAtMs;
  final int cacheSchemaVersion;
  final List<String>? reasonItemIds;
  final Map<String, dynamic>? flexibleOutfitV2;

  const HomeDailyOutfitCacheDocument({
    required this.dateKey,
    required this.itemIds,
    required this.items,
    required this.reasonText,
    required this.weatherSignature,
    required this.wardrobeSignature,
    this.stylePreferenceFingerprint = '',
    required this.source,
    required this.userModified,
    this.likedOutfitKey,
    this.updatedAt,
    this.clientUpdatedAtMs,
    this.lastNewOutfitItemIds,
    this.lastNewOutfitSavedAtMs,
    this.cacheSchemaVersion = 1,
    this.reasonItemIds,
    this.flexibleOutfitV2,
  });
}

class HomeDailyOutfitCacheService {
  HomeDailyOutfitCacheService({FirebaseFirestore? firestore})
    : _firestore = firestore ?? FirebaseFirestore.instance;

  final FirebaseFirestore _firestore;

  static String dateKeyFromDate(DateTime date) {
    final d = DateTime(date.year, date.month, date.day);
    return d.toIso8601String().substring(0, 10);
  }

  DocumentReference<Map<String, dynamic>> _docRef(String uid, String dateKey) {
    return _firestore
        .collection('users')
        .doc(uid)
        .collection('daily_outfits')
        .doc(dateKey);
  }

  Future<HomeDailyOutfitCacheDocument?> load(
    String uid,
    String dateKey, {
    bool preferServer = false,
  }) async {
    try {
      final snap = await _docRef(uid, dateKey).get(
        preferServer
            ? const GetOptions(source: Source.server)
            : const GetOptions(),
      );
      if (!snap.exists) return null;
      final data = snap.data();
      if (data == null) return null;
      return parseDocument(dateKey, data);
    } catch (e) {
      debugPrint('[HOME_DAY_CACHE] load_error date=$dateKey error=$e');
      return null;
    }
  }

  Future<void> save({
    required String uid,
    required HomeDailyOutfitCacheDocument document,
    bool merge = true,
    bool waitForPendingWrites = false,
  }) async {
    try {
      await _docRef(uid, document.dateKey).set(
        _toFirestore(document),
        merge ? SetOptions(merge: true) : SetOptions(merge: false),
      );
      if (waitForPendingWrites) {
        await _firestore.waitForPendingWrites();
      }
    } catch (e) {
      debugPrint(
        '[HOME_DAY_CACHE] save_error date=${document.dateKey} error=$e',
      );
    }
  }

  /// A locally prepared automatic outfit must not replace a manual outfit
  /// saved from another device while this device was offline.
  Future<bool> savePreparedDay({
    required String uid,
    required HomeDailyOutfitCacheDocument document,
  }) async {
    final ref = _docRef(uid, document.dateKey);
    try {
      return await _firestore.runTransaction((transaction) async {
        final snapshot = await transaction.get(ref);
        final data = snapshot.data();
        final source = data?['source']?.toString() ?? '';
        if (data?['userModified'] == true ||
            source.startsWith('manual_') ||
            source == 'pinned')
          return false;
        final remoteMs = _readInt(data?['clientUpdatedAtMs']) ?? 0;
        if (remoteMs > (document.clientUpdatedAtMs ?? 0)) return false;
        transaction.set(ref, _toFirestore(document));
        return true;
      });
    } catch (error) {
      debugPrint('[HOME_DAY_CACHE] ready plan sync failed: $error');
      return false;
    }
  }

  static HomeDailyOutfitCacheDocument? parseDocument(
    String dateKey,
    Map<String, dynamic> data,
  ) {
    try {
      return _fromFirestore(dateKey, data);
    } catch (_) {
      return null;
    }
  }

  static HomeDailyOutfitCacheDocument? _fromFirestore(
    String dateKey,
    Map<String, dynamic> data,
  ) {
    final rawItems = data['items'];
    final items = <Map<String, dynamic>>[];
    if (rawItems is List) {
      for (final entry in rawItems) {
        if (entry is Map) {
          items.add(Map<String, dynamic>.from(entry));
        }
      }
    }

    final rawIds = data['itemIds'];
    final itemIds = <String>[];
    if (rawIds is List) {
      for (final id in rawIds) {
        final s = id?.toString().trim() ?? '';
        if (s.isNotEmpty) itemIds.add(s);
      }
    }
    if (itemIds.isEmpty) {
      for (final m in items) {
        final id = (m['wardrobeItemId'] ?? m['id'] ?? '').toString().trim();
        if (id.isNotEmpty) itemIds.add(id);
      }
    }

    if (items.isEmpty && itemIds.isEmpty) return null;

    final updatedAt = data['updatedAt'];
    DateTime? updated;
    if (updatedAt is Timestamp) {
      updated = updatedAt.toDate();
    } else if (updatedAt is DateTime) {
      updated = updatedAt;
    }

    final rawLastNewOutfitIds = data['lastNewOutfitItemIds'];
    final lastNewOutfitItemIds = <String>[];
    if (rawLastNewOutfitIds is List) {
      for (final id in rawLastNewOutfitIds) {
        final s = id?.toString().trim() ?? '';
        if (s.isNotEmpty) lastNewOutfitItemIds.add(s);
      }
    }

    final clientUpdatedAtMs = _readInt(data['clientUpdatedAtMs']);
    final lastNewOutfitSavedAtMs = _readInt(data['lastNewOutfitSavedAtMs']);
    final cacheSchemaVersion = _readInt(data['cacheSchemaVersion']) ?? 1;
    final reasonItemIds = _readStringList(data['reasonItemIds']);

    return HomeDailyOutfitCacheDocument(
      dateKey: dateKey,
      itemIds: itemIds,
      items: items,
      reasonText: (data['reasonText'] ?? data['reason'] ?? '').toString(),
      weatherSignature: (data['weatherSignature'] ?? '').toString(),
      wardrobeSignature: (data['wardrobeSignature'] ?? '').toString(),
      stylePreferenceFingerprint: (data['stylePreferenceFingerprint'] ?? '')
          .toString(),
      source: (data['source'] ?? 'ai_generated').toString(),
      userModified: data['userModified'] == true,
      likedOutfitKey:
          (data['likedOutfitKey'] as String?)?.trim().isNotEmpty == true
          ? (data['likedOutfitKey'] as String).trim()
          : null,
      updatedAt: updated,
      clientUpdatedAtMs: clientUpdatedAtMs,
      lastNewOutfitItemIds: lastNewOutfitItemIds.isEmpty
          ? null
          : lastNewOutfitItemIds,
      lastNewOutfitSavedAtMs: lastNewOutfitSavedAtMs,
      cacheSchemaVersion: cacheSchemaVersion,
      reasonItemIds: reasonItemIds.isEmpty ? null : reasonItemIds,
      flexibleOutfitV2: data['flexibleOutfitV2'] is Map
          ? Map<String, dynamic>.from(data['flexibleOutfitV2'] as Map)
          : null,
    );
  }

  static List<String> _readStringList(dynamic raw) {
    final out = <String>[];
    if (raw is List) {
      for (final value in raw) {
        final s = value?.toString().trim() ?? '';
        if (s.isNotEmpty) out.add(s);
      }
    }
    return out;
  }

  static int? _readInt(dynamic value) {
    if (value is int) return value;
    if (value is num) return value.toInt();
    final parsed = int.tryParse(value?.toString() ?? '');
    return parsed;
  }

  Map<String, dynamic> _toFirestore(HomeDailyOutfitCacheDocument doc) {
    final clientMs =
        doc.clientUpdatedAtMs ??
        doc.updatedAt?.millisecondsSinceEpoch ??
        DateTime.now().millisecondsSinceEpoch;
    return <String, dynamic>{
      'dateKey': doc.dateKey,
      'itemIds': doc.itemIds,
      'items': doc.items,
      'reasonText': doc.reasonText,
      if (doc.reasonItemIds != null && doc.reasonItemIds!.isNotEmpty)
        'reasonItemIds': doc.reasonItemIds,
      if (doc.flexibleOutfitV2 != null)
        'flexibleOutfitV2': doc.flexibleOutfitV2,
      'weatherSignature': doc.weatherSignature,
      'wardrobeSignature': doc.wardrobeSignature,
      'stylePreferenceFingerprint': doc.stylePreferenceFingerprint,
      'source': doc.source,
      'userModified': doc.userModified,
      'clientUpdatedAtMs': clientMs,
      'cacheSchemaVersion': doc.cacheSchemaVersion,
      if (doc.likedOutfitKey != null && doc.likedOutfitKey!.isNotEmpty)
        'likedOutfitKey': doc.likedOutfitKey,
      if (doc.lastNewOutfitItemIds != null &&
          doc.lastNewOutfitItemIds!.isNotEmpty) ...<String, dynamic>{
        'lastNewOutfitItemIds': doc.lastNewOutfitItemIds,
        'lastNewOutfitSavedAtMs': doc.lastNewOutfitSavedAtMs ?? clientMs,
      },
      'updatedAt': FieldValue.serverTimestamp(),
    };
  }
}
