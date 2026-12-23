import { isOpenDesignHostAvailable, openHostExternalUrl } from '@open-design/host';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

// Keep this identity out of AMR status, analytics, workspace scope and model
// selection. Only the local daemon owns the session. No browser persistence.
interface Account {
  name: string | null;
  revision: string | null;
  pending: boolean;
  error?: string;
}
interface AccountActions extends Account {
  busy: boolean;
  login: () => Promise<void>;
  logout: () => Promise<void>;
  cancel: () => Promise<void>;
  refresh: () => Promise<void>;
  reopen?: () => Promise<void>;
}
const Context = createContext<AccountActions | null>(null);
const signedOut: Account = { name: null, revision: null, pending: false };
const endpoint = '/api/open-house/auth/';

export function useOpenHouseAccount() {
  return useContext(Context);
}

export function isOpenHouseLoginUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !value.startsWith('https://api-pm.zakesi.com/open-house/auth/#')) return false;
  const params = new URLSearchParams(value.slice(value.indexOf('#') + 1));
  const port = Number(params.get('port'));
  return Boolean(params.get('state') && params.get('challenge') && Number.isInteger(port) && port > 0 && port <= 65535);
}

async function openLogin(url: string) {
  if (isOpenDesignHostAvailable()) {
    const result = await openHostExternalUrl(url);
    if (!result.ok) throw new Error('browser_unavailable');
  } else {
    // The manual reopen action runs synchronously in a user gesture if the
    // browser blocks this initial popup. Never navigate the project tab.
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

async function request(action: 'login' | 'logout' | 'cancel' | 'status', body?: object) {
  const response = await fetch(endpoint + action, {
    cache: 'no-store', redirect: 'error', credentials: 'same-origin',
    ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data?.error || 'session_unavailable');
  return data;
}

export function OpenHouseAccountProvider({ children }: { children: ReactNode }) {
  const [account, setAccount] = useState(signedOut);
  const [busy, setBusy] = useState(true);
  const [loginUrl, setLoginUrl] = useState<string>();
  const generation = useRef(0);
  const writing = useRef(false);

  const refresh = useCallback(async (notice?: string) => {
    if (writing.current) return;
    const current = ++generation.current;
    try {
      const status = await request('status');
      if (current !== generation.current) return;
      if (!status.pending) setLoginUrl(undefined);
      setAccount({
        name: status.user?.name ?? null,
        revision: status.revision ?? null,
        pending: status.pending === true,
        error: notice ?? status.error,
      });
    } catch {
      if (current === generation.current) {
        setAccount(previous => ({ ...previous, name: null, error: notice ?? 'session_unavailable' }));
      }
    } finally {
      if (current === generation.current) setBusy(false);
    }
  }, []);

  useEffect(() => {
    const sync = () => { if (!document.hidden) void refresh(); };
    void refresh();
    window.addEventListener('focus', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      generation.current++;
      window.removeEventListener('focus', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [refresh]);

  useEffect(() => {
    if (!account.pending || busy) return;
    // Schedule after the last response so a slow status read cannot overlap.
    const timer = window.setTimeout(() => void refresh(), 2000);
    return () => window.clearTimeout(timer);
  }, [account, busy, refresh]);

  async function mutate(action: 'login' | 'cancel' | 'logout') {
    if (writing.current || busy || (action === 'logout' && !account.revision)) return;
    writing.current = true;
    const current = ++generation.current;
    setBusy(true);
    let notice: string | undefined;
    try {
      const data = await request(action, action === 'logout' ? { revision: account.revision } : {});
      if (current !== generation.current) return;
      if (action === 'login') {
        if (!isOpenHouseLoginUrl(data.url)) throw new Error('login_failed');
        setLoginUrl(data.url);
        await openLogin(data.url);
      } else {
        setLoginUrl(undefined);
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : '';
      if (!['login_pending', 'already_authenticated', 'revision_mismatch'].includes(reason)) {
        notice = reason === 'logout_unavailable' ? reason : 'login_failed';
      }
    } finally {
      writing.current = false;
      if (current === generation.current) await refresh(notice);
    }
  }

  return (
    <Context.Provider value={{
      ...account, busy,
      refresh: () => refresh(),
      login: () => mutate('login'),
      logout: () => mutate('logout'),
      cancel: () => mutate('cancel'),
      reopen: account.pending && loginUrl ? async () => {
        try { await openLogin(loginUrl); }
        catch { setAccount(previous => ({ ...previous, error: 'login_failed' })); }
      } : undefined,
    }}>
      {children}
    </Context.Provider>
  );
}
