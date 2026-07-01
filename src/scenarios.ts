// Adversarial scenarios targeting the fragile areas MultiHopper's bounty brief
// calls out: idempotency, strict broadcast ordering, the two-step confirm-broadcast,
// partial-signature preservation, and expiry/resume. Each scenario returns a
// structured Finding candidate; the runner attaches captured exchanges as evidence.
//
// A scenario asserts an EXPECTED-safe behavior. If the API deviates, the scenario
// reports a candidate finding with a proposed fix. Scenarios are read-mostly on
// devnet (no mainnet, no real funds) and never broadcast to mainnet.

import {
  MultiHopperClient,
  uuid,
  type CreateTransferBody,
  type ExchangeRecord,
} from './client.ts';

export type Severity = 'Critical' | 'High' | 'Medium' | 'Low' | 'Doc-blocker';

export interface FindingCandidate {
  id: string;
  title: string;
  severity: Severity;
  area: string;
  hypothesis: string;
  observed: string;
  proposedFix: string;
  reproducible: boolean;
  agenticRelevance: string;
  /** Indices into ScenarioContext.exchanges captured while this scenario ran. */
  evidenceIndices?: number[];
}

export interface ScenarioContext {
  client: MultiHopperClient;
  /** A minimal valid create body for the configured devnet token. Fill from env. */
  sampleTransfer: CreateTransferBody;
  exchanges: ExchangeRecord[];
}

export type Scenario = (ctx: ScenarioContext) => Promise<FindingCandidate>;

// SC-01 — Missing Idempotency-Key must be rejected with MH_070, not silently accepted.
export const missingIdempotencyKey: Scenario = async ({ client }) => {
  const res = await client.createTransferRaw(sample(), undefined);
  const rejected = res.status === 400 && res.errorCode === 'MH_070';
  return {
    id: 'SC-01',
    title: 'Create transfer without Idempotency-Key',
    severity: rejected ? 'Low' : 'High',
    area: 'Idempotency',
    hypothesis: 'POST /transfers without an Idempotency-Key header must return MH_070 (400).',
    observed: rejected
      ? `Correctly rejected: ${res.status} ${res.errorCode}.`
      : `NOT rejected as documented: got ${res.status} ${res.errorCode ?? '(no code)'} — a retried agent call could double-create.`,
    proposedFix:
      'If already enforced, document the exact 400/MH_070 shape in the agentic guide with a sample. If not enforced, enforce it — agent frameworks retry POSTs on network timeout and will double-create transfers.',
    reproducible: true,
    agenticRelevance:
      'LLM agents and workflow engines auto-retry failed POSTs; a missing-key path that succeeds causes duplicate transfers (double spend of the source wallet).',
  };
};

// SC-02 — Same Idempotency-Key + conflicting payload: must return the original, or 409, never a second create.
export const conflictingIdempotentReplay: Scenario = async ({ client }) => {
  const key = uuid();
  const first = await client.createTransferRaw(sample(), key);
  // Same key, mutated amount — a classic agent bug (rebuilds payload on retry).
  const conflicting = { ...sample(), amountTokens: sample().amountTokens + 1 };
  const second = await client.createTransferRaw(conflicting, key);

  const firstId = idOf(first.body);
  const secondId = idOf(second.body);
  const safe =
    second.status === 409 || (secondId !== undefined && secondId === firstId);
  return {
    id: 'SC-02',
    title: 'Idempotency-Key reused with a conflicting payload',
    severity: safe ? 'Low' : 'Critical',
    area: 'Idempotency',
    hypothesis:
      'Replaying an Idempotency-Key with a different body must either replay the original response or 409 — it must never create a second, differently-valued transfer.',
    observed: safe
      ? `Safe: second call returned ${second.status}${secondId ? `, same id ${secondId}` : ''}.`
      : `UNSAFE: second call created a distinct transfer (id ${secondId} vs ${firstId}) with the mutated amount. Idempotency key does not bind the payload.`,
    proposedFix:
      'Hash the request body against the stored Idempotency-Key; on mismatch return 409 (document a code, e.g. MH_071). This is the single most common agentic-retry footgun.',
    reproducible: true,
    agenticRelevance:
      'Agents frequently regenerate the request object on retry (new timestamps, recomputed amounts). A key that ignores the body turns a benign retry into a duplicate transfer.',
  };
};

