
(() => {
  'use strict';

  const API_BASE = window.POS_API_BASE || 'https://ambassador-auto-care.onrender.com';
  const LEGACY_SHOP_ID = 'fe94ff4e-e3a8-4fb4-88a1-3a1fc0eef824';
  const STORAGE_KEY = 'ambassadors_pos_auth_v1';

  let currentSession = null;
  let busy = false;

  const style = document.createElement('style');

  style.textContent = `
    body.auth-locked .app,
    body.auth-locked #mobileNav,
    body.auth-locked #themeToggle {
      display: none !important;
    }

    #authScreen {
      min-height: 100vh;
      display: grid;
      place-items: center;
      padding: 20px;
      background: var(--bg, #f7faf8);
      color: var(--ink, #17211b);
      font-family: Inter, system-ui, sans-serif;
    }

    #authScreen[hidden] {
      display: none !important;
    }

    .auth-card {
      width: min(420px, 100%);
      background: var(--white, #fff);
      border: 1px solid var(--line, #e8eee9);
      border-radius: 18px;
      padding: 26px;
      box-shadow: 0 15px 50px #00000010;
    }

    .auth-mark {
      width: 48px;
      height: 48px;
      border-radius: 14px;
      background: #16a34a;
      color: white;
      display: grid;
      place-items: center;
      font-weight: 900;
      font-size: 21px;
      margin-bottom: 18px;
    }

    .auth-card h1 {
      font-size: 23px;
      margin: 0 0 7px;
    }

    .auth-card p {
      color: var(--muted, #718078);
      font-size: 12px;
      line-height: 1.6;
    }

    .auth-card label {
      display: grid;
      gap: 6px;
      margin-top: 15px;
      font-size: 11px;
      font-weight: 750;
    }

    .auth-card input {
      width: 100%;
      padding: 12px;
      border: 1px solid var(--line, #e8eee9);
      border-radius: 9px;
      background: var(--bg, #f7faf8);
      color: var(--ink, #17211b);
      outline-color: #16a34a;
    }

    .auth-submit {
      width: 100%;
      margin-top: 20px;
      padding: 12px;
      border: 0;
      border-radius: 9px;
      background: #16a34a;
      color: white;
      font-weight: 800;
      cursor: pointer;
    }

    .auth-submit:disabled {
      opacity: .6;
      cursor: wait;
    }

    #authMessage {
      min-height: 18px;
      color: #dc2626;
      font-size: 11px;
      margin-top: 12px;
    }

    .auth-security {
      border-top: 1px solid var(--line, #e8eee9);
      padding-top: 13px;
      margin-top: 20px;
      font-size: 10px !important;
    }

    .auth-switch {
      width:100%; margin-top:10px; padding:10px;
      border:1px solid var(--line,#e8eee9); border-radius:9px;
      background:transparent; color:var(--ink,#17211b);
      font-size:12px; font-weight:750; cursor:pointer;
    }
    #authRegisterForm[hidden], #authForm[hidden] { display:none !important; }
    #authRegisterMessage { min-height:18px; color:#dc2626; font-size:11px; margin-top:12px; }

    #shopSwitcher { max-width:210px; min-width:120px; border:1px solid var(--line); border-radius:8px; padding:7px 9px; background:var(--white); color:var(--ink); font-size:11px; font-weight:750; }

    #authLogout {
      border: 1px solid var(--line);
      background: var(--white);
      color: var(--ink);
      border-radius: 8px;
      padding: 7px 10px;
      font-size: 11px;
      font-weight: 750;
      cursor: pointer;
      margin-left: 12px;
    }
  `;

  document.head.appendChild(style);

  document.body.classList.add('auth-locked');

  const screen = document.createElement('section');

  screen.id = 'authScreen';

  screen.innerHTML = `
    <div class="auth-card">
      <div class="auth-mark">A</div>

      <div class="eyebrow">AUTO CARE POS</div>

      <h1>Welcome back</h1>

      <p>
        Sign in to access your business and assigned branches.
      </p>

      <form id="authForm">
        <label>
          Email address
          <input
            id="authEmail"
            type="email"
            autocomplete="username"
            required
            maxlength="255"
            placeholder="you@example.com"
          >
        </label>

        <label>
          Password
          <input
            id="authPassword"
            type="password"
            autocomplete="current-password"
            required
            placeholder="Your password"
          >
        </label>

        <button
          class="auth-submit"
          id="authSubmit"
          type="submit"
        >
          Sign in
        </button>

        <div
          id="authMessage"
          role="alert"
          aria-live="polite"
        ></div>
      </form>

      <button class="auth-switch" id="authForgotPassword" type="button">Forgot password?</button>
      <button class="auth-switch" id="authResendVerification" type="button">Resend verification email</button>
      <button class="auth-switch" id="showRegister" type="button">Create a business account</button>
      <form id="authResetForm" hidden>
        <h2>Choose a new password</h2>
        <label>New password<input id="authResetPassword" type="password" required minlength="12" maxlength="72" autocomplete="new-password"></label>
        <label>Confirm new password<input id="authResetConfirm" type="password" required minlength="12" maxlength="72" autocomplete="new-password"></label>
        <button class="auth-submit" type="submit">Update password</button>
      </form>

      <form id="authRegisterForm" hidden>
        <h1 style="margin-top:8px">Create your business</h1>
        <p>Set up your business account and first branch.</p>
        <label>Business name
          <input id="registerBusinessName" type="text" required minlength="2" maxlength="160"
            autocomplete="organization" placeholder="e.g. Ambassadors Auto Care">
        </label>
        <label>First branch name
          <input id="registerBranchName" type="text" required minlength="2" maxlength="120"
            placeholder="e.g. Nakuru Branch">
        </label>
        <label>Email address
          <input id="registerEmail" type="email" required maxlength="255" autocomplete="email"
            placeholder="you@example.com">
        </label>
        <label>Password
          <input id="registerPassword" type="password" required minlength="12" maxlength="72"
            autocomplete="new-password" placeholder="At least 12 characters">
        </label>
        <label>Confirm password
          <input id="registerPasswordConfirm" type="password" required minlength="12" maxlength="72"
            autocomplete="new-password" placeholder="Enter the password again">
        </label>
        <div id="authRegisterMessage" role="alert" aria-live="polite"></div>
        <button class="auth-submit" id="registerSubmit" type="submit">Create business account</button>
        <button class="auth-switch" id="showLogin" type="button">Already have an account? Sign in</button>
      </form>

      <p class="auth-security">
        Protected shop access. Your password is never saved
        in this browser.
      </p>
    </div>
  `;

  document.body.appendChild(screen);

  const form = document.getElementById('authForm');
  const emailInput = document.getElementById('authEmail');
  const passwordInput = document.getElementById('authPassword');
  const submitButton = document.getElementById('authSubmit');
  const message = document.getElementById('authMessage');
  const registerMessage = document.getElementById('authRegisterMessage');
  const registerForm = document.getElementById('authRegisterForm');
  const registerSubmit = document.getElementById('registerSubmit');
  const showRegister = document.getElementById('showRegister');
  const showLogin = document.getElementById('showLogin');
  const forgotPasswordButton = document.getElementById('authForgotPassword');
  const resendVerificationButton = document.getElementById('authResendVerification');
  const resetForm = document.getElementById('authResetForm');
  const authLinkParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  let resetToken = authLinkParams.get('resetToken') || new URLSearchParams(window.location.search).get('resetToken');
  const verificationToken = authLinkParams.get('verifyToken') || new URLSearchParams(window.location.search).get('verifyToken');

  async function authAction(path, body) {
    const response = await fetch(API_BASE + '/api/auth/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Request failed.');
    return data;
  }

  forgotPasswordButton.addEventListener('click', async () => {
    const email = emailInput.value.trim() || window.prompt('Enter the email address on your account:');
    if (!email) return;
    try {
      const data = await authAction('forgot-password', { email });
      setMessage(data.message || 'If an account exists, reset instructions will be sent.');
    } catch (error) { setMessage(error.message); }
  });

  resendVerificationButton.addEventListener('click', async () => {
    const email = emailInput.value.trim() || window.prompt('Enter the email address to verify:');
    if (!email) return;
    try {
      const data = await authAction('resend-verification', { email });
      setMessage(data.message || 'If the account needs verification, an email will be sent.');
    } catch (error) { setMessage(error.message); }
  });

  resetForm.addEventListener('submit', async event => {
    event.preventDefault();
    const password = document.getElementById('authResetPassword').value;
    const confirmation = document.getElementById('authResetConfirm').value;
    if (!resetToken) return setMessage('The password reset link is missing. Request another.');
    if (password !== confirmation) return setMessage('The passwords do not match.');
    try {
      const data = await authAction('reset-password', { token: resetToken, password });
      resetToken = null;
      resetForm.hidden = true;
      form.hidden = false;
      setMessage(data.message || 'Password updated. Sign in.');
      window.history.replaceState({}, document.title, window.location.pathname);
    } catch (error) { setMessage(error.message); }
  });

  if (resetToken) {
    form.hidden = true;
    registerForm.hidden = true;
    resetForm.hidden = false;
    showRegister.hidden = true;
    forgotPasswordButton.hidden = true;
    resendVerificationButton.hidden = true;
    setMessage('Choose a new password to finish resetting your account.');
  }

  if (verificationToken) {
    authAction('verify-email', { token: verificationToken })
      .then(data => setMessage(data.message || 'Email verified. You can now sign in.'))
      .catch(error => setMessage(error.message))
      .finally(() => window.history.replaceState({}, document.title, window.location.pathname));
  }


  function readStoredSession() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEY));
    } catch {
      return null;
    }
  }

  function clearStoredSession() {
    localStorage.removeItem(STORAGE_KEY);
    currentSession = null;
  }

  function setMessage(text) {
    message.textContent = text || '';
    registerMessage.textContent = text || '';
  }

  function setBusy(value) {
    busy = value;
    submitButton.disabled = value;
    submitButton.textContent = value ? 'Please wait...' : 'Sign in';
    if (registerSubmit) {
      registerSubmit.disabled = value;
      registerSubmit.textContent = value ? 'Please wait...' : 'Create business account';
    }
  }

  async function verifyToken(token, preferredShopId = null) {
    const response = await fetch(API_BASE + '/api/auth/platform-session', {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Your session could not be verified.');
    const businesses = Array.isArray(data.businesses) ? data.businesses : [];
    const shops = [
      ...businesses.flatMap(business => (business.shops || []).map(shop => ({
        ...shop, business_id: business.id, business_name: business.name
      }))),
      ...(Array.isArray(data.unlinkedShops) ? data.unlinkedShops : [])
    ];
    if (!shops.length) throw new Error('This account has no active shop or branch access.');
    const shop = shops.find(item => item.shop_id === preferredShopId) ||
      shops.find(item => item.shop_id === LEGACY_SHOP_ID) || shops[0];
    return { token, user: data.user, businesses, shops, shopId: shop.shop_id,
      shopName: shop.shop_name, businessId: shop.business_id,
      businessName: shop.business_name, role: shop.role };
  }

  function persistSession(session) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      token: session.token, user: session.user, businesses: session.businesses || [],
      shops: session.shops || [], shopId: session.shopId, shopName: session.shopName,
      businessId: session.businessId || null, businessName: session.businessName || null,
      role: session.role
    }));
  }

  function switchShop(shopId) {
    if (!currentSession) return false;
    const shop = (currentSession.shops || []).find(item => item.shop_id === shopId);
    if (!shop || shop.shop_id === currentSession.shopId) return false;
    currentSession = { ...currentSession, shopId: shop.shop_id, shopName: shop.shop_name,
      businessId: shop.business_id, businessName: shop.business_name, role: shop.role };
    persistSession(currentSession);
    unlock(currentSession);
    document.dispatchEvent(new CustomEvent('pos:shop-changed'));
    return true;
  }
  function unlock(session) {
    currentSession = session;

    document.body.classList.remove('auth-locked');
    screen.hidden = true;

    const businessName = session.businessName || 'Auto Care Business';
    const branchName = session.shopName || 'Main Branch';
    const brandName = document.getElementById('businessBrandName');
    const branchBrand = document.getElementById('branchBrandName');
    const sideBusiness = document.getElementById('businessSideName');
    const sideBranch = document.getElementById('branchSideName');
    const welcomeBusiness = document.getElementById('businessEyebrow');

    if (brandName) brandName.textContent = businessName;
    if (branchBrand) branchBrand.textContent = branchName + ' · POS';
    if (sideBusiness) sideBusiness.textContent = businessName;
    if (sideBranch) sideBranch.textContent = branchName;
    if (welcomeBusiness) welcomeBusiness.textContent = businessName.toUpperCase();
    document.title = businessName + ' · ' + branchName + ' POS';

    const header = document.querySelector('.top');

    if (header && !document.getElementById('authLogout')) {
      const button = document.createElement('button');

      button.id = 'authLogout';
      button.type = 'button';
      button.textContent = 'Sign out';

      button.addEventListener('click', logout);

      header.appendChild(button);
    }

    let switcher = document.getElementById('shopSwitcher');
    if (header && (session.shops || []).length > 1) {
      if (!switcher) {
        switcher = document.createElement('select');
        switcher.id = 'shopSwitcher';
        switcher.setAttribute('aria-label', 'Switch shop branch');
        switcher.addEventListener('change', event => switchShop(event.target.value));
        header.appendChild(switcher);
      }
      switcher.replaceChildren();
      (session.shops || []).forEach(shop => {
        const option = document.createElement('option');
        option.value = shop.shop_id;
        option.textContent = shop.business_name
          ? shop.business_name + ' · ' + shop.shop_name
          : shop.shop_name;
        switcher.appendChild(option);
      });
      switcher.value = session.shopId;
      switcher.hidden = false;
    } else if (switcher) {
      switcher.hidden = true;
    }

    // Display the signed-in account and role.
    let identity = document.getElementById('authIdentity');

    if (!identity && header) {
      identity = document.createElement('span');
      identity.id = 'authIdentity';

      identity.style.cssText = `
        margin-left: auto;
        font-size: 11px;
        font-weight: 700;
        color: var(--ink);
        display: flex;
        gap: 8px;
        align-items: center;
      `;

      header.appendChild(identity);
    }

    if (identity) {
      identity.textContent = '';

      const email = document.createElement('span');
      email.textContent =
        session.user?.email || 'Signed-in account';

      const role = document.createElement('strong');
      role.textContent =
        (session.role || 'user').toUpperCase();

      identity.append(email, role);
    }

    const indicator = document.getElementById('connection');

    if (indicator) {
      indicator.textContent = '● AUTHENTICATED';
    }

    document.dispatchEvent(
      new CustomEvent('pos:authenticated')
    );
    document.dispatchEvent(new CustomEvent('pos:session-ready'));
  }
  function lock(messageText = '') {
    document.body.classList.add('auth-locked');
    screen.hidden = false;

    setMessage(messageText);

    const button = document.getElementById('authLogout');

    if (button) {
      button.remove();
    }
  }

  

