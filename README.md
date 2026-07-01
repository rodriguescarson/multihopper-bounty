# multihopper-bounty

Agentic bug-hunt harness + findings for MultiHopper's [**"Break It Before Users Do"**](https://superteam.fun/earn/listing/break-it-before-users-do-multihopper-agentic-flow-bugs-and-fixes) bounty (4 × 250 USDC, ~Jul 10 2026, global-eligible).

## What's here

- **`FINDINGS.md`** — 6 ready-to-submit documentation/agentic-blocker findings (Part A), verified against the public docs with **no credentials needed**. Each has a proposed fix. These are eligible submissions today.
- **`src/`** — a TypeScript harness that drives the devnet REST API through adversarial scenarios (idempotency, broadcast ordering, two-step confirm, boundary validation) and writes a severity-ranked report with captured request/response evidence (Part B — High/Critical findings).

## Submit the doc-blockers now (no setup)

Read `FINDINGS.md`, sanity-check each against the current docs (they move), then submit **DB-04 and DB-01 first** — highest agentic impact. Each finding is its own submission entry per the listing format: title, severity, what you built, repro steps, evidence, proposed fix, contact.

Superteam onboarding: email signup at superteam.fun/earn → talent profile (location = India, fine for this Global listing) → submit via the listing's "Submit Now" form. Payout is USDC to the wallet on your Earn profile; no KYC for external-sponsor listings.

## Run the dynamic harness (needs a devnet key)

1. Create a devnet API key at `devnet.multihopper.com/developer/dashboard` (format `mh_test_...`). Ping @enigmafund on Telegram to confirm the approved test env + any pre-funded devnet wallets/tokens.
2. Fill env and run:

```bash
pnpm install
MH_BASE_URL=https://devnet.multihopper.com/api/v1 \
MH_API_KEY=mh_test_xxx \
MH_TOKEN_MINT=<devnet SPL mint> \
MH_SOURCE_OWNER=<devnet wallet pubkey> \
MH_RECIPIENT=<devnet wallet pubkey> \
pnpm hunt
```

3. Review `out/findings-dynamic.md`. Any scenario that comes back **not** `Low` is submission-worthy — SC-02 (Critical: Idempotency-Key ignores the body) and SC-03 (High: out-of-order confirm accepted) are the ones to watch. `out/exchanges.json` holds the raw evidence.

Everything runs against **devnet only** — no mainnet, no real funds. The ordering scenarios send dummy signature strings purely to probe server-side state-machine guards.

## Notes

- API surface mirrors `dev-docs.multihopper.com/guides/agentic-integration` as of 2026-07-02; if the docs changed, adjust `src/client.ts`.
- `pnpm typecheck` keeps the client/scenarios honest.
- Duplicates are credited to the earliest complete submission, so submit early.
