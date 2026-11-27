let _supabase = null;
let _currentUser = null;
const DEV_MODE = typeof import.meta === 'undefined' || !import.meta.env?.VITE_SUPABASE_URL;

if (!DEV_MODE) {
  import('./supabase.js').then(m => { _supabase = m.supabase; });
}

export function getLoginOverlay() {
  return document.getElementById('login-overlay');
}

export function getAppShell() {
  return document.getElementById('app-shell');
}

export async function getAccessToken() {
  // Always use dev-token in local development (no Supabase configured on backend)
  // Check if we're likely in dev mode: if_SUPABASE_JWT_SECRET is not set on backend
  // or if VITE_SUPABASE_URL is not properly configured
  const hasSupabaseUrl = import.meta?.env?.VITE_SUPABASE_URL;
  const hasSupabaseKey = import.meta?.env?.VITE_SUPABASE_ANON_KEY;
  if (!hasSupabaseUrl || !hasSupabaseKey) {
    return 'dev-token';
  }
  if (_supabase) {
    const { data } = await _supabase.auth.getSession();
    return data?.session?.access_token || '';
  }
  return '';
}

export function getCurrentUser() {
  return _currentUser;
}

export async function initAuth(onAuthenticated) {
  const form = document.getElementById('login-form');
  const signupLink = document.getElementById('btn-signup-link');
  const signinTab = document.getElementById('btn-signin-tab');
  const signupTab = document.getElementById('btn-signup-tab');
  const signinForm = document.getElementById('signin-form');
  const signupFormEl = document.getElementById('signup-form');
  const loginError = document.getElementById('login-error');

  function showLogin() {
    getLoginOverlay().style.display = 'flex';
    getAppShell().style.display = 'none';
  }

  function showApp(user) {
    _currentUser = user;
    getLoginOverlay().style.display = 'none';
    getAppShell().style.display = 'block';
  }

  if (signupFormEl) {
    signinTab.addEventListener('click', () => { signinTab.className = 'tab-active'; signupTab.className = ''; signinForm.style.display = ''; signupFormEl.style.display = 'none'; loginError.style.display = 'none'; });
    signupTab.addEventListener('click', () => { signupTab.className = 'tab-active'; signinTab.className = ''; signupFormEl.style.display = ''; signinForm.style.display = 'none'; loginError.style.display = 'none'; });
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = document.getElementById('login-email').value.trim();
    const password = document.getElementById('login-password').value;
    if (!email || !password) {
      loginError.textContent = 'Enter email and password';
      loginError.style.display = 'block';
      return;
    }
    if (DEV_MODE) {
      showApp({ email, id: 'dev-user' });
      onAuthenticated();
      return;
    }
    try {
      const { data, error } = await _supabase.auth.signInWithPassword({ email, password });
      if (error) throw error;
      showApp(data.user);
      onAuthenticated();
    } catch (err) {
      loginError.textContent = err.message || 'Sign in failed';
      loginError.style.display = 'block';
    }
  });

  const registerForm = document.getElementById('signup-form');
  if (registerForm) {
    registerForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = document.getElementById('signup-email').value.trim();
      const password = document.getElementById('signup-password').value;
      const fullName = document.getElementById('signup-name').value.trim();
      if (!email || !password || !fullName) {
        loginError.textContent = 'Fill in all fields';
        loginError.style.display = 'block';
        return;
      }
      if (DEV_MODE) {
        showApp({ email, id: 'dev-user', full_name: fullName });
        onAuthenticated();
        return;
      }
      try {
        const { data, error } = await _supabase.auth.signUp({ email, password, options: { data: { full_name: fullName } } });
        if (error) throw error;
        showApp(data.user);
        onAuthenticated();
      } catch (err) {
        loginError.textContent = err.message || 'Sign up failed';
        loginError.style.display = 'block';
      }
    });
  }

  if (DEV_MODE) {
    showLogin();
  } else {
    const { data } = await _supabase.auth.getSession();
    if (data?.session) {
      showApp(data.session.user);
      onAuthenticated();
    } else {
      showLogin();
    }
  }
}