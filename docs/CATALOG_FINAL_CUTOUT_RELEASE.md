# Catalogue cutouts in the normal app

The direct route is for every account. It is not a special account allowlist.
It accepts a new photo only after the user saves the add-garment form, and uses
the original upload rather than the old first background-removal step. The
worker keeps one active photo per account, checks the account's oldest pending
photo transactionally, and retains global provider capacity and budget gates.
Existing legacy wardrobe records are not backfilled automatically.

## Enable in the right order

1. Deploy the cutout service privately. Confirm anonymous calls are denied,
   only the Firebase worker identity can invoke it, and real generated
   JPEGs pass the independent shape/alpha check.
2. Deploy the compatible issuer, worker and legacy-upload bypass together
   with the same direct-route configuration. Never flip the global live
   flags or extend the budget as a side effect of a build. The current live
   project was observed paused with no budget headroom. New paid dispatch
   requires the normal approved, verified budget and a fresh APP_UPLOADS
   activation window. The queue store repeats these checks at admission.
3. Run the existing Android Studio project with
   `flutter run --dart-define=CATALOG_DIRECT_UPLOADS=true` against the
   compatible live server, then verify a fresh upload appears in Wardrobe.
   Unconfirmed uploads do not enter the paid generation queue.
4. Verify the same transparent PNG is visible in Wardrobe, Home and chat once
   approved. Before then, allow the original only in Wardrobe and do not call
   an archived replay or emulated provider run a fresh live test.

`CATALOG_PRIVATE_CUTOUT_ORIGIN` is a private Cloud Run service origin, not a
secret token. Keep the primary account, budget checks and Firestore rules
intact. Continue to treat paid provider estimates and invoiced usage separately.
