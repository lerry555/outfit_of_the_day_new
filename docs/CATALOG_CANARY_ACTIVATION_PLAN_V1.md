# Catalog CANARY activation plan V1

## Current release posture

The CANARY-capable code remains fail-closed. `codeCanaryCapability` and
`codeProviderBinding` are both `false`; therefore neither environment values,
Firestore documents, Scheduler invocation, nor a pricing manifest can activate
a provider request. The transport is still constructed with `providerReady:
false`.

## Independent gates required for a future dispatch

1. A separately reviewed code deployment changes both code-owned capability
   values. This deployment alone remains OFF because no control documents exist.
2. A server-only `catalogPhotoCanaryControl/current` document defines a CANARY
   rollout ID, expiry, dispatch pause flag, and a bounded list of at most five
   deterministic queue IDs.
3. `catalogPhotoOperations/global` must be enabled, provider-ready, and not
   killed; this is the immediate kill switch.
4. `catalogPhotoBudgets/current` must contain an approved, unexpired, verified
   pricing budget. The queue-store transaction reserves both budget and one of
   two concurrency slots before dispatch.
5. The selected job must remain allowlisted, source-hash valid, and eligible.

The first four gates are all required. A Firestore document or environment
change by itself cannot dispatch a provider request.

## Canary scope

A protected local manifest is stored below `.local_audit/`. It contains exactly
five current, hash- and generation-verified selections, excludes APPROVED,
missing, and processing-pending items, and is intentionally not committed or
reported publicly. The selection spans five metadata families.

Recommended internal reservation: EUR 0.50 for five jobs (EUR 0.09 each plus
rounding). This is not a provider-guaranteed billing cap. Refresh pricing and
the ECB rate before every activation; the current pricing manifest expiry is a
hard application block.

## Two phases — never combine them

### A. CANARY-capable OFF deployment

After separate approval, deploy only the three queue Functions:

```powershell
firebase deploy --only "functions:catalogPhotoOnWardrobeCreate,functions:catalogPhotoQueueOnWardrobeProcessingReady,functions:catalogPhotoQueueWorker,firestore:rules" --project outfitoftheday-4d401
```

Verify that capability values and `providerReady` remain false; create no
control, budget, queue, or rollout documents.

### B. Explicit CANARY activation

Requires separate approval for: refreshed pricing, five local selections,
rollout ID, expiry, EUR budget, the code binding deploy, server-only control
and budget records, and exact enqueue operation. No generic command may infer
the five items. Each enqueue revalidates source SHA-256 and Storage generation.

## Stop and rollback

Set `catalogPhotoOperations/global.killSwitch=true` and `enabled=false` via a
server-only approved operation. New claims stop immediately; already dispatched
external requests cannot be recalled and are finalized AMBIGUOUS on uncertainty.
Pause also follows from rollout expiry, invalid allowlist, missing budget,
expired pricing, or a Firestore configuration read failure. Never delete queue
history, audit records, originals, candidates, or existing APPROVED photos.

## Manual quality review

For every completed candidate: verify exact colour, silhouette, logos/patterns,
material appearance, complete garment visibility, front view, neutral studio
background, soft natural shadow, and no person/mannequin. Carbon PASS is not a
substitute for this review. Pause immediately after any identity, quality, or
unexpected-cost concern; do not continue automatically to the remaining 45
eligible items.