function logout() {
  document.dispatchEvent(
    new CustomEvent('pos:logout')
  );

  clearStoredSession();
  passwordInput.value = '';
  lock('You have signed out.');
}

  async function login(email, password) {
    const response = await fetch(
      `${API_BASE}/api/auth/login`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json'
        },
        body: JSON.stringify({ email, password })
      }
    );

    const data = await response.json().catch(() => ({}));

    if (!response.ok || !data.token) {
      throw new Error(
        data.error || 'Login failed. Check your details.'
      );
    }

    const session = await verifyToken(data.token);

session.user = {
  ...session.user,
  email: data.user?.email || email
};

    persistSession(session);

    return session;
  }

  showRegister.addEventListener('click', () => {
    form.hidden = true;
    registerForm.hidden = false;
    showRegister.hidden = true;
    setMessage('');
  });

  showLogin.addEventListener('click', () => {
    registerForm.hidden = true;
    form.hidden = false;
    showRegister.hidden = false;
    setMessage('');
  });

  registerForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    const businessName = document.getElementById('registerBusinessName').value.trim();
    const branchName = document.getElementById('registerBranchName').value.trim();
    const email = document.getElementById('registerEmail').value.trim();
    const password = document.getElementById('registerPassword').value;
    const confirmation = document.getElementById('registerPasswordConfirm').value;

    if (password !== confirmation) {
      setMessage('The passwords do not match.');
      return;
    }
    if (password.length < 12) {
      setMessage('Use a password with at least 12 characters.');
      return;
    }

    setBusy(true);
    setMessage('');
    try {
      const response = await fetch(API_BASE + '/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ businessName, branchName, email, password })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.verificationRequired) {
        throw new Error(data.error || 'Business registration failed.');
      }
      registerForm.reset();
      registerMessage.textContent = data.message || 'Account created. Check your email to verify before signing in.';
    } catch (error) {
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();

    if (busy) return;

    const email = emailInput.value.trim();
    const password = passwordInput.value;

    if (!email || !password) {
      setMessage('Enter your email and password.');
      return;
    }

    setBusy(true);
    setMessage('');

    try {
      const session = await login(email, password);

      passwordInput.value = '';

      unlock(session);

    } catch (error) {
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  });
  
