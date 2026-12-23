import type { Express, Request, RequestHandler } from 'express';
import { isLocalSameOrigin } from '../origin-validation.js';
import { AccountRequestError, type createOpenHouseAuth } from '../services/open-house-auth.js';

interface RegisterAccountRoutesDeps {
  account: ReturnType<typeof createOpenHouseAuth>;
  resolvedPortRef: { readonly current: number };
}

function acceptsRequest(req: Request, port: number): boolean {
  const peer = req.socket.remoteAddress;
  const host = req.headers.host;
  if (peer !== '127.0.0.1' && peer !== '::1' && peer !== '::ffff:127.0.0.1') return false;
  if (host !== '127.0.0.1:' + port && host !== 'localhost:' + port && host !== '[::1]:' + port) return false;
  const site = req.get('Sec-Fetch-Site');
  if (site && site !== 'same-origin') return false;
  // The Web sidecar normalizes same-origin requests to the daemon's own Host
  // and Origin. A separate browser origin must not inherit local privileges.
  if (req.headers.origin !== undefined && req.headers.origin !== 'http://' + host) return false;
  return isLocalSameOrigin(req, port);
}

export function registerOpenHouseAuthRoutes(app: Express, { account, resolvedPortRef }: RegisterAccountRoutesDeps) {
  const root = '/api/open-house/auth/';
  function handle(action: 'status' | 'login' | 'cancel' | 'logout'): RequestHandler {
    return async (req, res) => {
      res.set({ 'Cache-Control': 'no-store', 'Cross-Origin-Resource-Policy': 'same-origin' });
      if (!acceptsRequest(req, resolvedPortRef.current)) {
        res.status(403).json({ error: 'forbidden' });
        return;
      }
      try {
        if (action === 'status') {
          const { user, ...status } = await account.status();
          res.json({ ...status, user: user ? { name: user.name } : null });
          return;
        }
        if (!req.is('application/json') || !req.body || typeof req.body !== 'object' ||
          Array.isArray(req.body) || Object.keys(req.body).length !== (action === 'logout' ? 1 : 0) ||
          (action === 'logout' && typeof req.body.revision !== 'string')) {
          res.status(400).json({ error: 'invalid_request' });
          return;
        }
        if (action === 'login') {
          res.json(await account.login());
          return;
        }
        if (action === 'logout') await account.logout(req.body.revision);
        else account.cancel();
        res.json({ ok: true });
      } catch (error) {
        if (error instanceof AccountRequestError) res.status(error.status).json({ error: error.code });
        else res.status(503).json({ error: 'session_unavailable' });
      }
    };
  }
  app.get(root + 'status', handle('status'));
  for (const action of ['login', 'cancel', 'logout'] as const) app.post(root + action, handle(action));
}
