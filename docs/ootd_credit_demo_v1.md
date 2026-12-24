# OOTD credits — owner-only pilot and production checklist

## Product direction
- Recurring single-level referral rewards for direct, verified paid renewals, not recruitment alone. Free users can recommend. No downstream rewards.
- The paying user may select/change the recipient at any time; apply to the next actual paid billing event, not retroactively. A personal sharing code is separate from the code used to support someone else.
- No agreed subscription price, discount, referral reward, voucher denomination, expiry, or tax treatment. All values in this pilot are fictitious.
- No cash withdrawal, transfers, user top-ups or customer funds. Partner-specific vouchers, not a general payment instrument.
- Counsel/accountant must assess consumer/advertising, tax, platform billing, and payment-services obligations before launch. A single level or the word "credits" does not by itself establish legality.

## Implemented pilot
- Flutter profile entry `OOTD_CREDIT_DEMO_ENABLED=true` (default off).
- Callable `ootdCreditDemoV1`, us-east1, separately gated by `OOTD_CREDIT_DEMO_ENABLED=true` and the existing owner UID. Auth required. No real payment webhooks, merchant API, bank/card, affiliate commission, premium entitlement or real subscription change.
- Persistent state in `ootdCreditDemoV1Owners/{uid}`, outside user-writable collections; authenticated client receives only its own projection. Optimistic revision enforced in a Firestore transaction; no repeat mutation on stale revision. GET reconciles an uncertain response.
- Synthetic monthly renewals (0–50 direct people; demo reward 1 euro per cycle), pending, manual test settlement, refund one simulated payment, debt when a settled reward was already redeemed, and total derived from ledger entries.
- Synthetic support recipients and own unique test code. Test voucher redemption has real validation: available confirmed credits only, partner minimum/denomination, atomically recorded debit, deliberately unusable SIM reference. No merchant named or contacted.
- Bounded sandbox: 36 simulated months, 100 simulated redemptions; reset keeps code and monotonically increasing revision. Not the production ledger.

## Required before real launch
1. Define commercial terms and actual unit economics (including intensive AI usage, image generation, refunds, country VAT, app-store fees, reserves and fulfillment). Price was an illustration, not a decision. Confirm legal model, written terms and privacy including account deletion; do not make reward guarantees before approval.
2. Actual subscription billing: Play/App Store receipt validation on server, real-time renewal/refund notifications, reconciliation against authoritative store API, entitlement migration. Existing Premium screen is just a developer toggle and is not proof of purchase. Secure user subscription fields before monetization; do not connect the demo to them.
3. Build real unique code registry, authenticated server-only attribution with effective-from cycle/payment boundary, server timestamp and transaction; prevent own-code, multi-level payout, fake/self-created accounts, repeated store identities, and duplicate receipt IDs. Record immutable recipient per verified charge (even if webhook arrives late), historical attribution, eligible plan, currency, rate version. One reward per receipt/order/paid period; handle retries, delayed events, cancellation, proration, chargebacks and trial/zero-price periods. Never trust a client-supplied payer, amount, expiration or entitlement.
4. Production ledger separate from pilot: append-only, integer minor amounts per currency, event idempotency, pending/reserved/confirmed/spent/reversed, immutable audit, negative debt protection, per-account consistency and paginated history. Settlement uses agreed confirmation window, not demo button. Reconciliation, reserve and fraud review; no silent double payout.
5. Partner agreements and actual merchant-issued voucher inventory/API; exact eligible merchant and denomination, expiration, terms and permitted use. Transactional reserve/redeem workflow with merchant idempotency and reconciliation; do not spend until voucher is confirmed; release reservation only on definite failure. Clarify partial use, returns, voucher loss, affiliate attribution and tax handling. Never create merchant-looking fake codes. Never use public checkout to purchase vouchers automatically.
6. Only after legal/finance/partner approval, production test with verified sandbox receipts and partner-issued sandbox vouchers. Rollout behind independent server and client gates. Do not copy demo balances or referral relationships into production.

## Tests
`node --test functions/shopping/ootd_credit_demo_v1.test.js` covers owner and gate, exact one-level repeated monthly awards, pending/settlement, changing recipients, refund/debt, voucher minimum, insufficient balance, stale/duplicate mutation and reset.
`flutter test test/ootd_credit_demo_screen_test.dart` covers actual widget journey with fake gateway. Physical device test uses the owner-only pilot and is not a real transaction.
