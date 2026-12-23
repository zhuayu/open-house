import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerOpenHouseAuthRoutes } from '../../src/routes/open-house-auth.js';
import { createOpenHouseAuth } from '../../src/services/open-house-auth.js';

const base = 'https://api-pm.zakesi.com/open-house/auth/';
const code = Buffer.alloc(32, 1).toString('base64url');
const token = Buffer.alloc(32, 2).toString('base64url');
const user = { id: 'fixture', name: 'Test Account', email: 'fixture@example.invalid' };
const empty = { user: null, revision: null, pending: false };
const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const release of cleanup.splice(0).reverse()) release();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'open-house-account-'));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, 'data');
  mkdirSync(data);
  const sessionFile = join(data, 'open-house-auth', 'session.json');
  let time = 2_000_000_000_000;
  const expiresAt = time + 3_600_000;
  // The only real sockets in this suite are ephemeral local HTTP listeners.
  const remote = vi.fn<typeof fetch>(async (url) => {
    if (url === base + 'exchange') return Response.json({ token, user: { ...user, secret: 'discard' }, expiresAt });
    if (url === base + 'me') return Response.json({ user, expiresAt });
    if (url === base + 'logout') return Response.json({ ok: true });
    throw new Error('unexpected request');
  });
  function open() {
    const account = createOpenHouseAuth(data, { request: remote, now: () => time });
    cleanup.push(() => account.close());
    return account;
  }
  return { account: open(), open, remote, sessionFile, root, expiresAt, advance(ms: number) { time += ms; } };
}

function activation(url: string) {
  const parsed = new URL(url);
  expect(url.startsWith(base + '#')).toBe(true);
  const params = new URLSearchParams(parsed.hash.slice(1));
  expect([...params.keys()]).toEqual(['state', 'challenge', 'port']);
  const state = params.get('state')!;
  const challenge = params.get('challenge')!;
  const port = Number(params.get('port'));
  expect(Buffer.from(state, 'base64url')).toHaveLength(32);
  expect(Buffer.from(challenge, 'base64url')).toHaveLength(32);
  expect(port).toBeGreaterThan(0);
  const callback = 'http://127.0.0.1:' + port + '/open-house/callback?code=' + code + '&state=' + state;
  return { state, challenge, callback };
}

async function api(account: ReturnType<typeof createOpenHouseAuth>) {
  const app = express();
  app.use(express.json());
  const resolvedPortRef = { current: 0 };
  registerOpenHouseAuthRoutes(app, { account, resolvedPortRef });
  const listener = app.listen(0, '127.0.0.1');
  cleanup.push(() => { listener.close(); listener.closeAllConnections(); });
  await once(listener, 'listening');
  const address = listener.address();
  if (!address || typeof address === 'string') throw new Error('missing loopback port');
  resolvedPortRef.current = address.port;
  const origin = 'http://127.0.0.1:' + address.port;
  const path = origin + '/api/open-house/auth/';
  return {
    path,
    post: (action: string, body = {}, headers: Record<string, string> = {}) => fetch(path + action, {
      method: 'POST', body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', origin, ...headers },
    }),
  };
}

