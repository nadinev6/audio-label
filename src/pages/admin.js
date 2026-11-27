import { api } from '../api.js';

export async function renderAdmin() {
  const app = document.getElementById('root');
  const hash = window.location.hash;
  if (hash.startsWith('#/admin/payouts')) {
    return renderPayouts();
  }
  if (hash.startsWith('#/admin/manifest')) {
    return renderManifest();
  }

  app.innerHTML = `<p class="empty-state">Loading dashboard...</p>`;

  try {
    const stats = await api.admin.stats();
    const completion = await api.admin.completion();

    app.innerHTML = `
      <div class="admin-page">
        <div class="page-header">
          <h2>Agency Dashboard</h2>
        </div>

        <div class="stats-grid">
          <div class="stat-card">
            <div class="stat-value">${stats.total_contributors}</div>
            <div class="stat-label">Contributors</div>
          </div>
          <div class="stat-card">
            <div class="stat-value">${stats.total_projects}</div>
            <div class="stat-label">Active Projects</div>
          </div>
          <div class="stat-card">
            <div class="stat-value">${stats.total_tasks}</div>
            <div class="stat-label">Total Tasks</div>
          </div>
          <div class="stat-card">
            <div class="stat-value">${stats.completion_pct}%</div>
            <div class="stat-label">Overall Completion</div>
          </div>
        </div>

        <div class="section">
          <div class="section-header">
            <h3>Project Completion</h3>
            <a href="#/admin/payouts" class="btn btn-sm btn-ghost">View Payouts</a>
          </div>
          <table class="task-table" id="completion-table">
            <thead>
              <tr>
                <th>Project</th>
                <th>Client</th>
                <th>Total</th>
                <th>Pending</th>
                <th>In Progress</th>
                <th>Submitted</th>
                <th>Approved</th>
                <th>%</th>
                <th></th>
              </tr>
            </thead>
            <tbody id="completion-tbody"></tbody>
          </table>
        </div>

        <div class="admin-cards">
          <div class="card manifest-card">
            <div class="card-body">
              <div class="card-title">Generate Client Manifest</div>
              <div class="card-subtitle">Package approved work into a structured JSON manifest</div>
              <form id="manifest-form" class="form-inline">
                <div class="input-group">
                  <label for="manifest-project">Project</label>
                  <select id="manifest-project" required>
                    <option value="">Select project...</option>
                    ${completion.projects.map(p => `<option value="${p.id}">${escHtml(p.name)}</option>`).join('')}
                  </select>
                </div>
                <div class="input-group">
                  <label class="checkbox-label">
                    <input type="checkbox" id="manifest-include-contributors" checked /> Include contributor details
                  </label>
                  <label class="checkbox-label">
                    <input type="checkbox" id="manifest-package-zip" /> ZIP bundle
                  </label>
                </div>
                <button type="submit" class="btn btn-primary">Generate Manifest</button>
              </form>
              <pre id="manifest-result" class="code-block" style="max-height:300px;overflow:auto"></pre>
            </div>
          </div>
        </div>
      </div>
    `;

    const tbody = document.getElementById('completion-tbody');
    for (const p of completion.projects) {
      const total = p.total_tasks || 0;
      const approved = p.approved || 0;
      const pct = total > 0 ? Math.round(approved / total * 100) : 0;
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td><a href="#/projects/${p.id}">${escHtml(p.name)}</a></td>
        <td class="text-muted">${escHtml(p.client_name) || '—'}</td>
        <td>${total}</td>
        <td>${p.pending || 0}</td>
        <td>${p.in_progress || 0}</td>
        <td>${p.submitted || 0}</td>
        <td>${p.approved || 0}</td>
        <td><strong>${pct}%</strong></td>
        <td><a href="#/admin/manifest?project=${p.id}" class="btn btn-sm btn-ghost">Manifest</a></td>
      `;
      tbody.appendChild(tr);
    }

    document.getElementById('manifest-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const projectId = document.getElementById('manifest-project').value;
      const includeContribs = document.getElementById('manifest-include-contributors').checked;
      const packageZip = document.getElementById('manifest-package-zip').checked;
      if (!projectId) return;
      const result = await api.admin.generateManifest({
        project_id: projectId,
        include_contributors: includeContribs,
        include_annotations: true,
        package_format: packageZip ? 'zip' : 'json',
        include_audio: packageZip,
      });
      const payload = result.download_url
        ? `Package: ${result.package_name}\n\n${JSON.stringify(result.manifest, null, 2)}`
        : JSON.stringify(result.manifest, null, 2);
      document.getElementById('manifest-result').textContent = payload;
    });
  } catch (err) {
    console.error('Admin dashboard error:', err);
    app.innerHTML = `<div class="admin-page"><p class="empty-state">Error loading dashboard: ${escHtml(err.message)}</p></div>`;
  }
}

async function renderPayouts() {
  const app = document.getElementById('root');
  app.innerHTML = `<p class="empty-state">Loading payouts...</p>`;
  try {
    const data = await api.admin.payouts({});
    app.innerHTML = `
      <div class="admin-page">
        <a href="#/admin" class="back-link">← Dashboard</a>
        <div class="page-header">
          <h2>Payouts</h2>
          <button class="btn btn-sm btn-ghost" id="btn-export-csv">Export CSV</button>
        </div>
        <table class="task-table">
          <thead>
            <tr>
              <th>Project</th>
              <th>Contributor</th>
              <th>Email</th>
              <th>Model</th>
              <th>Rate</th>
              <th>Completed</th>
              <th>Amount</th>
              <th>Currency</th>
            </tr>
          </thead>
          <tbody>
            ${data.payouts.length === 0 ? '<tr><td colspan="8" class="empty-state">No payouts yet</td></tr>' : ''}
            ${data.payouts.map(p => `
              <tr>
                <td>${escHtml(p.project_name)}</td>
                <td>${escHtml(p.contributor_name) || '—'}</td>
                <td class="text-muted">${escHtml(p.contributor_email) || '—'}</td>
                <td><span class="badge">${p.payout_model}</span></td>
                <td>${p.payout_rate}</td>
                <td>${p.completed_tasks}</td>
                <td><strong>${p.calculated_amount}</strong></td>
                <td>${p.payout_currency}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
        <p class="text-muted" style="margin-top:1rem">
          Total: <strong>${data.payouts.reduce((s, p) => s + p.calculated_amount, 0).toFixed(2)}</strong>
        </p>
      </div>
    `;

    document.getElementById('btn-export-csv')?.addEventListener('click', () => {
      const headers = ['Project','Contributor','Email','Model','Rate','Completed','Amount','Currency'];
      const rows = data.payouts.map(p => [p.project_name, p.contributor_name, p.contributor_email, p.payout_model, p.payout_rate, p.completed_tasks, p.calculated_amount, p.payout_currency]);
      const csv = [headers, ...rows].map(r => r.map(v => `"${String(v).replace(/"/g,'""')}"`).join(',')).join('\n');
      const blob = new Blob([csv], { type: 'text/csv' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'payouts.csv';
      a.click();
    });
  } catch (err) {
    app.innerHTML = `<div class="admin-page"><p class="empty-state">Error loading payouts: ${escHtml(err.message)}</p></div>`;
  }
}

async function renderManifest() {
  const app = document.getElementById('root');
  const params = new URLSearchParams(window.location.hash.split('?')[1] || '');
  const projectId = params.get('project');
  if (!projectId) {
    app.innerHTML = `<div class="admin-page"><a href="#/admin" class="back-link">← Dashboard</a><p class="empty-state">No project specified</p></div>`;
    return;
  }
  app.innerHTML = `<p class="empty-state">Generating manifest...</p>`;
  try {
    const result = await api.admin.generateManifest({
      project_id: projectId,
      include_contributors: true,
      include_annotations: true,
      package_format: 'zip',
      include_audio: true,
    });
    const packageName = result.package_name || `manifest-${projectId}.json`;
    app.innerHTML = `
      <div class="admin-page">
        <a href="#/admin" class="back-link">← Dashboard</a>
        <div class="page-header">
          <h2>Manifest: ${escHtml(result.manifest.project_name)}</h2>
          <button class="btn btn-sm btn-primary" id="btn-download-manifest">Download ${escHtml(packageName)}</button>
        </div>
        <p class="text-muted">${result.manifest.total_tasks} approved tasks · Generated ${new Date(result.manifest.generated_at).toLocaleString()} · ${result.download_url ? 'ZIP package ready' : 'JSON only'}</p>
        <pre class="code-block" style="max-height:500px;overflow:auto">${escHtml(JSON.stringify(result.manifest, null, 2))}</pre>
      </div>
    `;
    document.getElementById('btn-download-manifest').addEventListener('click', async () => {
      if (result.download_url) {
        const blob = await api.admin.downloadManifest(result.export_id);
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = packageName;
        a.click();
        return;
      }
      const blob = new Blob([JSON.stringify(result.manifest, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `manifest-${projectId}.json`;
      a.click();
    });
  } catch (err) {
    app.innerHTML = `<div class="admin-page"><p class="empty-state">Error: ${escHtml(err.message)}</p></div>`;
  }
}

function escHtml(s) {
  if (!s) return '';
  const div = document.createElement('div');
  div.textContent = s;
  return div.innerHTML;
}