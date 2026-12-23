import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../i18n';
import { useOpenHouseAccount } from '../providers/open-house-account';
import { Icon } from './Icon';
import { SignOutConfirmDialog } from './SignOutConfirmDialog';
import styles from './CloudSignInTip.module.css';

type Surface = 'rail' | 'settings' | 'welcome';

export function OpenHouseAccountControl({ surface }: { surface: Surface }) {
  const account = useOpenHouseAccount();
  const { locale, t } = useI18n();
  const [compact, setCompact] = useState(false);
  const [confirmRevision, setConfirmRevision] = useState<string | null>(null);
  const rail = surface === 'rail';
  const welcome = surface === 'welcome';
  useEffect(() => {
    if (!rail || !window.matchMedia) return;
    const query = window.matchMedia('(max-width: 1100px)');
    const update = () => setCompact(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, [rail]);
  if (!account) return null;

  const zh = locale.startsWith('zh');
  const { name, pending, busy, revision, error } = account;
  const label = busy ? t('common.loading') : pending ? t('settings.amrSigningIn')
    : revision ? t('signOut.confirmAction') : t('entry.cloudCreditsCta');
  const message = error === 'logout_unavailable'
    ? (zh ? '已在本机退出，远端会话可能仍有效。' : 'Signed out locally. The remote session may still be active.')
    : error === 'session_unavailable'
      ? (zh ? '暂时无法确认账号状态。' : 'Could not verify your account.')
      : error === 'session_expired' || error === 'login_expired'
        ? (zh ? '登录已过期，请重新登录。' : 'Your session expired. Please sign in again.')
        : error ? (zh ? '操作失败，请重试。' : 'Could not complete the request. Please try again.') : null;
  const actions = (
    <>
      <button
        className={rail ? 'entry-local-mode-tip__login-badge' : welcome ? 'onboarding-cloud__primary' : 'settings-cloud-signin-callout__button'}
        type="button"
        disabled={busy || pending}
        aria-label={label + ' ' + t('app.brand')}
        data-testid={revision ? 'open-house-sign-out' : 'open-house-sign-in'}
        onClick={() => {
          if (revision) setConfirmRevision(revision);
          else void account.login();
        }}
      >
        <Icon name={busy || pending ? 'spinner' : revision ? 'log-out' : 'log-in'} size={15} />
        <span>{label}</span>
      </button>
      {pending || error === 'session_unavailable' ? (
        <div className={styles.accountLinks}>
          {account.reopen ? <button type="button" onClick={() => void account.reopen?.()}>{t('settings.onboardingActivationReopen')}</button> : null}
          {pending
            ? <button type="button" disabled={busy} onClick={() => void account.cancel()}>{t('settings.amrCancelSignIn')}</button>
            : <button type="button" disabled={busy} onClick={() => void account.refresh()}>{t('invite.error.retry')}</button>}
        </div>
      ) : null}
      {confirmRevision && confirmRevision === revision ? (
        <SignOutConfirmDialog busy={busy} email={t('app.brand')}
          onCancel={() => setConfirmRevision(null)}
          onConfirm={() => { setConfirmRevision(null); void account.logout(); }}
        />
      ) : null}
    </>
  );
  const card = (
    <section
      data-testid={'open-house-account-' + surface}
      data-ph-no-capture
      className={`ph-no-capture ${rail ? `entry-local-mode-tip ${styles.card}${pending || error ? ' is-signing' : ''}` : welcome ? '' : 'settings-cloud-signin-callout'}`}
    >
      <div className={rail ? 'entry-local-mode-tip__pitch' : styles.accountText}>
        {welcome ? null : (
          <strong className={rail ? 'entry-local-mode-tip__title' : 'settings-cloud-signin-callout__title'}>
            <span className={rail ? 'entry-local-mode-tip__title-icon' : 'settings-cloud-signin-callout__title-icon'} aria-hidden>
              <img src="/brand-icon.svg" width={16} height={16} alt="" />
            </span>
            {t('app.brand')}
          </strong>
        )}
        {name ? <bdi className={styles.accountName}>{name}</bdi> : welcome ? null : (
          <p>{zh ? '登录 openhouse，使用你的个人账号。' : 'Sign in with your openhouse account.'}</p>
        )}
        {message ? <p role="alert">{message}</p> : null}
      </div>
      <div className={styles.accountActions}>{actions}</div>
    </section>
  );
  return compact ? createPortal(card, document.body) : card;
}
