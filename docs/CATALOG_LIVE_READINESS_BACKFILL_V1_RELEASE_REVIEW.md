# Catalog live-readiness and backfill planner V1 — OFF release review

## Scope

This release layers fail-closed activation policy, a versioned pricing manifest,
read-only inventory planning, and a future server-only backfill enqueue adapter
onto the deployed OFF queue release `05cb58f89d9b2919357098f5c8231d8e4ebb03a5`.
It contains no Flutter changes and does not change Firestore rules.

Runtime deploy scope for a future separately approved OFF deploy:

```powershell
firebase deploy --only "functions:catalogPhotoOnWardrobeCreate,functions:catalogPhotoQueueOnWardrobeProcessingReady,functions:catalogPhotoQueueWorker" --project outfitoftheday-4d401
```

## Dependency closure

Production entrypoint: `functions/index_v2.js`.

New runtime dependencies:

- `catalog_photo_live_readiness_v1.js`
- `catalog_photo_queue_runtime_v1.js`
- existing queue store, Gemini adapters, V2.9 policy and observation schema

Read-only/local planning dependencies (not imported by production entrypoint):

- `catalog_photo_pricing_manifest_v1.json`
- `catalog_photo_inventory_adapter_v1.js`
- `catalog_photo_backfill_planner_v1.js`
- `tool/plan_catalog_photo_backfill_v1.cjs`
- `tool/run_catalog_photo_backfill_dry_run_v1.cjs`

## OFF safety evidence

- Outside the explicit dual Functions Emulator guard, `catalogQueueConfig()`
  returns `{queueEnabled: false, providerReady: false}`.
- The production transport is constructed with `providerReady: false`; no API key
  is resolved on blocked dispatch.
- Activation additionally requires a current approved rollout scope, non-paused
  dispatch, and a verified non-expired budget/pricing configuration.
- `OFF` and `DRY_RUN` return before claim/dispatch. Scheduler invocation cannot
  alter these code-owned values.
- The pricing manifest has `dispatchAllowed: false`; it is not an activation
  mechanism.
- The read-only dry-run CLI rejects write/enqueue/live/provider arguments and
  opens its report with exclusive local creation only.
- Backfill enqueue requires exact project, rollout ID, two independent
  confirmations, current source revalidation, and the transactional queue store.

## Inventory

The sanitized read-only report is retained under `.local_audit/` and contains
only aggregate counts. Its generation-aware streamed hashes are compatible with
the queue contract: both queue IDs and enqueue revalidation use the SHA-256 of
the current source object; a changed Storage generation invalidates the plan.

## Pricing

`catalog_photo_pricing_manifest_v1.json` uses official Gemini documentation and
the ECB reference rate observed on 2026-11-13. It expires on 2026-11-14 at
16:00 CET and is blocking after expiry. The EUR reservation is explicitly not a
provider-guaranteed invoice cap.

## Rollback

No data rollback is required for an OFF deployment. If a future release must be
reverted, deploy the prior Functions source at
`05cb58f89d9b2919357098f5c8231d8e4ebb03a5` using the same three-function
target list. Do not delete queue, candidate, original, or approved catalog-photo
data. Keep `queueEnabled` and `providerReady` false throughout.

## Post-deploy read-only checks

1. List the three Functions in `us-central1` and confirm their entrypoints.
2. Confirm the existing Scheduler remains every minute.
3. Inspect logs for zero provider dispatches and zero queue jobs.
4. Confirm existing rembg/Sharp Functions and the approved catalog photo remain
   unchanged.

## Future CANARY proposal (not activated)

- At most five explicitly selected eligible items.
- One rollout ID with a short expiry.
- Internal reservation: EUR 0.09 per item, EUR 0.45 total.
- At most two active dispatches globally.
- Stop on any AMBIGUOUS result, policy failure, unexpected usage, or visual
  identity concern; pause dispatch and return both gates to OFF.
