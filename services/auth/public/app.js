(() => {
  'use strict';

  const byId = (id) => document.getElementById(id);
  const isToken = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
  const fragment = new URLSearchParams(location.hash.slice(1));
  history.replaceState(null, '', location.pathname);
  if (window.self !== window.top) return;

  const state = fragment.get('state');
  const challenge = fragment.get('challenge');
  const port = fragment.get('port');
  const main = document.querySelector('main');
  const title = byId('title');
  const description = byId('description');
  const methods = byId('methods');
  const form = byId('password-form');
  const username = byId('username');
  const password = byId('password');
  const confirm = byId('confirm');
  const error = byId('error');
  const submit = byId('submit');
  const switchMode = byId('switch');
  const googleButton = byId('google-button');
  const googleChoice = byId('google-choice');
  const proceed = byId('continue');
  const retry = byId('retry');
  main.hidden = false;

  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname);
  if ((!loopback && location.protocol !== 'https:') || fragment.size !== 3 ||
      !isToken(state) || !isToken(challenge) ||
      !/^[1-9][0-9]{3,4}$/.test(port) || Number(port) < 1024 || Number(port) > 65535) {
    description.textContent = '请回到 openhouse，点击「登录」后继续。';
    return;
  }

  const messages = new Map([
    ['invalid_credentials', '用户名或密码不正确，请重新输入。'],
    ['invalid_request', '请检查填写的内容，或从 openhouse 重新发起登录。'],
    ['rate_limited', '尝试次数过多，请稍后再试。'],
    ['username_taken', '这个用户名已被使用，请换一个或直接登录。'],
    ['google_unavailable', 'Google 登录暂不可用，请使用用户名和密码。'],
    ['invalid_google', 'Google 验证失败，请重新选择账号。'],
    ['expired', '登录链接已过期，请回到 openhouse 重新点击「登录」。'],
  ]);
  let phase = 'loading';
  let mode = 'login';
  let nonce;
  let googleId;
  let selectedCredential;

  async function request(path, payload) {
    try {
      const response = await fetch(path, {
        mode: 'same-origin', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
        referrerPolicy: 'same-origin', signal: AbortSignal.timeout(20_000),
        ...(payload ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        } : {}),
      });
      const result = await response.json();
      if (response.ok && result && typeof result === 'object') return result;
      return { error: result?.error || 'network' };
    } catch {
      return { error: 'network' };
    }
  }

  function showError(message = '', input) {
    for (const field of [username, password, confirm]) field.removeAttribute('aria-invalid');
    error.textContent = message;
    error.hidden = !message;
    if (input) {
      input.setAttribute('aria-invalid', 'true');
      input.focus();
    }
  }

  function showPassword(visible) {
    password.type = visible ? 'text' : 'password';
    byId('reveal').setAttribute('aria-pressed', String(visible));
    byId('reveal').setAttribute('aria-label', visible ? '隐藏密码' : '显示密码');
  }

  function resetGoogle() {
    selectedCredential = undefined;
    byId('google-account').textContent = '';
    googleChoice.hidden = true;
    googleButton.hidden = false;
  }

  function setMode(next) {
    mode = next;
    const registering = mode === 'register';
    title.textContent = registering ? '注册 openhouse' : '登录 openhouse';
    description.textContent = registering ? '创建账号后，你会在这台设备上自动登录。' : '请确认是你本人在这台设备上发起登录。';
    submit.textContent = registering ? '注册并登录' : '登录';
    byId('question').textContent = registering ? '已有账号？' : '还没有账号？';
    switchMode.textContent = registering ? '登录' : '注册';
    username.placeholder = registering ? '3–32 位，可用字母、数字、_ 或 -' : '输入用户名';
    password.placeholder = registering ? '12–128 个字符' : '输入密码';
    password.autocomplete = registering ? 'new-password' : 'current-password';
    password.value = confirm.value = '';
    byId('confirmation').hidden = !registering;
    confirm.required = registering;
    showPassword(false);
    showError();
    resetGoogle();
  }

  function finish(message) {
    phase = 'finished';
    methods.hidden = true;
    retry.hidden = true;
    description.textContent = message;
    form.reset();
    resetGoogle();
    nonce = undefined;
    try { googleId?.cancel?.(); } catch {}
  }

  async function authenticate(path, payload) {
    if (phase !== 'ready') return;
    phase = 'sending';
    showError();
    const button = path === './google' ? proceed : submit;
    const label = button.textContent;
    button.textContent = '正在验证…';
    methods.inert = true;
    methods.setAttribute('aria-busy', 'true');
    const result = await request(path, { ...payload, nonce, challenge });
    if (phase !== 'sending') return;
    if (!result.error && isToken(result.code)) {
      title.textContent = '正在返回 openhouse';
      finish('请在这台设备上完成登录。');
      const query = new URLSearchParams({ code: result.code, state });
      location.replace('http://127.0.0.1:' + port + '/open-house/callback?' + query);
      return;
    }
    if (result.error === 'expired') {
      finish(messages.get('expired'));
      return;
    }
    phase = 'ready';
    methods.inert = false;
    methods.removeAttribute('aria-busy');
    button.textContent = label;
    if (['invalid_google', 'google_unavailable'].includes(result.error)) resetGoogle();
    if (result.error === 'google_unavailable') byId('google').hidden = true;
    if (result.error === 'invalid_credentials') password.value = '';
    showError(messages.get(result.error) || '暂时无法连接，请稍后再试。',
      result.error === 'username_taken' ? username : result.error === 'invalid_credentials' ? password : null);
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (phase !== 'ready') return;
    if (!/^[a-zA-Z0-9_-]{3,32}$/.test(username.value)) {
      return showError('用户名须为 3–32 位英文字母、数字、下划线或短横线。', username);
    }
    const length = Array.from(password.value).length;
    if (length < 12 || length > 128) return showError('密码长度须为 12–128 个字符。', password);
    if (mode === 'register' && password.value !== confirm.value) {
      return showError('两次输入的密码不一致。', confirm);
    }
    resetGoogle();
    void authenticate('./password', { mode, username: username.value, password: password.value });
  });

  switchMode.addEventListener('click', () => {
    if (phase !== 'ready') return;
    setMode(mode === 'login' ? 'register' : 'login');
    username.focus();
  });
  byId('reveal').addEventListener('click', () => showPassword(password.type === 'password'));
  byId('choose-again').addEventListener('click', () => {
    resetGoogle();
    showError();
  });
  proceed.addEventListener('click', () => {
    if (selectedCredential) void authenticate('./google', { credential: selectedCredential });
  });

  // This hint helps the user check the selected account. Only the server verifies identity.
  function accountHint(credential) {
    try {
      const part = credential.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
      const bytes = Uint8Array.from(atob(part), (item) => item.charCodeAt(0));
      const { email } = JSON.parse(new TextDecoder().decode(bytes));
      if (typeof email === 'string' && email.length > 0 && email.length <= 254) return email;
    } catch {}
    return '已选择 Google 账号';
  }

  function loadGoogle(clientId) {
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.referrerPolicy = 'strict-origin-when-cross-origin';
    script.onload = () => {
      if (phase === 'finished') return;
      try {
        googleId = window.google.accounts.id;
        googleId.initialize({
          client_id: clientId, nonce, auto_select: true, ux_mode: 'popup',
          callback({ credential } = {}) {
            if (phase !== 'ready' || selectedCredential || !credential || typeof credential !== 'string') return;
            selectedCredential = credential;
            byId('google-account').textContent = accountHint(credential);
            googleButton.hidden = true;
            googleChoice.hidden = false;
            showError();
          },
        });
        byId('google').hidden = false;
        googleId.renderButton(googleButton, {
          type: 'standard', theme: 'outline', size: 'large', locale: 'zh_CN', text: 'continue_with',
          width: Math.floor(main.clientWidth),
        });
      } catch {
        byId('google').hidden = true;
        return;
      }
      if (phase === 'ready' && !username.value && !password.value) {
        // One Tap may be disabled independently of the standard sign-in button.
        try { googleId.prompt(); } catch {}
      }
    };
    document.head.append(script);
  }

  async function initialize() {
    retry.hidden = true;
    description.textContent = '正在准备登录…';
    const config = await request('./config');
    if (phase !== 'loading') return;
    if (config.error || !isToken(config.nonce)) {
      description.textContent = messages.get(config.error) || '暂时无法连接到 openhouse。';
      retry.hidden = false;
      return;
    }
    nonce = config.nonce;
    setMode('login');
    phase = 'ready';
    methods.hidden = false;
    if (typeof config.googleClientId === 'string' && config.googleClientId) loadGoogle(config.googleClientId);
  }

  retry.addEventListener('click', initialize);
  window.addEventListener('pagehide', () => finish('请回到 openhouse 重新点击「登录」。'));
  void initialize();
})();
