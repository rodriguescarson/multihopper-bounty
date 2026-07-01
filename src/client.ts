// Typed MultiHopper API client for the bounty harness.
// API surface per https://dev-docs.multihopper.com/guides/agentic-integration (read 2026-07-02).
//
// Devnet base is configured via env: set MH_BASE_URL to the devnet host from the
// developer dashboard (the agentic guide documents the prod host — see FINDINGS
// doc-blocker DB-01). Key format is `mh_test_...` for devnet.

export interface MhClientOptions {
  baseUrl: string;
  apiKey: string;
  /** Called with every request/response pair for evidence capture. */
  onExchange?: (record: ExchangeRecord) => void;
}

export interface ExchangeRecord {
  method: string;
  path: string;
  requestHeaders: Record<string, string>;
  requestBody: unknown;
  status: number;
  responseBody: unknown;
  errorCode?: string;
  at: string; // ISO timestamp, stamped by caller
}

export interface CreateTransferBody {
  tokenMint: string;
  amountRaw: string;
  amountTokens: number;
  sourceOwner: string;
  recipientWallet: string;
  hops: number; // 3-10
  arrivalSeconds: number;
  tokenDecimals?: number;
  tokenSymbol?: string;
  tokenPriceUsd?: number;
  externalId?: string;
}

export interface PreparedTxs {
  keeperFundingTx: string | null;
  routeInitTxs: Array<{ base64: string }> | null;
  orchestratorInitTx: string | null;
  sessionInitTxs: string[] | null;
  recentBlockhash: string;
  lastValidBlockHeight: number;
}

export interface ConfirmBroadcastBody {
  routeInitSignatures?: string[];
  keeperFundingSignature?: string;
  orchestratorInitSignature?: string;
  sessionInitSignatures?: string[];
}

export interface MhResponse<T> {
  status: number;
  ok: boolean;
  body: T;
  errorCode?: string;
}

const uuid = (): string =>
  // Node 24 has crypto.randomUUID globally.
  (globalThis.crypto as Crypto).randomUUID();

export class MultiHopperClient {
  constructor(private readonly opts: MhClientOptions) {}

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    extraHeaders: Record<string, string> = {},
  ): Promise<MhResponse<T>> {
    const headers: Record<string, string> = {
      'x-api-key': this.opts.apiKey,
      ...extraHeaders,
    };
    if (body !== undefined) headers['content-type'] = 'application/json';

    const res = await fetch(`${this.opts.baseUrl}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });

    let parsed: unknown = null;
    const text = await res.text();
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = text;
    }

    const errorCode =
      parsed && typeof parsed === 'object' && 'code' in (parsed as Record<string, unknown>)
        ? String((parsed as Record<string, unknown>).code)
        : undefined;

    this.opts.onExchange?.({
      method,
      path,
      requestHeaders: redactKey(headers),
      requestBody: body ?? null,
      status: res.status,
      responseBody: parsed,
      errorCode,
      at: new Date().toISOString(),
    });

    return { status: res.status, ok: res.ok, body: parsed as T, errorCode };
  }

  createTransfer(body: CreateTransferBody, idempotencyKey = uuid()) {
    return this.request<{ id: string; status: string }>('POST', '/transfers', body, {
      'Idempotency-Key': idempotencyKey,
    });
  }

  /** Raw variant so scenarios can deliberately omit/corrupt the Idempotency-Key. */
  createTransferRaw(body: CreateTransferBody, idempotencyKey?: string) {
    const extra: Record<string, string> =
      idempotencyKey === undefined ? {} : { 'Idempotency-Key': idempotencyKey };
    return this.request<{ id: string; status: string }>('POST', '/transfers', body, extra);
  }

  prepare(id: string, idempotencyKey = uuid()) {
    return this.request<{ transfer: unknown; preparedTxs: PreparedTxs }>(
      'POST',
      `/transfers/${id}/prepare`,
      {},
      { 'Idempotency-Key': idempotencyKey },
    );
  }

  confirmBroadcast(id: string, body: ConfirmBroadcastBody, idempotencyKey = uuid()) {
    return this.request<unknown>('POST', `/transfers/${id}/confirm-broadcast`, body, {
      'Idempotency-Key': idempotencyKey,
    });
  }

  getTransfer(id: string) {
    return this.request<{
      status: string;
      phase?: string;
      progress?: { hopsCompleted: number; hopsTotal: number };
      lastError?: unknown;
      recovery?: unknown;
    }>('GET', `/transfers/${id}`);
  }
}

function redactKey(headers: Record<string, string>): Record<string, string> {
  const copy = { ...headers };
  if (copy['x-api-key']) copy['x-api-key'] = copy['x-api-key'].slice(0, 8) + '…(redacted)';
  return copy;
}

export { uuid };
