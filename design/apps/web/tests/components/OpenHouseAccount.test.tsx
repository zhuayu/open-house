// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../src/i18n';
import { OpenHouseAccountControl } from '../../src/components/OpenHouseAccountControl';
import { HomeInviteSurface, HomeInviteTrigger } from '../../src/components/HomeInviteSurface';
import { isOpenHouseLoginUrl, OpenHouseAccountProvider } from '../../src/providers/open-house-account';

const host = vi.hoisted(() => ({ desktop: false, open: vi.fn() }));
vi.mock('@open-design/host', async (importOriginal) => ({
  ...await importOriginal<typeof import('@open-design/host')>(),
  isOpenDesignHostAvailable: () => host.desktop,
  openHostExternalUrl: host.open,
}));

const url = 'https://api-pm.zakesi.com/open-house/auth/#state=test&challenge=synthetic&port=17456';
const loggedOut = { pending: false, user: null, revision: null };
const loggedIn = { pending: false, user: { id: 'synthetic-id', name: 'Example User', email: 'example@invalid.test' }, revision: 'r1' };
const pending = { ...loggedOut, pending: true };
const origin = '/api/open-house/auth/';
const requests = vi.fn();
function renderAccount(invitation?: 'home' | 'other-view') {
  return render(
    <I18nProvider initial="en">
      <OpenHouseAccountProvider>
        <OpenHouseAccountControl surface="rail" />
        <OpenHouseAccountControl surface="settings" />
        <OpenHouseAccountControl surface="welcome" />
        {invitation ? <>
          <HomeInviteTrigger context={null} signedOut />
          <HomeInviteSurface accountId={null} context={null} active={invitation === 'home'} signedOut />
        </> : null}
      </OpenHouseAccountProvider>
    </I18nProvider>,
  );
}
function control(surface = 'rail') {
  return within(screen.getByTestId('open-house-account-' + surface));
}
function reply(body: unknown, status = 200) {
  requests.mockResolvedValueOnce(Response.json(body, { status }));
}
function actions() {
  return requests.mock.calls.map(([path, init]) => [path, init.method ?? 'GET', init.body]);
}

