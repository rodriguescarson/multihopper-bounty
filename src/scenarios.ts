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

export const dynamicScenarios: Scenario[] = [
  missingIdempotencyKey,
  conflictingIdempotentReplay,
  outOfOrderConfirm,
  boundaryValidation,
  duplicateExternalId,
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