async function restoreSession() {
  const saved = readStoredSession();
  if (!saved || typeof saved.token !== 'string' || !saved.user || !saved.role) { lock(); return; }
  setBusy(true);
  try {
    const session = await verifyToken(saved.token, saved.shopId);
    unlock(session);
  } catch (error) {
    if (!navigator.onLine || error instanceof TypeError) {
      const offlineSession = { ...saved, shops: Array.isArray(saved.shops) && saved.shops.length ? saved.shops : [{
        shop_id: saved.shopId, shop_name: saved.shopName || 'Saved branch', role: saved.role,
        business_id: saved.businessId || null, business_name: saved.businessName || null
      }] };
      unlock(offlineSession);
      setMessage('Offline mode: using this device’s saved session.');
    } else {
      clearStoredSession();
      lock('Your session expired or is no longer valid. Sign in again.');
    }
  } finally { setBusy(false); }
}

  window.POS_AUTH = {
    get token() {
      return currentSession?.token || null;
    },

    get user() {
      return currentSession?.user || null;
    },

    get shopId() {
      return currentSession?.shopId || null;
    },

    get role() { return currentSession?.role || null; },
    get shops() { return currentSession?.shops || []; },
    get businesses() { return currentSession?.businesses || []; },
    get shopName() { return currentSession?.shopName || null; },
    get businessId() { return currentSession?.businessId || null; },
    get apiBase() { return API_BASE; },
    switchShop,

    get authenticated() {
      return Boolean(currentSession?.token);
    },

    logout
  };

  if (!resetToken && !verificationToken) restoreSession();
})();
