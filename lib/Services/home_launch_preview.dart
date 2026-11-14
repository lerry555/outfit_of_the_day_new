import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';

/// Keeps a native, on-disk preview of the last painted application frame.
///
/// Android can draw this bitmap before the Flutter engine and Firebase are
/// ready.  That means a cold launch never exposes a blank Home screen while a
/// previously prepared outfit already exists on disk.
abstract final class HomeLaunchPreview {
  static final GlobalKey boundaryKey = GlobalKey();
  static const MethodChannel _channel = MethodChannel(
    'ootd/home_launch_preview',
  );
  // Home may resolve/precache the same outfit more than once while Firestore,
  // local hydration and image cache events settle. Capturing a full-screen PNG
  // for every such event saturates the raster/UI pipeline on Android. A launch
  // preview is only a cold-start acceleration cache, so coalesce it and keep
  // its refresh deliberately infrequent.
  static const Duration _minimumCaptureInterval = Duration(seconds: 30);
  static final _captureGate = HomeLaunchPreviewCaptureGate(
    minimumInterval: _minimumCaptureInterval,
  );

  static void scheduleCapture() {
    if (!_captureGate.request(DateTime.now())) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!_captureGate.begin()) return;
      // Deliberately fire-and-forget: a launch preview is never UI-critical.
      captureCurrentFrame().whenComplete(() {
        _captureGate.complete(DateTime.now());
      });
    });
  }

  static Future<void> captureCurrentFrame() async {
    try {
      final renderObject = boundaryKey.currentContext?.findRenderObject();
      if (renderObject is! RenderRepaintBoundary) {
        debugPrint('[HOME_LAUNCH_PREVIEW] skipped=no_boundary');
        return;
      }
      if (!renderObject.attached) return;

      final image = await renderObject.toImage(
        pixelRatio: ui.PlatformDispatcher.instance.views.first.devicePixelRatio,
      );
      try {
        final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
        if (bytes == null) return;
        final payload = bytes.buffer.asUint8List(
          bytes.offsetInBytes,
          bytes.lengthInBytes,
        );
        await _channel.invokeMethod<void>('save', payload);
        debugPrint('[HOME_LAUNCH_PREVIEW] saved bytes=${payload.length}');
      } finally {
        image.dispose();
      }
    } catch (error) {
      // A preview is an acceleration layer only; it must never block Home.
      debugPrint('[HOME_LAUNCH_PREVIEW] save_failed=$error');
    }
  }

  static Future<void> dismissNativePreview() async {
    try {
      await _channel.invokeMethod<void>('dismiss');
    } catch (_) {
      // The channel is absent on non-Android platforms and during tests.
    }
  }
}

/// Small, UI-independent state gate for the non-essential launch-preview
/// capture. It intentionally serializes native PNG work rather than allowing
/// image-cache callbacks to enqueue an unbounded number of captures.
class HomeLaunchPreviewCaptureGate {
  HomeLaunchPreviewCaptureGate({required this.minimumInterval});

  final Duration minimumInterval;
  bool _queued = false;
  bool _inFlight = false;
  DateTime? _lastCompletedAt;

  bool request(DateTime now) {
    if (_queued || _inFlight) return false;
    final lastCompletedAt = _lastCompletedAt;
    if (lastCompletedAt != null &&
        now.difference(lastCompletedAt) < minimumInterval) {
      return false;
    }
    _queued = true;
    return true;
  }

  bool begin() {
    if (!_queued || _inFlight) return false;
    _queued = false;
    _inFlight = true;
    return true;
  }

  void complete(DateTime now) {
    _inFlight = false;
    _lastCompletedAt = now;
  }
}
