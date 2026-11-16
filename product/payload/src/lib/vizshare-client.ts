import type { SharePayload, VizShareBridge } from './contract';

/**
 * Thin client for the VClaw desktop broker.
 *
 * The renderer never holds a token: the desktop app injects
 * `window.__vizshare = {port, cap}` into this page and every request carries
 * the opaque capability as `X-Vizshare-Cap`. Without the injection (plain
 * `npm run dev` in a browser) sharing is unavailable and the UI disables it.
 */

/** The share form adds the pseudonymous display handle and guardian receipt to the core payload. */
export type SubmitPayload = SharePayload & { handle?: string; consentReceipt?: string };

export interface AuthStatus {
  signedIn: boolean;
  user: { sub: string; email?: string; name?: string; groups?: string[] } | null;
  expiresAt: number | null;
}

export interface SubmitResult {
  id: string;
  state: string;
  url?: string;
}

export type VizStatus =
  | 'draft'
  | 'submitted'
  | 'recommended'
  | 'approved'
  | 'published'
  | 'rejected'
  | 'withdrawn';

export interface VizShowSummary {
  id: string;
  title: string;
  status: VizStatus | string;
  updatedAt?: string;
  note?: string;
}

/** Failure carrying the broker's machine code, so the UI can branch on it. */
export class VizShareError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 0) {
    super(message);
    this.name = 'VizShareError';
    this.code = code;
    this.status = status;
  }
}

/** Failures that mean "try again later" rather than "fix the form". */
export function isRetryable(error: unknown): boolean {
  if (!(error instanceof VizShareError)) return true;
  return error.code === 'network' || error.code === 'upstream' || error.code === 'rate_limited' || error.status >= 500;
}

function readBridge(): VizShareBridge | null {
  const raw = (window as Window & { __vizshare?: unknown }).__vizshare;
  if (typeof raw !== 'object' || raw === null) return null;
  const { port, cap } = raw as Record<string, unknown>;
  if (typeof port !== 'number' || !Number.isInteger(port) || port <= 0 || port > 65535) return null;
  if (typeof cap !== 'string' || cap.length === 0) return null;
  return { port, cap };
}

/** True only when the desktop broker has injected a usable bridge. */
export function isShareAvailable(): boolean {
  return readBridge() !== null;
}

function requireBridge(): VizShareBridge {
  const bridge = readBridge();
  if (!bridge) {
    throw new VizShareError('no_broker', 'Sharing needs the VClaw desktop app.');
  }
  return bridge;
}

const STATUS_CODES: Record<number, string> = {
  400: 'invalid_request',
  401: 'reauth_required',
  403: 'not_member',
  409: 'conflict',
  413: 'too_large',
  422: 'invalid_request',
  429: 'rate_limited',
  502: 'upstream',
};

const ERROR_MESSAGES: Record<string, string> = {
  reauth_required: 'Sign in again to finish.',
  not_member: 'This account is not in the vcc segment, so it cannot publish.',
  duplicate: 'This exact Viz is already submitted.',
  conflict: 'This Viz conflicts with an existing submission.',
  forbidden_segment: 'This account is not allowed to publish under this segment.',
  invalid_request: 'The share service rejected some of these details.',
  rate_limited: 'Too many requests. Try again in a minute.',
  too_large: 'The poster is too large to upload.',
  upstream: 'The registry is unavailable. The submission can be retried.',
};

/** Accept both the documented `{error:{code,message}}` and `{error:"code"}`. */
function codeFromBody(body: unknown, status: number): { code: string; message: string } {
  const fallback = STATUS_CODES[status] ?? (status >= 500 ? 'upstream' : 'request_failed');
  if (typeof body === 'object' && body !== null) {
    const error = (body as Record<string, unknown>).error;
    if (typeof error === 'string' && error.length > 0) {
      const code = /^[a-z][a-z0-9_]*$/.test(error) ? error : fallback;
      return {
        code,
        message: ERROR_MESSAGES[code] ?? `The share service reported: ${error.replace(/_/g, ' ')}.`,
      };
    }
    if (typeof error === 'object' && error !== null) {
      const { code, message } = error as Record<string, unknown>;
      const resolved = typeof code === 'string' && code.length > 0 ? code : fallback;
      return {
        code: resolved,
        message:
          typeof message === 'string' && message.length > 0
            ? message
            : (ERROR_MESSAGES[resolved] ?? 'The share service rejected the request.'),
      };
    }
  }
  return { code: fallback, message: ERROR_MESSAGES[fallback] ?? `The share service returned HTTP ${status}.` };
}

