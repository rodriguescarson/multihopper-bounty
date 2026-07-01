# MultiHopper — "Break It Before Users Do" findings

Bounty: https://superteam.fun/earn/listing/break-it-before-users-do-multihopper-agentic-flow-bugs-and-fixes
Prize: 4 × 250 USDC to the earliest reproducible high-value findings. Deadline ~2026-07-10.

This doc has two parts:
- **Part A — Documentation / agentic blockers** below are eligible *now*, verified against the public docs (read 2026-07-02), no credentials required. Each is a distinct submission with a concrete proposed fix.
- **Part B** is produced by the harness (`out/findings-dynamic.md`) once a devnet key is set — the High/Critical state-machine findings.

Submit each finding as its own entry (title + severity + what-you-built + repro + evidence + proposed fix + contact), per the listing format. Lead with DB-04 and DB-01 (highest agentic impact).

---

## DB-01 — Agentic guide documents the production base URL, not devnet — a `mh_test_` key hits the wrong host

**Severity:** Doc-blocker (High agentic impact)

**Where:** `dev-docs.multihopper.com/guides/agentic-integration` → "Base URL & Authentication".

**Observed:** The guide states the base is `https://multihopper.com/api/v1`, but test keys are `mh_test_...` and the developer dashboard issues them against the devnet host (`devnet.multihopper.com`). An agent that follows the guide verbatim with a `mh_test_` key will POST to the production host. Depending on routing this either 401s (key not valid on prod) or, worse, silently targets a different environment than the developer intended.

**Agentic relevance:** An autonomous integrator has no human intuition to "just switch the host." It reads the one base URL in the guide and uses it. This is the first thing every agent gets wrong.

**Proposed fix:** In the base-URL section, show both hosts explicitly with the key prefix that maps to each: `mh_test_*` → `https://devnet.multihopper.com/api/v1`, `mh_live_*` → `https://multihopper.com/api/v1`. Add a one-line note that a key used against the wrong host returns MH_001.

---

## DB-04 — No sample for "preserve the server's partial signature"; the documented rule is the exact opposite of the web3.js default

**Severity:** Doc-blocker (Critical agentic impact — this is the single most likely place an agent breaks a real transfer)

**Where:** "Transaction Signing Rules" table — the repeated instruction *"Add your signature to the existing slot; preserve server pre-signs"* for `keeperFundingTx`, `routeInitTxs[]`, and `sessionInitTxs[]` (all VersionedTransaction v0).

**Observed:** The docs state you must add your signature without overwriting the server's ephemeral pre-signatures, but give **no code**. The default, obvious call an agent will reach for — `versionedTx.sign([signer])` in `@solana/web3.js` — **replaces** the transaction's `signatures` array wholesale, destroying the server's partial signatures. The transfer then fails on-chain with a signature-verification error that is opaque and hard to attribute back to the signing step.

**Agentic relevance:** Given a v0 transaction and a keypair, an LLM agent writes `tx.sign([kp])` ~100% of the time — it is the documented primary API. The docs' prose says "don't overwrite," but the only sanctioned way to comply (`tx.addSignature(publicKey, signatureBytes)`, signing `tx.message.serialize()` yourself) is non-obvious and undocumented.

**Proposed fix:** Add a code block to the signing section showing the correct pattern for a partially-server-signed v0 transaction, e.g.:

```ts
import { VersionedTransaction } from '@solana/web3.js';
import nacl from 'tweetnacl';

const tx = VersionedTransaction.deserialize(Buffer.from(preparedTx, 'base64'));
// DO NOT call tx.sign([kp]) — it clears the server's pre-signatures.
const sig = nacl.sign.detached(tx.message.serialize(), kp.secretKey);
tx.addSignature(kp.publicKey, sig); // fills only your slot, keeps server slots
```

State explicitly: "Never call `.sign()` on prepared transactions — it discards the server pre-signatures required for the keeper to co-sign."

---

## DB-03 — Two overlapping dedupe mechanisms (Idempotency-Key vs externalId) with undocumented interaction

**Severity:** Doc-blocker (Medium–High)

**Where:** `Idempotency-Key` header (error MH_070) vs the create-transfer `externalId` field (duplicate → MH_033).

**Observed:** Both mechanisms deduplicate creates, but the docs never state how they relate. Undefined cases an agent will hit:
1. Same `Idempotency-Key`, **different** `externalId` — does the key replay the original (ignoring the new externalId) or 409?
2. **Different** `Idempotency-Key`, same `externalId` — MH_033, or a replay?
3. Retried create with a fresh key and fresh externalId that is otherwise identical — a duplicate transfer?

**Agentic relevance:** Retry logic is where agents live. Two dedupe keys with unspecified precedence guarantees at least one integration double-creates or wrongly 409s under retry.

**Proposed fix:** Document the precedence in one table: which field is authoritative for replay vs rejection, and the exact response for each of the three combinations above. (The harness scenario SC-02/SC-05 will confirm the actual behavior on devnet.)

---

## DB-05 — "Add a 3-second delay" propagation waits are magic numbers with no failure/backoff guidance

**Severity:** Doc-blocker (Medium)

**Where:** "Broadcast Ordering" → *"Add 3-second delay after the final routeInitTx and after orchestratorInitTx to allow account state to propagate across RPC nodes."*

**Observed:** The docs prescribe a fixed 3-second sleep but say nothing about what to do if the account state has *not* propagated after 3 seconds (slow/congested RPC). An agent will either (a) hardcode `sleep(3000)` and proceed blindly — racing on a slow node — or (b) have no idea it should poll.

**Agentic relevance:** Fixed sleeps are the classic distributed-systems footgun; agents copy the number literally and get non-deterministic failures under load.

**Proposed fix:** Replace the fixed delay with a poll-until-confirmed instruction: after broadcasting each ordered group, poll `GET /transfers/{id}` (or the RPC `getSignatureStatuses`) until `confirmed` with a bounded timeout and retry, rather than sleeping a fixed 3s. Keep 3s only as an initial backoff.

---

## DB-06 — The public MCP server exposes only doc-search tools, not the transfer flow the "agentic" framing implies

**Severity:** Doc-blocker (Low–Medium)

**Where:** `dev-docs.multihopper.com/guides/mcp-server`.

**Observed:** The MCP server exposes exactly two tools — `search_multi_hopper` and `query_docs_filesystem_multi_hopper` — both read-only over the documentation. There is no `create_transfer` / `prepare` / `confirm_broadcast` MCP tool. An agent builder who reads "agentic integration" + "MCP server" may expect callable transfer tools and wire the MCP server expecting to execute transfers through it.

**Agentic relevance:** Sets a wrong mental model for the exact audience the bounty targets (agent builders).

**Proposed fix:** State on the MCP page that the server is documentation-only (for retrieval-augmented coding) and that transfers are executed via the REST API in the agentic-integration guide, not via MCP tools. Optionally, ship a thin execution MCP server wrapping the REST endpoints — that would materially improve the agentic story.

---

## Part B — dynamic findings (run the harness)

`SC-01…SC-05` in `src/scenarios.ts` probe the server-side state machine for the High/Critical findings:
- SC-02 (Idempotency-Key ignores payload → duplicate transfer) is the Critical to watch for.
- SC-03 (out-of-order two-step confirm accepted) is a High.

Run per the README once a devnet key exists; results land in `out/findings-dynamic.md` with captured request/response evidence.
