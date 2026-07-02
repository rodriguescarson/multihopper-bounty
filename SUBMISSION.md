# MultiHopper "Break It Before Users Do": submission

Paste each finding as a separate entry in the listing's Submit form (or one Google Doc / Notion page with these as sections, then link it). Fields match the listing's required format. Set `Contact` to your Telegram/Superteam handle before sending. Submit DB-04 and DB-01 first; duplicates go to the earliest complete submission.

What I built (applies to every finding below): I treated the public developer docs as an agent integrator would, read the agentic-integration and MCP guides at dev-docs.multihopper.com (2026-07-02), and built a small TypeScript harness (typed REST client + adversarial scenarios + a dependency-free Solana transaction signature-slot decoder) to confirm the on-wire behavior. Harness: github repo link on request.

---

## Finding 1: Docs give no way to sign a prepared transaction without destroying the server's partial signatures

**Severity:** High

**Area:** Client-side signing / partial-signature preservation

**What I built:** A decoder that base64-decodes a prepared transaction and counts how many signature slots are already filled, so the "server pre-signs, you must preserve it" claim can be checked on the actual bytes rather than trusted from prose.

**Steps to reproduce:**
1. Read the "Transaction Signing Rules" table in the agentic-integration guide. It says, for `keeperFundingTx`, `routeInitTxs`, and `sessionInitTxs` (all v0 transactions): "Add your signature to the existing slot; preserve server pre-signs."
2. Note there is no code sample anywhere for how to do this.
3. Reach for the standard `@solana/web3.js` call an integrator would use: `VersionedTransaction.sign([keypair])`. That method replaces the transaction's entire `signatures` array, so it overwrites the server's ephemeral partial signatures.
4. On devnet: create and prepare a transfer, decode `preparedTxs.keeperFundingTx`, and confirm one or more slots are already filled by the server. After `tx.sign([kp])`, those server slots are gone and the keeper can no longer co-sign, so the transfer fails on-chain with an opaque signature-verification error.

**Evidence:** The signing table's own wording ("preserve server pre-signs") plus the slot count on a real prepared `keeperFundingTx`. Harness scenario SC-06 prints `filled/total` slots.

**Impact:** This is the single most likely place an autonomous integrator breaks a real transfer. Given a v0 transaction and a keypair, an LLM-driven agent writes `tx.sign([kp])` by default because that is the documented primary API. The result is a silently corrupted transfer.

**Proposed fix:** Add a code block to the signing section showing the correct pattern and an explicit warning:

```ts
import { VersionedTransaction } from '@solana/web3.js';
import nacl from 'tweetnacl';

const tx = VersionedTransaction.deserialize(Buffer.from(preparedTx, 'base64'));
// Do NOT call tx.sign([kp]) on a prepared transaction: it clears the server pre-signatures.
const sig = nacl.sign.detached(tx.message.serialize(), kp.secretKey);
tx.addSignature(kp.publicKey, sig); // fills only your slot, keeps the server's
```

State plainly: never call `.sign()` on a prepared transaction; use `addSignature` so the keeper's co-signature survives.

**Contact:** Carson Rodrigues, rodriguescarson@gmail.com, carsonrodrigues.com

---

## Finding 2: Agentic guide documents the production base URL, so a test key silently targets the wrong host

**Severity:** Medium (High friction for the first-run agent path)

**Area:** Documentation / environment configuration

**What I built:** Nothing beyond reading the guide and mapping the key prefix to the host it actually works against.

**Steps to reproduce:**
1. In the agentic-integration guide, the base URL section gives one host: `https://multihopper.com/api/v1`.
2. Create a test key from the developer dashboard. Its prefix is `mh_test_...` and it is scoped to the devnet host (`devnet.multihopper.com`).
3. Follow the guide verbatim with the test key: requests go to the production host, which returns MH_001 (invalid/revoked key) because the key is not valid there.

**Evidence:** The single production base URL in the guide versus the `mh_test_` key prefix issued for devnet.

**Impact:** An autonomous integrator has no human intuition to switch hosts. It reads the one base URL in the guide and uses it, so the very first request fails with an auth error that looks like a bad key rather than a wrong host.

