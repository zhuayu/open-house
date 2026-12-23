import { createHash, randomBytes } from 'node:crypto';

const AUTH_BASE = 'https://api-pm.zakesi.com/open-house/auth/';
const MAX_RESPONSE_BYTES = 16 * 1024;

export type AccountUser = { id: string; name: string; email?: string };

export function randomValue(): string {
  return randomBytes(32).toString('base64url');
}

export function isOpaqueValue(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value)
    && Buffer.from(value, 'base64url').toString('base64url') === value;
}

export function authorizationUrl(state: string, verifier: string, port: number): string {
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return AUTH_BASE + '#' + new URLSearchParams({ state, challenge, port: String(port) }).toString();
}

export class SessionRejected extends Error {}

function text(value: unknown, limit: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > limit || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error('invalid_identity');
  }
  return value.trim();
}

function identity(payload: Record<string, unknown>) {
  const { user, expiresAt } = payload;
  if (typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt)
    || !user || typeof user !== 'object') throw new Error('invalid_identity');
  const { id, name, email } = user as Record<string, unknown>;
  const account: AccountUser = {
    id: text(id, 256),
    name: text(name, 256),
    ...(email != null ? { email: text(email, 320) } : {}),
  };
  return { user: account, expiresAt };
}

/** Only these three first-party operations may carry an authorization code or token. */
export function createAccountClient(request: typeof fetch = fetch) {
  async function call(operation: 'exchange' | 'me' | 'logout', signal: AbortSignal, init: RequestInit) {
    const response = await request(AUTH_BASE + operation, {
      ...init,
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => {});
      if (response.status === 401 || response.status === 403) throw new SessionRejected();
      throw new Error('account_unavailable');
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const part of response.body) {
      size += part.byteLength;
      if (size > MAX_RESPONSE_BYTES) throw new Error('invalid_identity');
      chunks.push(Buffer.from(part));
    }
    const data: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!data || typeof data !== 'object') throw new Error('invalid_identity');
    return data as Record<string, unknown>;
  }
  return {
    async exchange(code: string, verifier: string, signal: AbortSignal) {
      const data = await call('exchange', signal, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code, verifier }),
      });
      if (!isOpaqueValue(data.token)) throw new Error('invalid_identity');
      return { ...identity(data), token: data.token };
    },
    async me(token: string, signal: AbortSignal) {
      return identity(await call('me', signal, {
        method: 'GET', headers: { authorization: 'Bearer ' + token },
      }));
    },
    async logout(token: string, signal: AbortSignal) {
      const data = await call('logout', signal, {
        method: 'POST', headers: { authorization: 'Bearer ' + token },
      });
      if (data.ok !== true) throw new Error('logout_unavailable');
    },
  };
}