describe('Open House independent login', () => {
  it('uses a single verifier, restores via /me and rejects stale logout revisions', async () => {
    const f = fixture();
    const routes = await api(f.account);
    expect(await (await fetch(routes.path + 'status')).json()).toEqual(empty);
    const signIn = await routes.post('login');
    expect(signIn.headers.get('cache-control')).toBe('no-store');
    const { callback, challenge, state } = activation((await signIn.json() as { url: string }).url);
    expect(await f.account.status()).toEqual({ ...empty, pending: true });
    expect((await routes.post('login')).status).toBe(409);
    expect(f.remote).not.toHaveBeenCalled();
    const reply = await fetch(callback);
    expect(reply.status).toBe(200);
    expect(reply.headers.get('referrer-policy')).toBe('no-referrer');
    expect(await reply.text()).not.toContain(code);
    const [url, init] = f.remote.mock.calls[0]!;
    expect(url).toBe(base + 'exchange');
    expect(init).toMatchObject({ method: 'POST', redirect: 'error', credentials: 'omit' });
    const payload = JSON.parse(String(init?.body));
    expect(payload).toEqual({ code, verifier: expect.any(String) });
    expect(payload.verifier).not.toBe(state);
    expect(Buffer.from(payload.verifier, 'base64url')).toHaveLength(32);
    expect(createHash('sha256').update(payload.verifier).digest('base64url')).toBe(challenge);
    const { revision } = await f.account.status();
    expect(revision).toEqual(expect.any(String));
    expect(await f.account.status()).toEqual({ user, revision, pending: false });
    expect(await (await fetch(routes.path + 'status')).json()).toEqual({
      user: { name: user.name }, revision, pending: false,
    });
    expect(statSync(f.sessionFile).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(f.sessionFile, 'utf8'))).toEqual({ token, revision, expiresAt: f.expiresAt });
    expect((await routes.post('logout', { revision: 'stale' })).status).toBe(409);
    expect(f.remote).toHaveBeenCalledTimes(1);

    f.account.close();
    const reopened = f.open();
    const [one, two] = await Promise.all([reopened.status(), reopened.status()]);
    expect([one, two]).toEqual(Array(2).fill({ user, revision, pending: false }));
    expect(f.remote).toHaveBeenCalledTimes(2);
    expect(f.remote).toHaveBeenLastCalledWith(base + 'me', expect.objectContaining({
      method: 'GET', redirect: 'error', headers: { authorization: 'Bearer ' + token },
    }));
    const afterRestart = await api(reopened);
    expect(await (await afterRestart.post('logout', { revision })).json()).toEqual({ ok: true });
    expect(f.remote).toHaveBeenLastCalledWith(base + 'logout', expect.objectContaining({
      method: 'POST', redirect: 'error', headers: { authorization: 'Bearer ' + token },
    }));
    expect(existsSync(f.sessionFile)).toBe(false);
    expect(await reopened.status()).toEqual(empty);
  });

  it('rejects cross-origin API requests, foreign callback hosts, duplicate fields and invalid state', async () => {
    const f = fixture();
    const routes = await api(f.account);
    expect((await routes.post('login', {}, { origin: 'https://example.invalid' })).status).toBe(403);
    expect((await routes.post('login', {}, { 'content-type': 'text/plain' })).status).toBe(400);
    expect((await routes.post('login', { target: 'https://example.invalid' })).status).toBe(400);
    const { callback, state } = activation((await f.account.login()).url);
    const badHost = await new Promise<number | undefined>((resolve, reject) => {
      httpRequest(callback, { headers: { host: 'example.invalid' } }, res => {
        res.resume();
        resolve(res.statusCode);
      }).once('error', reject).end();
    });
    expect(badHost).toBe(400);
    for (const bad of [callback.replace(state, token), callback + '&state=' + state,
      callback.replace(code, 'invalid'), callback.replace('/callback', '/elsewhere')]) {
      expect((await fetch(bad)).status).toBe(400);
    }
    expect(f.remote).not.toHaveBeenCalled();
    expect(await (await routes.post('cancel')).json()).toEqual({ ok: true });
    expect(await f.account.status()).toEqual(empty);
    await expect(fetch(callback)).rejects.toThrow();
  });

  it('expires pending attempts, removes expired sessions, and refuses listener reuse on shutdown', async () => {
    const f = fixture();
    const { callback } = activation((await f.account.login()).url);
    f.advance(600_000);
    expect((await fetch(callback)).status).toBe(410);
    expect(await f.account.status()).toEqual({ ...empty, error: 'login_expired' });
    expect(f.remote).not.toHaveBeenCalled();
    await fetch(activation((await f.account.login()).url).callback);
    f.advance(3_600_000);
    expect(await f.account.status()).toEqual({ ...empty, error: 'session_expired' });
    expect(existsSync(f.sessionFile)).toBe(false);
    const pending = activation((await f.account.login()).url);
    f.account.close();
    await expect(fetch(pending.callback)).rejects.toThrow();
  });

  it('claims a code once and discards an in-flight response after cancellation', async () => {
    const f = fixture();
    const { callback } = activation((await f.account.login()).url);
    const entered = deferred<void>();
    const exchange = deferred<Response>();
    f.remote.mockImplementationOnce(async () => { entered.resolve(); return exchange.promise; });
    const first = fetch(callback).catch(() => null);
    await entered.promise;
    expect((await fetch(callback)).status).toBe(410);
    expect(f.remote).toHaveBeenCalledTimes(1);
    f.account.cancel();
    expect(f.remote.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    exchange.resolve(Response.json({ token, user, expiresAt: f.expiresAt }));
    await first;
    expect(existsSync(f.sessionFile)).toBe(false);
    expect(await f.account.status()).toEqual(empty);
  });

  it('never echoes bad upstream data and drops a revoked session on /me', async () => {
    const f = fixture();
    for (const bad of [
      Response.json({ user, token: 'short', expiresAt: f.expiresAt }),
      Response.redirect('https://example.invalid/', 302),
      new Response('sensitive failure body', { status: 500 }),
    ]) {
      f.remote.mockResolvedValueOnce(bad);
      const { callback } = activation((await f.account.login()).url);
      expect((await fetch(callback)).status).toBe(502);
      expect(await f.account.status()).toEqual({ ...empty, error: 'login_failed' });
      expect(existsSync(f.sessionFile)).toBe(false);
    }
    await fetch(activation((await f.account.login()).url).callback);
    f.advance(60_000);
    f.remote.mockResolvedValueOnce(new Response(null, { status: 401 }));
    expect(await f.account.status()).toEqual({ ...empty, error: 'session_expired' });
    expect(existsSync(f.sessionFile)).toBe(false);
  });

  it('a late validation cannot revive a logged-out session, even on revocation failure', async () => {
    const f = fixture();
    await fetch(activation((await f.account.login()).url).callback);
    const { revision } = await f.account.status();
    f.advance(60_000);
    const validating = deferred<Response>();
    f.remote.mockReturnValueOnce(validating.promise).mockRejectedValueOnce(new Error('synthetic network error'));
    const late = f.account.status();
    await expect(f.account.logout(revision!)).rejects.toMatchObject({ code: 'logout_unavailable' });
    validating.resolve(Response.json({ user, expiresAt: f.expiresAt }));
    expect(await late).toEqual(empty);
    expect(existsSync(f.sessionFile)).toBe(false);
  });

  it('retries a transient failure immediately without losing the stored session', async () => {
    const f = fixture();
    await fetch(activation((await f.account.login()).url).callback);
    const signed = await f.account.status();
    f.advance(60_000);
    f.remote.mockRejectedValueOnce(new Error('synthetic network error'));
    expect(await f.account.status()).toEqual({ ...signed, user: null, error: 'session_unavailable' });
    expect(existsSync(f.sessionFile)).toBe(true);
    expect(await f.account.status()).toEqual(signed);
    expect(f.remote).toHaveBeenCalledTimes(3);
  });

  it('does not follow a symlinked session directory', async () => {
    const f = fixture();
    symlinkSync(f.root, join(f.root, 'data', 'open-house-auth'));
    const routes = await api(f.account);
    const reply = await fetch(routes.path + 'status');
    expect(reply.status).toBe(503);
    expect(await reply.json()).toEqual({ error: 'session_unavailable' });
    expect(f.remote).not.toHaveBeenCalled();
  });
});
