import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import {
  authorizationUrl, createAccountClient, isOpaqueValue, randomValue, SessionRejected, type AccountUser,
} from '../integrations/open-house-auth.js';
import { accountStore, type StoredAccount } from '../storage/open-house-session.js';

const LOGIN_TTL_MS = 10 * 60_000;
const RECHECK_MS = 60_000;
const CALLBACK = '/open-house/callback';

type AccountError = 'login_expired' | 'login_failed' | 'session_expired' | 'session_unavailable';
type Session = StoredAccount & { user?: AccountUser; checkedAt?: number };
type Login = {
  state: string;
  verifier: string;
  deadline: number;
  abort: AbortController;
  claimed: boolean;
  stop: (force: boolean) => void;
};

export class AccountRequestError extends Error {
  constructor(public readonly status: number, public readonly code: string) {
    super(code);
  }
}

function reply(res: ServerResponse, status: number): void {
  res.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
    'x-content-type-options': 'nosniff',
    connection: 'close',
  });
  res.end(status === 200 ? 'openhouse 登录成功，可以关闭此窗口。' : '登录未完成，请返回 openhouse 重试。');
}

function readCode(req: IncomingMessage, port: number, state: string): string | null {
  if (req.method !== 'GET' || req.headers.host !== '127.0.0.1:' + port ||
    !req.url?.startsWith(CALLBACK + '?') || req.url.includes('#') || req.url.length > 512) return null;
  const query = new URLSearchParams(req.url.slice(CALLBACK.length + 1));
  const received = query.get('state');
  const code = query.get('code');
  if (query.size !== 2 || !isOpaqueValue(received) || !isOpaqueValue(code) ||
    !timingSafeEqual(Buffer.from(state), Buffer.from(received))) return null;
  return code;
}

/** One local account per openhouse instance. The browser never receives a bearer token. */
export function createOpenHouseAuth(
  dataDir: string,
  { request = fetch, now = Date.now }: { request?: typeof fetch; now?: () => number } = {},
) {
  const store = accountStore(dataDir);
  const client = createAccountClient(request);
  const lifetime = new AbortController();
  let session: Session | null | undefined;
  let pending: Login | null = null;
  let error: AccountError | undefined;
  let refresh: { owner: Session; promise: Promise<void> } | undefined;

  function current(): Session | null {
    if (lifetime.signal.aborted) throw new AccountRequestError(503, 'session_unavailable');
    if (session === undefined) session = store.load();
    if (session && session.expiresAt <= now()) invalidate();
    return session;
  }

  function invalidate() {
    store.clear();
    session = null;
    error = 'session_expired';
  }

  function finish(attempt: Login, problem?: AccountError, force = false) {
    if (pending !== attempt) return;
    pending = null;
    error = problem;
    attempt.abort.abort();
    attempt.stop(force);
  }

  async function callback(req: IncomingMessage, res: ServerResponse, attempt: Login, port: number) {
    if (pending !== attempt || attempt.claimed) return reply(res, 410);
    if (now() >= attempt.deadline) {
      reply(res, 410);
      finish(attempt, 'login_expired');
      return;
    }
    const code = readCode(req, port, attempt.state);
    if (!code) return reply(res, 400);
    // Claim before the first await. A second browser hit cannot exchange the same code.
    attempt.claimed = true;
    try {
      const result = await client.exchange(code, attempt.verifier, attempt.abort.signal);
      if (pending !== attempt) return;
      if (now() >= attempt.deadline || result.expiresAt <= now()) {
        reply(res, 410);
        finish(attempt, 'login_expired');
        return;
      }
      const next = { ...result, revision: randomValue(), checkedAt: now() };
      store.save(next);
      session = next;
      reply(res, 200);
      finish(attempt);
    } catch {
      if (pending !== attempt) return;
      reply(res, 502);
      finish(attempt, 'login_failed');
    }
  }

  async function login() {
    if (current()) throw new AccountRequestError(409, 'already_authenticated');
    if (pending) throw new AccountRequestError(409, 'login_pending');
    error = undefined;
    let port = 0;
    const listener = createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, (req, res) => {
      void callback(req, res, attempt, port);
    });
    const timer = setTimeout(() => finish(attempt, 'login_expired', true), LOGIN_TTL_MS).unref();
    const attempt: Login = {
      state: randomValue(), verifier: randomValue(), deadline: now() + LOGIN_TTL_MS,
      claimed: false, abort: new AbortController(),
      stop(force) {
        clearTimeout(timer);
        if (listener.listening) listener.close();
        if (force) listener.closeAllConnections();
      },
    };
    pending = attempt;
    try {
      listener.listen(0, '127.0.0.1');
      await once(listener, 'listening');
      const address = listener.address();
      if (!address || typeof address === 'string' || pending !== attempt) {
        attempt.stop(true);
        throw new Error('login_canceled');
      }
      listener.on('error', () => finish(attempt, 'login_failed', true));
      port = address.port;
      return { url: authorizationUrl(attempt.state, attempt.verifier, port) };
    } catch {
      finish(attempt, 'login_failed', true);
      throw new AccountRequestError(503, 'login_failed');
    }
  }

  async function validate(owner: Session) {
    try {
      const result = await client.me(owner.token, lifetime.signal);
      if (session !== owner || lifetime.signal.aborted) return;
      if (result.expiresAt <= now() || (owner.user && owner.user.id !== result.user.id)) {
        invalidate();
        return;
      }
      const expiresAt = Math.min(owner.expiresAt, result.expiresAt);
      if (owner.expiresAt !== expiresAt) store.save({ ...owner, expiresAt });
      Object.assign(owner, result, { checkedAt: now(), expiresAt });
      error = undefined;
    } catch (cause) {
      if (session !== owner || lifetime.signal.aborted) return;
      if (cause instanceof SessionRejected) {
        invalidate();
        return;
      }
      delete owner.user;
      // The next retry must contact the server. Cache successful checks only.
      delete owner.checkedAt;
      error = 'session_unavailable';
    }
  }

  async function status() {
    const owner = current();
    if (pending && now() >= pending.deadline) finish(pending, 'login_expired', true);
    if (owner && (owner.checkedAt === undefined || now() - owner.checkedAt >= RECHECK_MS)) {
      if (refresh?.owner !== owner) {
        refresh = { owner, promise: validate(owner).finally(() => {
          if (refresh?.owner === owner) refresh = undefined;
        }) };
      }
      await refresh.promise;
    }
    const account = current();
    return {
      user: account?.user ?? null,
      revision: account?.revision ?? null,
      pending: pending !== null,
      ...(error ? { error } : {}),
    };
  }

  async function logout(revision: string) {
    const owner = current();
    if (!owner || owner.revision !== revision) throw new AccountRequestError(409, 'revision_mismatch');
    // Retire local ownership first. Neither a late /me nor a failed network call
    // can restore this account or clear a newer login.
    store.clear();
    session = null;
    error = undefined;
    try {
      await client.logout(owner.token, lifetime.signal);
    } catch (cause) {
      if (!(cause instanceof SessionRejected)) throw new AccountRequestError(502, 'logout_unavailable');
    }
  }

  function cancel() {
    if (pending) finish(pending, undefined, true);
  }

  return { status, login, cancel, logout, close() { lifetime.abort(); cancel(); } };
}