beforeEach(() => {
  host.desktop = false;
  host.open.mockResolvedValue({ ok: true });
  vi.stubGlobal('open', vi.fn());
  vi.stubGlobal('fetch', requests);
});
afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('openhouse account boundaries', () => {
  it('opens a browser, polls to completion, and signs out without changing local model selection', async () => {
    const source = JSON.stringify({ agentId: 'deepseek-harness', model: 'local/template' });
    window.localStorage.setItem('open-design:config', source);
    reply(loggedOut); reply({ url }); reply(pending); reply(loggedIn);
    reply({ ok: true }); reply(loggedOut);
    renderAccount();
    fireEvent.click(await control().findByRole('button', { name: 'Sign up / Sign in openhouse' }));
    await control().findByText('Cancel sign-in');
    expect(window.open).toHaveBeenCalledWith(url, '_blank', 'noopener,noreferrer');
    expect(document.body.innerHTML).not.toContain('challenge=synthetic');
    await control('settings').findByText('Example User', {}, { timeout: 3000 });
    expect(control().getByText('Example User')).toBeTruthy();
    expect(document.body.textContent).not.toContain(loggedIn.user.email);
    fireEvent.click(control('settings').getByTestId('open-house-sign-out'));
    fireEvent.click(screen.getByTestId('sign-out-confirm-accept'));
    await control().findByRole('button', { name: 'Sign up / Sign in openhouse' });
    expect(window.localStorage.getItem('open-design:config')).toBe(source);
    expect(actions()).toEqual([
      [origin + 'status', 'GET', undefined], [origin + 'login', 'POST', '{}'],
      [origin + 'status', 'GET', undefined], [origin + 'status', 'GET', undefined],
      [origin + 'logout', 'POST', '{"revision":"r1"}'], [origin + 'status', 'GET', undefined],
    ]);
  });

  it('shares a single desktop sign-in across entry points, then cancels on the same daemon', async () => {
    host.desktop = true;
    reply(loggedOut); reply({ url }); reply(pending); reply({ ok: true }); reply(loggedOut);
    renderAccount();
    fireEvent.click(await control('welcome').findByRole('button', { name: 'Sign up / Sign in openhouse' }));
    fireEvent.click(await control('settings').findByText('Cancel sign-in'));
    await control().findByRole('button', { name: 'Sign up / Sign in openhouse' });
    expect(host.open).toHaveBeenCalledExactlyOnceWith(url);
    expect(window.open).not.toHaveBeenCalled();
    expect(actions().filter(([, method]) => method === 'POST')).toEqual([
      [origin + 'login', 'POST', '{}'], [origin + 'cancel', 'POST', '{}'],
    ]);
  });

  it('restores the daemon session and reconciles a logout conflict without logging out another user', async () => {
    reply(loggedIn); reply({ error: 'revision_mismatch' }, 409);
    reply({ ...loggedIn, revision: 'r2', user: { id: 'another', name: 'Second user' } });
    renderAccount();
    await control().findByText('Example User');
    fireEvent.click(control().getByTestId('open-house-sign-out'));
    fireEvent.click(screen.getByTestId('sign-out-confirm-accept'));
    await control().findByText('Second user');
    expect(requests).toHaveBeenCalledTimes(3);
    expect(actions()[1]).toEqual([origin + 'logout', 'POST', '{"revision":"r1"}']);
  });

  it('lets a reopened workbench cancel a pending request without inventing a browser URL', async () => {
    reply(pending); reply({ ok: true }); reply(loggedOut);
    renderAccount();
    fireEvent.click(await control().findByText('Cancel sign-in'));
    await control().findByRole('button', { name: 'Sign up / Sign in openhouse' });
    expect(window.open).not.toHaveBeenCalled();
    expect(actions()[1]).toEqual([origin + 'cancel', 'POST', '{}']);
  });

  it('reports local sign-out when a remote session cannot be verified or revoked', async () => {
    reply({ ...loggedOut, revision: 'r1', error: 'session_unavailable' });
    reply({ error: 'logout_unavailable' }, 503); reply(loggedOut);
    renderAccount();
    await control().findByText('Could not verify your account.');
    fireEvent.click(control().getByTestId('open-house-sign-out'));
    fireEvent.click(screen.getByTestId('sign-out-confirm-accept'));
    await control().findByText(/Signed out locally/);
    expect(control().getByTestId('open-house-sign-in')).toBeTruthy();
    expect(actions()[1]).toEqual([origin + 'logout', 'POST', '{"revision":"r1"}']);
  });

  it('opens openhouse from an invite and never treats the new session as workspace permission', async () => {
    reply(loggedOut); reply({ url }); reply(loggedIn);
    renderAccount('home');
    await control().findByRole('button', { name: 'Sign up / Sign in openhouse' });
    const invite = screen.getAllByRole('button', { name: /invite/i });
    fireEvent.click(invite[0]!);
    await control().findByText('Example User');
    await screen.findByText(/authorize Vela Cloud separately/);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(window.open).toHaveBeenCalledWith(url, '_blank', 'noopener,noreferrer');
    expect(requests.mock.calls.every(([path]) => path.startsWith(origin))).toBe(true);
  });

  it('shows the header invitation notice outside Home without starting another login', async () => {
    reply(loggedIn);
    const { container } = renderAccount('other-view');
    await control().findByText('Example User');
    fireEvent.click(screen.getByRole('button', { name: /invite/i }));
    const notice = await screen.findByText(/authorize Vela Cloud separately/);
    expect(container.contains(notice)).toBe(false);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(window.open).not.toHaveBeenCalled();
    expect(actions()).toEqual([[origin + 'status', 'GET', undefined]]);
  });

  it('blocks a foreign login URL before calling the system browser', async () => {
    for (const invalid of [url.replace('.com/', '.com.invalid/'), url.replace('https:', 'http:'), url.replace('/#', '/?q=1#'), 'javascript:void(0)']) {
      expect(isOpenHouseLoginUrl(invalid)).toBe(false);
    }
    reply(loggedOut); reply({ url: 'https://open-design.ai/cloud/login' }); reply(loggedOut);
    renderAccount();
    fireEvent.click(await control().findByRole('button', { name: 'Sign up / Sign in openhouse' }));
    await waitFor(() => expect(control().getByRole('alert')).toBeTruthy());
    expect(window.open).not.toHaveBeenCalled();
    expect(host.open).not.toHaveBeenCalled();
  });
});
