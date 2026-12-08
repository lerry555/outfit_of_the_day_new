# Home outfit composer v1

The Home plan keeps the original date-keyed Today/Tomorrow/reserve cache and
the local weather-appropriate fallback. It never replaces a pinned outfit in
the background. Stylist Chat uses its own unchanged pipeline.

When a date has no valid prepared outfit, the enabled composer can ask GPT-6
Luna to choose precise item IDs for one to three dates in one call. Manual
“Nový outfit” uses the same item composer for the active date, or the local
candidate policy when that fails. The application validates every returned
combination before showing it. Image warming and persistence are unchanged.

- The callable authenticates using Firebase, reads the owner's wardrobe and
  style preferences, and only sends whitelisted fields. It uses stored recognition
  and questionnaire fields, not another clothing analysis. No GPS, profile name,
  sizes, original photos, or file URLs are sent to the model.
- Forecast fields include per-hour air/apparent temperatures, sustained wind,
  gusts, precipitation probability/amount, rain, snow, and weather code.
- Up to six 320px thumbnails for visually similar useful options can accompany
  the metadata. These come only from the owner's verified, approved catalog
  cutout objects, fetched through the Admin bucket and matched to the recorded
  generation when present. A missing thumbnail does not drop the descriptor.
- A per-user daily admission limit and durable request ID prevent unbounded
  paid retries. Transport records model, timing, and usage, not prompts or photos.
- The previous Home review/explanation helper is migrated to Luna as well.
  That helper remains separate from this endpoint and from Stylist Chat.

## Rollout and validation

The Flutter flag `HOME_AI_COMPOSER` is off by default. After approval, verify
and deploy the Home Functions independently of the already-approved Android
rollout: `composeHomeOutfitsV1`, `finalReviewHomeOutfitCandidates`,
`generateHomeOutfitExplanation`. Use the existing OpenAI Secret Manager
binding. Before enabling for real accounts, smoke-test server access and the
test account on the same Firebase project. Then build Android with
`--dart-define=HOME_AI_COMPOSER=true` along with the normal catalog flag.
`HOME_AI_CATALOG_VISUALS=false` runs the new route metadata-only for comparison.
Do not enable on a client targeting a project without the callable.

For a real-app smoke: use cold and rainy forecast fixtures (including 3 °C air
temperature and freezing apparent temperature), a wardrobe with both mesh
sneakers and closed footwear, and a wardrobe with no acceptable option. Verify
five-day tee spacing on all three dates; verify midnight promotion from the
cache, no new model call for an already prepared plan, exact chosen IDs and
approved photos, a timeout fallback, and unchanged manual outfits. Measure
response vs. image warm-up separately. The repository's mocked tests never
charge the model.
