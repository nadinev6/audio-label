import { api } from '../api.js';

export async function renderRegister() {
  const app = document.getElementById('root');
  const params = new URLSearchParams(window.location.hash.split('?')[1] || '');
  const token = params.get('token');
  const projectId = params.get('project_id');

  if (!token || !projectId) {
    app.innerHTML = `<div class="register-page"><p class="empty-state">Invalid invite link. Missing token or project ID.</p></div>`;
    return;
  }

  app.innerHTML = `
    <div class="register-page">
      <div class="register-card">
        <h2>Accept Invite</h2>
        <p class="text-muted">You've been invited to contribute to a project. Create your account to get started.</p>
        <form id="register-form">
          <div class="input-group">
            <label>Full Name</label>
            <input type="text" id="reg-name" required placeholder="Your full name" />
          </div>
          <div class="input-group">
            <label>Email</label>
            <input type="email" id="reg-email" required placeholder="email@example.com" />
          </div>
          <div class="input-group">
            <label>Password</label>
            <input type="password" id="reg-password" required minlength="6" placeholder="Min 6 characters" />
          </div>
          <div class="input-group">
            <label>Languages / Dialects</label>
            <div id="lang-list"></div>
            <div class="row" style="gap:0.5rem">
              <input type="text" id="reg-language" placeholder="e.g. Yoruba" style="flex:1" />
              <input type="text" id="reg-dialect" placeholder="Dialect (optional)" style="flex:1" />
              <button type="button" class="btn btn-sm btn-ghost" id="btn-add-lang">+</button>
            </div>
          </div>
          <div id="reg-error" class="error-msg"></div>
          <button type="submit" class="btn btn-primary" style="width:100%;margin-top:1rem">Accept Invite & Register</button>
        </form>
      </div>
    </div>
  `;

  const languages = [];
  document.getElementById('btn-add-lang').addEventListener('click', () => {
    const lang = document.getElementById('reg-language').value.trim();
    const dialect = document.getElementById('reg-dialect').value.trim();
    if (!lang) return;
    const entry = { language: lang, dialect, verified: false };
    languages.push(entry);
    document.getElementById('reg-language').value = '';
    document.getElementById('reg-dialect').value = '';
    renderLangList(languages);
  });

  function renderLangList(langs) {
    const el = document.getElementById('lang-list');
    el.innerHTML = langs.map((l, i) =>
      `<span class="badge">${escHtml(l.language)}${l.dialect ? ' (' + escHtml(l.dialect) + ')' : ''} <button class="btn-sm-text" data-idx="${i}">x</button></span>`
    ).join(' ');
    el.querySelectorAll('.btn-sm-text').forEach(b => {
      b.addEventListener('click', () => {
        languages.splice(parseInt(b.dataset.idx), 1);
        renderLangList(languages);
      });
    });
  }

  document.getElementById('register-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('reg-name').value.trim();
    const email = document.getElementById('reg-email').value.trim();
    const password = document.getElementById('reg-password').value;
    if (!name || !email || !password) {
      document.getElementById('reg-error').textContent = 'Fill in all required fields';
      return;
    }
    try {
      const data = await api.invites.accept(projectId, token, {
        email, full_name: name, password, languages,
      });
      window.location.hash = `#/projects/${projectId}`;
    } catch (err) {
      document.getElementById('reg-error').textContent = err.message;
    }
  });
}

function escHtml(s) {
  if (!s) return '';
  const div = document.createElement('div');
  div.textContent = s;
  return div.innerHTML;
}