async function request<T>(
  path: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<T> {
  const { port, cap } = requireBridge();
  const headers: Record<string, string> = {
    ...init.headers,
    'X-Vizshare-Cap': cap,
  };
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';

  let response: Response;
  try {
    response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: init.method ?? 'GET',
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      // The capability header is the entire auth story; cookies are neither sent nor wanted.
      credentials: 'omit',
      cache: 'no-store',
    });
  } catch {
    throw new VizShareError('network', 'Could not reach the VClaw desktop app.');
  }

  const text = await response.text();
  let body: unknown = null;
  if (text.length > 0) {
    try {
      body = JSON.parse(text);
    } catch {
      if (response.ok) throw new VizShareError('bad_response', 'The share service returned malformed JSON.', response.status);
    }
  }

  if (!response.ok) {
    const { code, message } = codeFromBody(body, response.status);
    throw new VizShareError(code, message, response.status);
  }
  return body as T;
}

function normaliseAuth(body: unknown): AuthStatus {
  const raw = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  const user = (typeof raw.user === 'object' && raw.user !== null ? raw.user : null) as AuthStatus['user'];
  return {
    signedIn: raw.signedIn === true,
    user,
    expiresAt: typeof raw.expiresAt === 'number' ? raw.expiresAt : null,
  };
}

/** Sign-in state for the sheet; never throws for an unknown shape, only for transport errors. */
export async function authStatus(): Promise<AuthStatus> {
  return normaliseAuth(await request<unknown>('/v1/auth/status'));
}

const SIGN_IN_POLL_MS = 1500;
const SIGN_IN_TIMEOUT_MS = 180_000;

/**
 * Starts the OIDC dance in the system browser and polls until the broker sees
 * the token. Resolves with the signed-in status; rejects on timeout.
 */
export async function signIn(): Promise<AuthStatus> {
  await request<unknown>('/v1/auth/sign-in', { method: 'POST' });
  const deadline = Date.now() + SIGN_IN_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await new Promise<void>((resolve) => setTimeout(resolve, SIGN_IN_POLL_MS));
    const status = await authStatus();
    if (status.signedIn) return status;
  }
  throw new VizShareError('sign_in_timeout', 'Sign-in did not finish. Try again from the desktop app.');
}

/** Posts a draft and submits it; the broker owns the registry call and the poster bytes. */
export async function submit(payload: SubmitPayload): Promise<SubmitResult> {
  const { poster, consentReceipt, ...rest } = payload;
  const body = await request<unknown>('/v1/submit', {
    method: 'POST',
    headers:
      consentReceipt === undefined || consentReceipt === ''
        ? undefined
        : { 'X-Consent-Receipt': consentReceipt },
    body: { ...rest, poster: { dataUrl: poster } },
  });
  const raw = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  if (typeof raw.id !== 'string' || raw.id.length === 0) {
    throw new VizShareError('bad_response', 'The share service accepted the request without an id.');
  }
  return {
    id: raw.id,
    state: typeof raw.state === 'string' ? raw.state : 'submitted',
    url: typeof raw.url === 'string' ? raw.url : undefined,
  };
}

function normaliseShow(value: unknown): VizShowSummary | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  const id = typeof raw.id === 'string' ? raw.id : null;
  if (!id) return null;
  const status = typeof raw.status === 'string' ? raw.status : typeof raw.state === 'string' ? raw.state : 'submitted';
  return {
    id,
    title: typeof raw.title === 'string' ? raw.title : '(untitled)',
    status,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : undefined,
    note: typeof raw.note === 'string' ? raw.note : typeof raw.reason === 'string' ? raw.reason : undefined,
  };
}

/** The author's own records with their current status; read back, never assumed. */
export async function mine(): Promise<VizShowSummary[]> {
  const body = await request<unknown>('/v1/mine');
  const list =
    Array.isArray(body)
      ? body
      : typeof body === 'object' && body !== null && Array.isArray((body as Record<string, unknown>).shows)
        ? ((body as Record<string, unknown>).shows as unknown[])
        : [];
  return list.map(normaliseShow).filter((show): show is VizShowSummary => show !== null);
}
