import 'package:flutter_test/flutter_test.dart';
import 'package:outfitofTheDay/screens/clothing_detail_screen.dart';

void main() {
  group('owner-only Repair 2 preview gate', () {
    test('is visible only for the exact owner and wardrobe item', () {
      expect(
        shouldShowOwnerOnlyRepair2Preview(
          clothingItemId: ownerOnlyRepair2PreviewItemId,
          currentUid: ownerOnlyRepair2PreviewOwnerUid,
        ),
        isTrue,
      );
    });

    test('does not expose the candidate for another user or item', () {
      expect(
        shouldShowOwnerOnlyRepair2Preview(
          clothingItemId: ownerOnlyRepair2PreviewItemId,
          currentUid: 'another-user',
        ),
        isFalse,
      );
      expect(
        shouldShowOwnerOnlyRepair2Preview(
          clothingItemId: 'another-item',
          currentUid: ownerOnlyRepair2PreviewOwnerUid,
        ),
        isFalse,
      );
    });
  });
}
