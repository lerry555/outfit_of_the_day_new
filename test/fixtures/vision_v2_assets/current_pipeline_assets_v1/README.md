# current_pipeline_assets_v1

Status: `infrastructure_ready_assets_missing`

This is a new project-owned adversarial image dataset. It is not historical
Run 9B. Do not add an image unless its redistribution right and manual privacy
review are recorded in `asset_manifest.json`.

## Directory policy

- `sources/`: approved original photographs; builders never overwrite these.
- `derived/`: deterministic crop, blur, darkening and composition outputs.
- `multi_view/`: approved independent views used by multi-photo scenarios.
- `non_wardrobe/`: approved project fixture that is clearly not clothing.

JPEG is preferred for photographs. PNG is allowed for lossless details or
transparency; alpha is preserved only in PNG. Maximum dimensions are
2048 x 2048 and maximum file size is 4 MiB. Canonical derived files use sRGB,
are orientation-normalized, and are stripped of EXIF, GPS, device, timestamp,
comments, embedded thumbnails, IPTC, and XMP metadata.

## Capture guide

Photograph objects only, on a neutral background, with even lighting and no
person, face, account screen, URL, personal object or identifiable room.
Keep unfiltered original masters and do not crop before import.

Required masters:

1. One upper garment: front, genuine side and genuine back.
2. One second visually distinct upper garment for conflicts.
3. One pair of trousers: complete front and folded/occluded arrangement.
4. One shoe: top/side view and separate outsole view.
5. One unbranded non-wardrobe object on a neutral background.
6. For complementary multi-view, at least two views of the exact same item.
7. For conflicting multi-view, views of deliberately different items, with
   that fact recorded in the scenario contract.

After copying reviewed sources into `sources/`, fill their relative paths,
SHA-256, source relationships, licence and privacy fields in the manifest.
Then run the asset preparation CLI. It never invokes Vision.
