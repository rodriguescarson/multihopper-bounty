# multihopper-bounty

An agentic bug hunt against the MultiHopper transfer API, built for MultiHopper's
["Break It Before Users Do"](https://superteam.fun/earn/listing/break-it-before-users-do-multihopper-agentic-flow-bugs-and-fixes)
bounty on Superteam Earn (July 2026).

The question it asks: when an LLM agent integrates this API by following the public docs, where does
it go wrong, and does the server stop it? Agents retry, reorder calls and take the obvious library
default, so the hunt targets exactly those paths.

## What's here

| Path | What it is |
|---|---|
| `FINDINGS.md` | Five documentation and agentic-integration findings, checked against the public docs on 2026-07-02 with no credentials. Each has repro steps, evidence and a proposed fix. |
| `SUBMISSION.md` | The same findings in the bounty's submission format. |
| `src/` | A TypeScript harness that drives the devnet REST API through adversarial scenarios and writes a severity-ranked report with the captured requests and responses. |

### Documentation findings

| ID | Finding |
|---|---|
| DB-01 | The agentic guide documents the production base URL, so a `mh_test_` key hits the wrong host |
| DB-03 | Two overlapping dedupe mechanisms (Idempotency-Key and externalId) with an undocumented interaction |
| DB-04 | No sample for preserving the server's partial signature; the documented rule is the opposite of the web3.js default |
| DB-05 | Fixed "add a 3-second delay" waits with no failure or backoff guidance |
| DB-06 | The public MCP server exposes doc-search tools only, not the transfer flow |

### Harness scenarios

| ID | Scenario |
|---|---|
| SC-01 | Create a transfer without an Idempotency-Key |
| SC-02 | Reuse an Idempotency-Key with a conflicting payload |
| SC-03 | Call confirm-broadcast out of order |
| SC-04 | Hops outside the documented 3–10 range |
| SC-05 | Duplicate externalId across two creates |
| SC-06 | Server pre-signatures that a naive signer would overwrite |
| SC-07 | Re-prepare (resume) returns a coherent set of prepared transactions |

## Running the harness

Devnet only: no mainnet and no real funds. The ordering scenarios send dummy signature strings to
probe the server's state-machine guards.

1. Create a devnet API key (format `mh_test_...`) in the MultiHopper developer dashboard.
2. Set the environment and run:

```bash
pnpm install
MH_BASE_URL=https://devnet.multihopper.com/api/v1 \
MH_API_KEY=mh_test_xxx \
MH_TOKEN_MINT=<devnet SPL mint> \
MH_SOURCE_OWNER=<devnet wallet pubkey> \
MH_RECIPIENT=<devnet wallet pubkey> \
pnpm hunt
```

3. The report is written to `out/findings-dynamic.md`, with the raw evidence in `out/exchanges.json`.

`pnpm typecheck` checks the client and scenarios. The API surface mirrors MultiHopper's agentic
integration guide as of 2026-07-02; if the docs have changed, adjust `src/client.ts`.

## Author

[Carson Rodrigues](https://carsonrodrigues.com)