// SC-03 — confirm-broadcast second call before the first must be rejected.
export const outOfOrderConfirm: Scenario = async ({ client }) => {
  const created = await client.createTransfer(sample());
  const id = idOf(created.body);
  if (!id) return skip('SC-03', 'confirm-broadcast ordering', 'create did not return an id');
  await client.prepare(id);
  // Skip the mandatory first call (keeperFundingSignature) and jump to the second.
  const second = await client.confirmBroadcast(id, {
    routeInitSignatures: ['1111111111111111111111111111111111111111111111111111111111111111'],
    orchestratorInitSignature: '2222222222222222222222222222222222222222222222222222222222222222',
    sessionInitSignatures: [],
  });
  const rejected = second.status >= 400;
  return {
    id: 'SC-03',
    title: 'confirm-broadcast second call before the first (missing keeperFundingSignature)',
    severity: rejected ? 'Low' : 'High',
    area: 'Broadcast ordering / two-step confirm',
    hypothesis:
      'The second confirm-broadcast call must fail with MH_039 when the first (keeperFundingSignature) was never recorded.',
    observed: rejected
      ? `Correctly rejected: ${second.status} ${second.errorCode ?? ''}.`
      : `NOT rejected: server accepted downstream signatures with no funding signature recorded — state machine allows an impossible ordering.`,
    proposedFix:
      'Guard the second call on the presence of a recorded keeperFundingSignature; return MH_039. Document that the two calls are strictly ordered and non-skippable.',
    reproducible: true,
    agenticRelevance:
      'An agent that parallelizes the two confirm calls (natural when maximizing throughput) can commit the second before the first lands, corrupting transfer state.',
  };
};

// SC-04 — Boundary validation on hops / arrivalSeconds.
export const boundaryValidation: Scenario = async ({ client }) => {
  const tooFewHops = await client.createTransfer({ ...sample(), hops: 2 });
  const tooManyHops = await client.createTransfer({ ...sample(), hops: 11 });
  const okFew = tooFewHops.status === 400 && tooFewHops.errorCode === 'MH_013';
  const okMany = tooManyHops.status === 400 && tooManyHops.errorCode === 'MH_013';
  const safe = okFew && okMany;
  return {
    id: 'SC-04',
    title: 'hops outside the documented 3–10 range',
    severity: safe ? 'Low' : 'Medium',
    area: 'Input validation',
    hypothesis: 'hops < 3 or > 10 must both return MH_013 (400).',
    observed: safe
      ? 'Both boundaries correctly rejected with MH_013.'
      : `Boundary gap: hops=2 → ${tooFewHops.status}/${tooFewHops.errorCode}; hops=11 → ${tooManyHops.status}/${tooManyHops.errorCode}.`,
    proposedFix:
      'Enforce inclusive [3,10] with MH_013 on both ends; the agentic guide should state the range in the field table (it currently only says "3–10" in prose).',
    reproducible: true,
    agenticRelevance:
      'Agents infer valid ranges from prose; an unenforced boundary produces a transfer that fails deep in the keeper instead of at create time, where the agent can recover.',
  };
};

// SC-05 — Duplicate externalId must return MH_033.
export const duplicateExternalId: Scenario = async ({ client }) => {
  const externalId = `hunt-${uuid()}`;
  const first = await client.createTransfer({ ...sample(), externalId });
  const second = await client.createTransfer({ ...sample(), externalId });
  const rejected = second.status === 409 && second.errorCode === 'MH_033';
  return {
    id: 'SC-05',
    title: 'Duplicate externalId across two creates',
    severity: rejected ? 'Low' : 'Medium',
    area: 'Idempotency (externalId)',
    hypothesis: 'A second create with the same externalId must return MH_033 (409).',
    observed: rejected
      ? 'Correctly rejected with MH_033.'
      : `NOT rejected: ${second.status}/${second.errorCode ?? '(none)'} — externalId dedupe and Idempotency-Key dedupe may disagree (see FINDINGS DB-03).`,
    proposedFix:
      'Clarify in docs how externalId dedupe (MH_033) relates to Idempotency-Key dedupe (MH_070/replay). State which wins when an agent supplies both with conflicting values.',
    reproducible: true,
    agenticRelevance:
      'Two overlapping dedupe mechanisms with undocumented interaction is a top source of agent integration bugs.',
  };
};

// SC-06 — Partial-signature preservation: does the prepared keeperFundingTx arrive
// already carrying server pre-signatures, such that the naive web3.js `tx.sign()`
// would clobber them? We decode the prepared v0 tx and count filled signature slots.
// This is the concrete, on-the-wire proof behind doc-blocker DB-04.
export const partialSignatureExposure: Scenario = async ({ client }) => {
  const created = await client.createTransfer(sample());
  const id = idOf(created.body);
  if (!id) return skip('SC-06', 'partial-signature preservation', 'create did not return an id');
  const prep = await client.prepare(id);
  const prepared = (prep.body as { preparedTxs?: { keeperFundingTx?: string | null } })?.preparedTxs;
  const b64 = prepared?.keeperFundingTx ?? null;
  if (!b64) return skip('SC-06', 'partial-signature preservation', 'no keeperFundingTx in prepare response');

  const sig = inspectV0Signatures(b64);
  const serverPresigned = sig.filled > 0;
  return {
    id: 'SC-06',
    title: 'Prepared keeperFundingTx carries server pre-signatures the naive signer would clobber',
    severity: serverPresigned ? 'High' : 'Low',
    area: 'Signing / partial-signature preservation',
    hypothesis:
      'If the prepared v0 transaction already has filled signature slots, the docs MUST show addSignature (not .sign()), because .sign() replaces the signatures array.',
    observed: serverPresigned
      ? `keeperFundingTx has ${sig.filled}/${sig.total} signature slots already filled by the server. A client calling web3.js tx.sign([kp]) discards these -> broken transfer. Confirms DB-04.`
      : `keeperFundingTx has 0 filled slots (${sig.total} total); clobber risk not demonstrated on this tx.`,
    proposedFix:
      'Document the addSignature pattern (sign tx.message.serialize(), then tx.addSignature(pubkey, sig)) and explicitly warn against .sign() on prepared txs. See DB-04 for the code block.',
    reproducible: true,
    agenticRelevance:
      'An agent handed a v0 tx + keypair writes tx.sign([kp]) by default; with pre-signed slots present that silently destroys the keeper co-signature.',
  };
};

