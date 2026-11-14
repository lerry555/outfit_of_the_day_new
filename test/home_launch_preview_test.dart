import 'package:flutter_test/flutter_test.dart';
import 'package:outfitofTheDay/Services/home_launch_preview.dart';

void main() {
  test(
    'coalesces launch-preview captures and throttles completed captures',
    () {
      final gate = HomeLaunchPreviewCaptureGate(
        minimumInterval: const Duration(seconds: 30),
      );
      final startedAt = DateTime.utc(2026, 11, 14, 12);

      expect(gate.request(startedAt), isTrue);
      expect(
        gate.request(startedAt),
        isFalse,
        reason: 'only one frame is queued',
      );
      expect(gate.begin(), isTrue);
      expect(
        gate.request(startedAt.add(const Duration(seconds: 1))),
        isFalse,
        reason: 'a native capture is already in flight',
      );

      gate.complete(startedAt.add(const Duration(seconds: 2)));
      expect(
        gate.request(startedAt.add(const Duration(seconds: 31))),
        isFalse,
        reason: 'captures are throttled after completion',
      );
      expect(gate.request(startedAt.add(const Duration(seconds: 32))), isTrue);
      expect(gate.begin(), isTrue);
    },
  );
}
