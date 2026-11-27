import { initAuth } from './auth.js';
import { renderLabelStudio } from './pages/label-studio.js';
import { renderReview, renderSpecificTask } from './pages/review.js';
import { renderRegister } from './pages/register.js';
import { renderProject } from './pages/project.js';

const routes = [
  { pattern: /^\/label-studio$/, handler: renderLabelStudio },
  { pattern: /^\/projects\/([a-f0-9-]+)\/review\/([a-f0-9-]+)$/, handler: (m) => renderSpecificTask(m[1], m[2]) },
  { pattern: /^\/projects\/([a-f0-9-]+)\/review$/, handler: (m) => renderReview(m[1]) },
  { pattern: /^\/projects\/([a-f0-9-]+)$/, handler: (m) => renderProject(m[1]) },
  { pattern: /^\/register(\?.*)?$/, handler: () => renderRegister() },
];

function route() {
  const hash = window.location.hash.slice(1) || '/label-studio';
  for (const { pattern, handler } of routes) {
    const m = hash.match(pattern);
    if (m) {
      const chrome = document.getElementById('chrome');
      if (chrome) chrome.style.display = 'flex';
      handler(m);
      return;
    }
  }
  document.getElementById('root').innerHTML = `<p class="empty-state">Page not found: ${escHtml(hash)}</p>`;
}

window.addEventListener('hashchange', route);

window.addEventListener('unhandledrejection', (e) => {
  console.error('Unhandled rejection:', e.reason);
  const root = document.getElementById('root');
  if (root && !root.innerHTML.trim()) {
    root.innerHTML = `<div class="teams-page"><p class="empty-state">Something went wrong: ${escHtml(e.reason?.message || 'Unknown error')}. Check the console for details.</p></div>`;
  }
});

function startApp() {
  if (window.location.hash) {
    route();
  } else {
    window.location.hash = '#/label-studio';
  }
}

function escHtml(s) {
  if (!s) return '';
  const div = document.createElement('div');
  div.textContent = s;
  return div.innerHTML;
}

initAuth(startApp);