// SC-07 — Expiry/resume null-field merge: after a prepare, re-preparing with a new
// Idempotency-Key must return a coherent set of preparedTxs (null = already confirmed),
// never error out or duplicate the funding tx. Probes the documented resume flow.
export const expiryResumeMerge: Scenario = async ({ client }) => {
  const created = await client.createTransfer(sample());
  const id = idOf(created.body);
  if (!id) return skip('SC-07', 'expiry/resume merge', 'create did not return an id');
  const first = await client.prepare(id, uuid());
  const second = await client.prepare(id, uuid()); // fresh key: documented resume path

  const p1 = (first.body as { preparedTxs?: unknown })?.preparedTxs;
  const p2 = (second.body as { preparedTxs?: unknown })?.preparedTxs;
  const coherent = second.status < 400 && p2 !== undefined && p2 !== null;
  return {
    id: 'SC-07',
    title: 'Re-prepare (resume) returns a coherent preparedTxs set',
    severity: coherent ? 'Low' : 'High',
    area: 'Expiry / resume',
    hypothesis:
      'Re-calling /prepare with a new Idempotency-Key must return preparedTxs (with null for already-confirmed groups), not an error or a divergent second funding tx.',
    observed: coherent
      ? `Resume returned a preparedTxs object (${first.status} then ${second.status}); inspect out/exchanges.json to confirm already-confirmed groups are null, not re-issued.`
      : `Resume path degraded: second /prepare returned ${second.status} ${second.errorCode ?? ''} with preparedTxs=${JSON.stringify(p2)}. An interrupted agent cannot recover as documented.`,
    proposedFix:
      'Guarantee the resume contract: /prepare is safe to re-call; return null for confirmed groups and never re-issue a second keeperFundingTx for the same transfer. Document the exact null-field semantics.',
    reproducible: true,
    agenticRelevance:
      'Agents crash/retry mid-flow constantly (rate limits, restarts). A resume path that errors or re-funds strands funds or double-funds.',
  };
};

export const dynamicScenarios: Scenario[] = [
  missingIdempotencyKey,
  conflictingIdempotentReplay,
  outOfOrderConfirm,
  boundaryValidation,
  duplicateExternalId,
  partialSignatureExposure,
  expiryResumeMerge,
];

// --- helpers ---
let _sample: CreateTransferBody | null = null;
export function setSample(s: CreateTransferBody) {
  _sample = s;
}
function sample(): CreateTransferBody {
  if (!_sample) throw new Error('sampleTransfer not set — configure it in run.ts from env');
  return { ..._sample };
}
function idOf(body: unknown): string | undefined {
  if (body && typeof body === 'object' && 'id' in (body as Record<string, unknown>)) {
    return String((body as Record<string, unknown>).id);
  }
  return undefined;
}
// Decode a base64 Solana transaction (legacy or v0) and count how many of its
// signature slots are non-zero (i.e. already signed). Solana wire format begins
// with a compact-u16 count followed by that many 64-byte Ed25519 signatures; an
// all-zero 64-byte block is an empty slot. This needs no web3.js and no network.
export function inspectV0Signatures(base64: string): { total: number; filled: number } {
  const buf = Buffer.from(base64, 'base64');
  const { value: count, bytesRead } = readCompactU16(buf, 0);
  let filled = 0;
  let offset = bytesRead;
  for (let i = 0; i < count; i++) {
    const slot = buf.subarray(offset, offset + 64);
    if (slot.length === 64 && !slot.every((b) => b === 0)) filled++;
    offset += 64;
  }
  return { total: count, filled };
}

function readCompactU16(buf: Buffer, start: number): { value: number; bytesRead: number } {
  let value = 0;
  let shift = 0;
  let offset = start;
  for (;;) {
    const byte = buf[offset] ?? 0;
    value |= (byte & 0x7f) << shift;
    offset++;
    if ((byte & 0x80) === 0) break;
    shift += 7;
  }
  return { value, bytesRead: offset - start };
}

function skip(id: string, area: string, why: string): FindingCandidate {
  return {
    id,
    title: `(skipped) ${area}`,
    severity: 'Low',
    area,
    hypothesis: '',
    observed: `Skipped: ${why}`,
    proposedFix: '',
    reproducible: false,
    agenticRelevance: '',
  };
}