**Proposed fix:** Show both hosts and the prefix that maps to each: `mh_test_*` -> `https://devnet.multihopper.com/api/v1`, `mh_live_*` -> `https://multihopper.com/api/v1`. Add a one-line note that a key used against the wrong host returns MH_001.

**Contact:** Carson Rodrigues, rodriguescarson@gmail.com, carsonrodrigues.com

---

## Finding 3: Two dedupe mechanisms (Idempotency-Key and externalId) with undocumented interaction

**Severity:** Medium

**Area:** Idempotency / retry semantics

**What I built:** Harness scenarios SC-02 (replay an Idempotency-Key with a mutated body) and SC-05 (reuse an externalId) to observe which mechanism wins.

**Steps to reproduce (concept; run on devnet to capture exact responses):**
1. `POST /transfers` with Idempotency-Key K and body B. Then `POST /transfers` with the same K but a mutated body B' (for example a different `amountTokens`). It is unspecified whether the server replays B's response, 409s, or creates a second transfer with B'.
2. `POST /transfers` twice with the same `externalId` but different Idempotency-Keys. It is unspecified whether MH_033 (duplicate externalId) or a replay wins.
3. Retry a create with a fresh Idempotency-Key and fresh externalId that is otherwise identical. It is unspecified whether this is treated as a duplicate.

**Evidence:** The docs define MH_070 (missing/invalid Idempotency-Key) and MH_033 (duplicate externalId) separately and never state their precedence. SC-02/SC-05 capture the actual behavior.

**Impact:** Retry logic is where agents live. Two dedupe keys with unspecified precedence guarantees some integrations double-create or wrongly 409 under normal retry.

**Proposed fix:** Document the precedence in one table: which field is authoritative for replay versus rejection, and the exact response for each of the three combinations above. In particular, bind the Idempotency-Key to a hash of the request body and return a documented 409 on mismatch.

**Contact:** Carson Rodrigues, rodriguescarson@gmail.com, carsonrodrigues.com

---

## Finding 4: Fixed "3-second delay" propagation waits have no failure or backoff guidance

**Severity:** Medium

**Area:** Broadcast ordering / confirmation

**Steps to reproduce:**
1. In "Broadcast Ordering," the guide says to add a 3-second delay after the final `routeInitTx` and after `orchestratorInitTx` "to allow account state to propagate across RPC nodes."
2. On a congested or slow RPC, 3 seconds is not enough. The guide gives no instruction to poll or retry, so an agent proceeds to the next ordered group against un-propagated state and the downstream transaction fails non-deterministically.

**Evidence:** The fixed-delay instruction with no accompanying confirmation check.

**Impact:** Fixed sleeps are a classic distributed-systems footgun; agents copy the literal number and get flaky failures under load.

**Proposed fix:** Replace the fixed sleep with poll-until-confirmed: after broadcasting each ordered group, poll `GET /transfers/{id}` or the RPC `getSignatureStatuses` until `confirmed` with a bounded timeout and retry. Keep 3 seconds only as an initial backoff.

**Contact:** Carson Rodrigues, rodriguescarson@gmail.com, carsonrodrigues.com

---

## Finding 5: The MCP server exposes only doc-search tools, which mismatches the "agentic" framing

**Severity:** Low

**Area:** Documentation / agent integration surface

**Steps to reproduce:**
1. Follow the MCP server guide. The server exposes exactly two tools: `search_multi_hopper` and `query_docs_filesystem_multi_hopper`, both read-only over the documentation.
2. There is no `create_transfer` / `prepare` / `confirm_broadcast` MCP tool. An agent builder who reads "agentic integration" plus "MCP server" may wire the MCP server expecting to execute transfers through it.

**Evidence:** The MCP guide's tool list versus the transfer flow, which is REST-only.

**Impact:** Sets a wrong mental model for the exact audience the program targets.

**Proposed fix:** State on the MCP page that the server is documentation-only (for retrieval-augmented coding) and that transfers run via the REST API, not MCP tools. Optionally ship a thin execution MCP server wrapping the REST endpoints, which would materially improve the agentic story.

**Contact:** Carson Rodrigues, rodriguescarson@gmail.com, carsonrodrigues.com
