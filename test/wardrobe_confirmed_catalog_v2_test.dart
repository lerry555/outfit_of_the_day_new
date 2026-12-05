import 'package:flutter_test/flutter_test.dart';
import 'package:outfitofTheDay/utils/wardrobe_image_processing.dart';
import 'package:outfitofTheDay/utils/wardrobe_image_url_priority.dart';

void main() {
  test('original is visible in Wardrobe only while the direct upload waits', () {
    final garment = <String, dynamic>{
      'id': 'shirt',
      'storagePath': 'wardrobe/account/source.jpg',
      'catalogUploadMode': 'confirmed-catalog-v2',
      'imageUrl': 'https://example.test/original.jpg',
      'originalImageUrl': 'https://example.test/original.jpg',
      'processing': {'catalogAi': 'queued'},
    };
    expect(getBestWardrobeImageUrlOrNull(garment), 'https://example.test/original.jpg');
    expect(getHomeOutfitImageUrlOrNull(garment), isNull);
    expect(wardrobeItemHasActiveProcessing(garment), isTrue);
    garment['catalogPhoto'] = {
      'state': 'APPROVED',
      'displayEligible': true,
      'sourceOwnerId': 'account',
      'sourceStoragePath': 'wardrobe/account/source.jpg',
      'sourceSha256': '1' * 64,
      'candidateStoragePath': 'wardrobe_ai_candidates/account/shirt/q/out.png',
      'candidateSha256': '2' * 64,
      'candidateImageUrl': 'https://example.test/out.png',
      'cutoutVersion': 'contrast-v2',
      'catalogInputSha256': '3' * 64,
      'validation': {
        'overallVerdict': 'PASS',
        'catalogQualityVerdict': 'PASS',
        'practicalRecognizabilityVerdict': 'ACCEPT',
      },
    };
    garment['processing'] = {'catalogAi': 'approved'};
    expect(wardrobeItemHasActiveProcessing(garment), isFalse);
    expect(pickWardrobeCoverFlowImageUrl(garment).isTransparentCutout, isTrue);
    expect(getHomeOutfitImageUrlOrNull(garment), 'https://example.test/out.png');
  });
}
