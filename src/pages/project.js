import { api } from '../api.js';
import { renderReview } from './review.js';

let _projectId = null;
let _project = null;
let _role = null;

export async function renderProject(projectId) {
  _projectId = projectId;
  const app = document.getElementById('root');
  app.innerHTML = `<p class="empty-state">Loading project...</p>`;
  try {
    const data = await api.projects.get(projectId);
    _project = data.project;
    _role = data.role;
    renderOverview();
  } catch (err) {
    console.error('Failed to load project:', err);
    app.innerHTML = `<div class="project-page"><p class="empty-state">Error loading project: ${escHtml(err.message)}</p></div>`;
  }
}

function setActiveTab(tab) {
  document.querySelectorAll('.tab-btn').forEach(b => b.className = 'tab-btn');
  document.querySelectorAll('.tab-panel').forEach(p => p.style.display = 'none');
  const btn = document.getElementById(`tab-${tab}`);
  if (btn) btn.className = 'tab-btn active';
  const panel = document.getElementById(`panel-${tab}`);
  if (panel) panel.style.display = 'block';
}

function renderHeader(tabs) {
  const isAdmin = _role === 'owner' || _role === 'admin';
  return `
    <div class="project-page">
      <a href="#/label-studio" class="back-link">← Back to Label Studio</a>
      <div class="page-header">
        <div>
          <h2>${escHtml(_project.name)}</h2>
          <p class="text-muted">${escHtml(_project.description) || 'No description'}</p>
        </div>
        ${isAdmin ? '<button class="btn btn-ghost" id="btn-edit-project">Settings</button>' : ''}
      </div>
      <div class="tab-bar" id="tab-bar">
        ${tabs.map(t => `<button class="tab-btn${t.active ? ' active' : ''}" id="tab-${t.id}" data-tab="${t.id}">${escHtml(t.label)}</button>`).join('')}
      </div>
      <div id="tab-content">
        ${tabs.map(t => `<div class="tab-panel${t.active ? '' : ''}" id="panel-${t.id}" style="${t.active ? 'display:block' : 'display:none'}"><div id="panel-content-${t.id}"><p class="empty-state">Loading...</p></div></div>`).join('')}
      </div>
    </div>
  `;
}

// ── Overview ───────────────────────────────────────────────────────────────

async function renderOverview() {
  const app = document.getElementById('root');
  const data = await api.projects.get(_projectId);
  const stats = data.stats;
  const pct = stats.total_tasks > 0 ? Math.round((stats.approved / stats.total_tasks) * 100) : 0;
  const isAdmin = _role === 'owner' || _role === 'admin';

  const tabs = [
    { id: 'overview', label: 'Overview', active: true },
    { id: 'collection', label: 'Collection', active: false },
    { id: 'qa', label: 'QA', active: false },
    { id: 'briefs', label: 'Briefs', active: false },
    { id: 'contributors', label: 'Contributors', active: false },
    { id: 'tasks', label: 'Tasks', active: false },
    { id: 'payouts', label: 'Payouts', active: false },
    { id: 'manifest', label: 'Manifest', active: false },
  ];

  app.innerHTML = renderHeader(tabs);

  document.getElementById('panel-content-overview').innerHTML = `
    <div class="stats-grid">
      <div class="stat-card">
        <div class="stat-value">${stats.total_tasks}</div>
        <div class="stat-label">Total Tasks</div>
      </div>
      <div class="stat-card">
        <div class="stat-value">${stats.pending}</div>
        <div class="stat-label">Pending</div>
      </div>
      <div class="stat-card">
        <div class="stat-value">${stats.in_progress}</div>
        <div class="stat-label">In Progress</div>
      </div>
      <div class="stat-card">
        <div class="stat-value">${stats.submitted}</div>
        <div class="stat-label">Submitted</div>
      </div>
      <div class="stat-card">
        <div class="stat-value">${stats.approved}</div>
        <div class="stat-label">Approved</div>
      </div>
      <div class="stat-card stat-card-wide">
        <div class="progress-bar"><div style="width:${pct}%"></div></div>
        <div class="stat-label">${pct}% complete</div>
      </div>
    </div>

    ${isAdmin ? `
    <div class="admin-cards">
      <div class="card">
        <div class="card-body">
          <div class="card-title">Import from Algolia</div>
          <div class="card-subtitle">Pull segments from search index into this project</div>
          <form id="import-form" class="form-inline">
            <input type="number" id="import-limit" value="100" min="1" max="10000" />
            <button type="submit" class="btn btn-primary btn-sm">Import</button>
          </form>
          <div id="import-result"></div>
        </div>
      </div>
      <div class="card">
        <div class="card-body">
          <div class="card-title">Payout Settings</div>
          <div class="card-subtitle">Current: ${_project.payout_model || 'per_task'} @ ${_project.payout_rate || 0} ${_project.payout_currency || 'USD'}</div>
          <button class="btn btn-sm btn-ghost" id="btn-payout-settings">Configure</button>
        </div>
      </div>
      <div class="card">
        <div class="card-body">
          <div class="card-title">Exports</div>
          <div class="card-subtitle">Export approved annotations</div>
          <button class="btn btn-sm btn-primary" id="btn-export">Export Approved</button>
          <div id="export-list"></div>
        </div>
      </div>
    </div>
    ` : ''}

    <div class="section">
      <div class="section-header">
        <h3>Recent Tasks</h3>
        <button class="btn btn-sm btn-ghost" id="btn-view-all-tasks">View All</button>
      </div>
      <div id="overview-task-table">
        <table class="task-table">
          <thead><tr><th>ID</th><th>Type</th><th>Status</th><th>Assigned</th><th>Created</th><th></th></tr></thead>
          <tbody id="overview-tbody"></tbody>
        </table>
      </div>
    </div>
  `;

  loadTaskTable(_projectId, 'overview-tbody');
  if (isAdmin) {
    document.getElementById('import-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const limit = parseInt(document.getElementById('import-limit').value) || 100;
      const result = await api.projects.import_algolia(_projectId, { limit });
      document.getElementById('import-result').innerHTML =
        `<span class="text-success">Imported ${result.imported} of ${result.total} segments</span>`;
    });
    document.getElementById('btn-export').addEventListener('click', async () => {
      await api.exports.create(_projectId, { filters: { status: 'approved' } });
      loadExports(_projectId);
    });
    document.getElementById('btn-payout-settings').addEventListener('click', () => showPayoutSettings());
  }
  document.getElementById('btn-view-all-tasks')?.addEventListener('click', () => { setActiveTab('tasks'); });

  document.getElementById('tab-bar').querySelectorAll('.tab-btn').forEach(b => {
    b.addEventListener('click', () => {
      setActiveTab(b.dataset.tab);
      const tab = b.dataset.tab;
      if (tab === 'collection') renderCollectionPanel();
      if (tab === 'qa') renderQAPanel();
      if (tab === 'briefs') renderBriefsPanel();
      if (tab === 'contributors') renderContributorsPanel();
      if (tab === 'tasks') renderTasksPanel();
      if (tab === 'payouts') renderPayoutsPanel();
      if (tab === 'manifest') renderManifestPanel();
    });
  });
}

// ── QA / Review ───────────────────────────────────────────────────────────

async function renderQAPanel() {
  const panel = document.getElementById('panel-content-qa');
  panel.innerHTML = '<p class="empty-state">Loading QA metrics...</p>';

  try {
    const data = await api.projects.qaStats(_projectId);
    const iaa = data.iaa || {};
    const reviewers = Array.isArray(data.reviewers) ? data.reviewers : [];
    const gold = Array.isArray(data.gold) ? data.gold : [];

    panel.innerHTML = `
      <div class="stats-grid">
        <div class="stat-card">
          <div class="stat-value">${Number(iaa.total_iaa || 0)}</div>
          <div class="stat-label">IAA checks</div>
        </div>
        <div class="stat-card">
          <div class="stat-value">${Number(iaa.avg_agreement || 0).toFixed(2)}</div>
          <div class="stat-label">Avg agreement</div>
        </div>
        <div class="stat-card">
          <div class="stat-value">${Number(iaa.high_agreement || 0)}</div>
          <div class="stat-label">High agreement</div>
        </div>
      </div>

      <div class="section">
        <div class="section-header"><h3>Reviewer throughput</h3></div>
        <table class="task-table">
          <thead>
            <tr><th>Reviewer</th><th>Tasks done</th><th>Avg time</th><th>Gold tasks</th></tr>
          </thead>
          <tbody>
            ${reviewers.length === 0 ? '<tr><td colspan="4" class="empty-state">No reviewer activity yet</td></tr>' : ''}
            ${reviewers.map(r => {
              const goldCount = (gold.find(g => g.user_id === r.user_id) || {}).gold_tasks || 0;
              return `<tr>
                <td>${escHtml(r.user_id || '—')}</td>
                <td>${r.tasks_done || 0}</td>
                <td>${Math.round((Number(r.avg_time_ms || 0) || 0) / 60000 * 10) / 10} min</td>
                <td>${goldCount}</td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>
    `;
  } catch (err) {
    panel.innerHTML = `<p class="empty-state">Error: ${escHtml(err.message)}</p>`;
  }
}

// ── Collection ─────────────────────────────────────────────────────────────

async function renderCollectionPanel() {
  const panel = document.getElementById('panel-content-collection');
  const isAdmin = _role === 'owner' || _role === 'admin';
  panel.innerHTML = `<p class="empty-state">Loading collection queue...</p>`;

  try {
    const data = await api.tasks.list(_projectId, { task_type: 'collection', limit: 50 });
    const tasks = Array.isArray(data.tasks) ? data.tasks : [];

    panel.innerHTML = `
      <div class="section-header">
        <h3>Collection Queue (${tasks.length})</h3>
        ${isAdmin ? '<button class="btn btn-sm btn-primary" id="btn-create-collection">+ New Sample</button>' : ''}
      </div>
      ${tasks.length === 0 ? '<p class="empty-state">No collection tasks yet. Use this queue to stage contributor prompts and recording briefs.</p>' : ''}
      <div class="card-grid">
        ${tasks.map(task => {
          const seg = task.segment_data || {};
          return `
            <div class="card">
              <div class="card-body">
                <div class="card-title">${escHtml(seg.prompt || seg.title || task.segment_id || 'Collection sample')}</div>
                <div class="card-subtitle">${escHtml(task.segment_id || 'No segment ID')}</div>
                <div class="card-meta">
                  <span class="badge badge-${task.task_type}">${escHtml(task.task_type)}</span>
                  <span>${escHtml(task.status || 'pending')}</span>
                </div>
                <p class="text-muted">${escHtml((seg.metadata && (seg.metadata.language || seg.metadata.domain)) || 'Language and domain not set')}</p>
                <div class="card-actions">
                  <a href="#/projects/${_projectId}/review/${task.id}" class="btn btn-sm btn-ghost">Open</a>
                </div>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `;

    if (isAdmin) {
      document.getElementById('btn-create-collection')?.addEventListener('click', () => showCollectionForm());
    }
  } catch (err) {
    panel.innerHTML = `<p class="empty-state">Error: ${escHtml(err.message)}</p>`;
  }
}

function showCollectionForm() {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `
    <div class="modal">
      <h3>Create Collection Task</h3>
      <form id="collection-form">
        <div class="input-group">
          <label>Sample ID</label>
          <input type="text" id="collection-segment-id" required placeholder="segment-001" />
        </div>
        <div class="input-group">
          <label>Prompt / Recording brief</label>
          <textarea id="collection-prompt" rows="3" required placeholder="Describe what the contributor should record..."></textarea>
        </div>
        <div class="form-row">
          <div class="input-group">
            <label>Language</label>
            <input type="text" id="collection-language" placeholder="Swahili" />
          </div>
          <div class="input-group">
            <label>Domain</label>
            <input type="text" id="collection-domain" placeholder="conversation" />
          </div>
        </div>
        <div class="input-group">
          <label>Target transcript</label>
          <textarea id="collection-transcript" rows="2" placeholder="Optional reference transcript for the contributor"></textarea>
        </div>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" id="cancel-collection">Cancel</button>
          <button type="submit" class="btn btn-primary">Create task</button>
        </div>
      </form>
    </div>
  `;

  document.body.appendChild(overlay);
  overlay.querySelector('#cancel-collection').addEventListener('click', () => overlay.remove());
  overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
  overlay.querySelector('#collection-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const payload = {
      segment_id: overlay.querySelector('#collection-segment-id').value.trim(),
      task_type: 'collection',
      status: 'pending',
      prompt: overlay.querySelector('#collection-prompt').value.trim(),
      segment_data: {
        prompt: overlay.querySelector('#collection-prompt').value.trim(),
        transcript: overlay.querySelector('#collection-transcript').value.trim(),
        metadata: {
          language: overlay.querySelector('#collection-language').value.trim(),
          domain: overlay.querySelector('#collection-domain').value.trim(),
          task_type: 'collection',
        },
      },
      priority: 0,
    };

    if (!payload.segment_id || !payload.prompt) return;
    await api.tasks.create(_projectId, payload);
    overlay.remove();
    renderCollectionPanel();
  });
}

// ── Briefs ─────────────────────────────────────────────────────────────────

async function renderBriefsPanel() {
  const panel = document.getElementById('panel-content-briefs');
  panel.innerHTML = `<p class="empty-state">Loading briefs...</p>`;
  const isAdmin = _role === 'owner' || _role === 'admin';
  try {
    const data = await api.briefs.list(_projectId);
    panel.innerHTML = `
      <div class="section-header">
        <h3>Briefs (${data.briefs.length})</h3>
        ${isAdmin ? '<button class="btn btn-sm btn-primary" id="btn-create-brief">+ New Brief</button>' : ''}
      </div>
      ${data.briefs.length === 0 ? '<p class="empty-state">No briefs yet. Briefs group tasks from an external platform (e.g. Spirelight).</p>' : ''}
      <div class="card-grid" id="brief-list">
        ${data.briefs.map(b => `
          <div class="card" data-id="${b.id}">
            <div class="card-body">
              <div class="card-title">${escHtml(b.title)}</div>
              <div class="card-subtitle">${escHtml(b.description) || 'No description'}</div>
              ${b.external_url ? `<a href="${escHtml(b.external_url)}" target="_blank" class="text-muted">External link ↗</a>` : ''}
              <div class="card-meta">
                <span class="badge">${b.status}</span>
                <span>${b.total_tasks || 0} tasks · ${b.completed_tasks || 0} done</span>
              </div>
              ${isAdmin ? `<div class="card-actions"><button class="btn btn-sm btn-ghost" data-action="edit" data-id="${b.id}">Edit</button><button class="btn btn-sm btn-danger" data-action="delete" data-id="${b.id}">Delete</button></div>` : ''}
            </div>
          </div>
        `).join('')}
      </div>
    `;

    if (isAdmin) {
      document.getElementById('btn-create-brief').addEventListener('click', () => showBriefForm(null));
      panel.querySelectorAll('[data-action="edit"]').forEach(b => {
        b.addEventListener('click', () => showBriefForm(b.dataset.id));
      });
      panel.querySelectorAll('[data-action="delete"]').forEach(b => {
        b.addEventListener('click', async () => {
          if (confirm('Delete this brief?')) {
            await api.briefs.del(b.dataset.id);
            renderBriefsPanel();
          }
        });
      });
    }
  } catch (err) {
    panel.innerHTML = `<p class="empty-state">Error: ${escHtml(err.message)}</p>`;
  }
}

function showBriefForm(briefId) {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  const isEdit = !!briefId;
  overlay.innerHTML = `
    <div class="modal">
      <h3>${isEdit ? 'Edit Brief' : 'New Brief'}</h3>
      <form id="brief-form">
        <div class="input-group">
          <label>Title</label>
          <input type="text" id="brief-title" required placeholder="e.g. Yoruba Transcription Batch 1" />
        </div>
        <div class="input-group">
          <label>Description</label>
          <textarea id="brief-desc" rows="2" placeholder="Instructions or notes for this brief"></textarea>
        </div>
        <div class="input-group">
          <label>External URL (e.g. Spirelight task link)</label>
          <input type="url" id="brief-url" placeholder="https://spirelight.ai/tasks/..." />
        </div>
        <div class="input-group">
          <label>External ID</label>
          <input type="text" id="brief-ext-id" placeholder="Reference ID on external platform" />
        </div>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" id="cancel-brief">Cancel</button>
          <button type="submit" class="btn btn-primary">${isEdit ? 'Save' : 'Create'}</button>
        </div>
      </form>
    </div>
  `;
  document.body.appendChild(overlay);
  overlay.querySelector('#cancel-brief').addEventListener('click', () => overlay.remove());
  overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });

  if (isEdit) {
    api.briefs.get(briefId).then(b => {
      const brief = b.brief;
      overlay.querySelector('#brief-title').value = brief.title;
      overlay.querySelector('#brief-desc').value = brief.description || '';
      overlay.querySelector('#brief-url').value = brief.external_url || '';
      overlay.querySelector('#brief-ext-id').value = brief.external_id || '';
    });
  }

  overlay.querySelector('#brief-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = {
      title: overlay.querySelector('#brief-title').value.trim(),
      description: overlay.querySelector('#brief-desc').value.trim(),
      external_url: overlay.querySelector('#brief-url').value.trim(),
      external_id: overlay.querySelector('#brief-ext-id').value.trim(),
    };
    if (isEdit) {
      await api.briefs.update(briefId, data);
    } else {
      await api.briefs.create(_projectId, data);
    }
    overlay.remove();
    renderBriefsPanel();
  });
}

// ── Contributors ───────────────────────────────────────────────────────────

async function renderContributorsPanel() {
  const panel = document.getElementById('panel-content-contributors');
  panel.innerHTML = `<p class="empty-state">Loading contributors...</p>`;
  const isAdmin = _role === 'owner' || _role === 'admin';
  try {
    const data = await api.projectContributors.list(_projectId);
    const ndaData = await api.nda.get(_projectId);
    const ndaText = ndaData.nda?.nda_text || '';
    panel.innerHTML = `
      <div class="section-header">
        <h3>Contributors (${data.contributors.length})</h3>
        ${isAdmin ? '<button class="btn btn-sm btn-primary" id="btn-generate-invite">+ Invite</button>' : ''}
      </div>

      ${isAdmin && data.contributors.length === 0 ? '<p class="empty-state">No contributors yet. Generate an invite link to add them.</p>' : ''}

      ${isAdmin ? '<div id="invite-result" style="display:none" class="invite-result"></div>' : ''}

      <table class="task-table">
        <thead>
          <tr>
            <th>Name</th>
            <th>Email</th>
            <th>Languages</th>
            <th>Status</th>
            <th>NDA Signed</th>
            <th>Language Verified</th>
            ${isAdmin ? '<th>Actions</th>' : ''}
          </tr>
        </thead>
        <tbody>
          ${data.contributors.map(c => {
            const langs = c.languages || [];
            const langStr = Array.isArray(langs) ? langs.map(l => l.language || l).join(', ') : '';
            return `<tr>
              <td>${escHtml(c.full_name) || '—'}</td>
              <td class="text-muted">${escHtml(c.email) || '—'}</td>
              <td class="text-muted">${escHtml(langStr) || '—'}</td>
              <td><span class="badge badge-${c.status}">${escHtml(c.status || c.contributor_status)}</span></td>
              <td>${c.nda_signed_at ? '✓ Signed' : '—'}</td>
              <td>${c.language_verified ? '✓' : '—'}</td>
              ${isAdmin ? `<td>
                ${!c.language_verified ? `<button class="btn btn-sm btn-ghost" data-action="verify-lang" data-id="${c.contributor_id}" data-pcid="${c.id}">Verify Lang</button>` : ''}
                ${!c.nda_signed_at ? `<button class="btn btn-sm btn-ghost" data-action="mark-nda" data-id="${c.contributor_id}">Mark NDA</button>` : ''}
              </td>` : ''}
            </tr>`;
          }).join('')}
        </tbody>
      </table>

      ${ndaText ? `
      <div class="section">
        <div class="section-header">
          <h3>NDA Agreement</h3>
        </div>
        <div class="nda-view">
          <pre>${escHtml(ndaText)}</pre>
          <button class="btn btn-sm btn-primary" id="btn-sign-nda">${data.contributors.some?.(c => c.nda_signed_at) ? 'Re-sign' : 'Sign NDA'}</button>
        </div>
      </div>
      ` : ''}
    `;

    if (isAdmin) {
      document.getElementById('btn-generate-invite').addEventListener('click', async () => {
        const result = await api.invites.create(_projectId);
        const el = document.getElementById('invite-result');
        el.style.display = 'block';
        el.innerHTML = `
          <p><strong>Invite link generated:</strong></p>
          <div class="copy-field">
            <input type="text" value="${result.invite_url}" readonly id="invite-url-field" />
            <button class="btn btn-sm btn-primary" id="btn-copy-invite">Copy</button>
          </div>
        `;
        document.getElementById('btn-copy-invite').addEventListener('click', () => {
          navigator.clipboard.writeText(result.invite_url);
        });
      });

      panel.querySelectorAll('[data-action="verify-lang"]').forEach(b => {
        b.addEventListener('click', async () => {
          await api.projectContributors.update(_projectId, b.dataset.id, { status: 'verified' });
          renderContributorsPanel();
        });
      });
      panel.querySelectorAll('[data-action="mark-nda"]').forEach(b => {
        b.addEventListener('click', async () => {
          await api.nda.sign(_projectId);
          renderContributorsPanel();
        });
      });
    }
  } catch (err) {
    panel.innerHTML = `<p class="empty-state">Error loading contributors: ${escHtml(err.message)}</p>`;
  }
}

// ── Tasks ──────────────────────────────────────────────────────────────────

async function renderTasksPanel() {
  const panel = document.getElementById('panel-content-tasks');
  const isAdmin = _role === 'owner' || _role === 'admin';
  panel.innerHTML = `
    <div class="section-header">
      <h3>All Tasks</h3>
      <div class="header-actions">
        <button class="btn btn-sm btn-ghost" id="btn-refresh-tasks">Refresh</button>
        ${isAdmin ? '<button class="btn btn-sm btn-ghost" id="btn-bulk-assign">Bulk Assign</button>' : ''}
      </div>
    </div>
    <table class="task-table" id="full-task-table">
      <thead>
        <tr>
          ${isAdmin ? '<th><input type="checkbox" id="select-all-tasks" /></th>' : ''}
          <th>ID</th>
          <th>Type</th>
          <th>Status</th>
          <th>Assigned To</th>
          <th>Brief</th>
          <th>Created</th>
          <th></th>
        </tr>
      </thead>
      <tbody id="tasks-tbody"></tbody>
    </table>
  `;
  loadTaskTable(_projectId, 'tasks-tbody', true, isAdmin);

  if (isAdmin) {
    document.getElementById('btn-bulk-assign').addEventListener('click', () => showBulkAssignForm());
    document.getElementById('select-all-tasks').addEventListener('change', (e) => {
      const checked = e.target.checked;
      document.querySelectorAll('.task-checkbox').forEach(cb => cb.checked = checked);
    });
  }
}

// ── Payouts ────────────────────────────────────────────────────────────────

async function renderPayoutsPanel() {
  const panel = document.getElementById('panel-content-payouts');
  panel.innerHTML = `<p class="empty-state">Loading payouts...</p>`;
  try {
    const data = await api.admin.payouts({ project_id: _projectId });
    const isAdmin = _role === 'owner' || _role === 'admin';
    panel.innerHTML = `
      <div class="section-header">
        <h3>Payouts</h3>
        ${isAdmin ? '<button class="btn btn-sm btn-ghost" id="btn-setup-payout">Settings</button>' : ''}
      </div>
      <table class="task-table">
        <thead>
          <tr>
            <th>Contributor</th>
            <th>Model</th>
            <th>Rate</th>
            <th>Completed</th>
            <th>Audio (min)</th>
            <th>Words</th>
            <th>Amount</th>
          </tr>
        </thead>
        <tbody>
          ${data.payouts.length === 0 ? '<tr><td colspan="7" class="empty-state">No payouts yet</td></tr>' : ''}
          ${data.payouts.map(p => `
            <tr>
              <td>${escHtml(p.contributor_name) || escHtml(p.contributor_email) || '—'}</td>
              <td><span class="badge">${p.payout_model}</span></td>
              <td>${p.payout_rate}</td>
              <td>${p.completed_tasks}</td>
              <td>${Math.round(p.total_audio_sec / 60 * 10) / 10}</td>
              <td>${p.total_words}</td>
              <td><strong>${p.calculated_amount} ${p.payout_currency}</strong></td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `;
    if (isAdmin) {
      document.getElementById('btn-setup-payout')?.addEventListener('click', () => showPayoutSettings());
    }
  } catch (err) {
    panel.innerHTML = `<p class="empty-state">Error: ${escHtml(err.message)}</p>`;
  }
}

function showPayoutSettings() {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `
    <div class="modal">
      <h3>Payout Settings</h3>
      <form id="payout-settings-form">
        <div class="input-group">
          <label>Payout Model</label>
          <select id="ps-model">
            <option value="per_task" ${_project.payout_model === 'per_task' ? 'selected' : ''}>Per Task</option>
            <option value="per_audio_minute" ${_project.payout_model === 'per_audio_minute' ? 'selected' : ''}>Per Audio Minute</option>
            <option value="per_word" ${_project.payout_model === 'per_word' ? 'selected' : ''}>Per Word</option>
          </select>
        </div>
        <div class="input-group">
          <label>Rate</label>
          <input type="number" id="ps-rate" step="0.01" min="0" value="${_project.payout_rate || 0}" />
        </div>
        <div class="input-group">
          <label>Currency</label>
          <select id="ps-currency">
            <option value="USD" ${_project.payout_currency === 'USD' ? 'selected' : ''}>USD</option>
            <option value="EUR" ${_project.payout_currency === 'EUR' ? 'selected' : ''}>EUR</option>
            <option value="NGN" ${_project.payout_currency === 'NGN' ? 'selected' : ''}>NGN</option>
          </select>
        </div>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" id="cancel-ps">Cancel</button>
          <button type="submit" class="btn btn-primary">Save</button>
        </div>
      </form>
    </div>
  `;
  document.body.appendChild(overlay);
  overlay.querySelector('#cancel-ps').addEventListener('click', () => overlay.remove());
  overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
  overlay.querySelector('#payout-settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    await api.projects.update(_projectId, {
      payout_model: overlay.querySelector('#ps-model').value,
      payout_rate: parseFloat(overlay.querySelector('#ps-rate').value),
      payout_currency: overlay.querySelector('#ps-currency').value,
    });
    overlay.remove();
    _project = await (await api.projects.get(_projectId)).project;
  });
}

// ── Manifest ──────────────────────────────────────────────────────────────

async function renderManifestPanel() {
  const panel = document.getElementById('panel-content-manifest');
  panel.innerHTML = `
    <div class="section-header">
      <h3>Client Manifest</h3>
    </div>
    <p class="text-muted">Generate a structured JSON manifest or a zip package with transcripts and audio files.</p>
    <form id="manifest-gen-form">
      <label class="checkbox-label">
        <input type="checkbox" id="manifest-include-contrib" checked /> Include contributor details
      </label>
      <label class="checkbox-label">
        <input type="checkbox" id="manifest-package-zip" /> Package as ZIP bundle
      </label>
      <button type="submit" class="btn btn-primary">Generate Manifest</button>
    </form>
    <div id="manifest-result-panel"></div>

    <div class="section" style="margin-top: 2rem;">
      <div class="section-header">
        <h3>Package Approved Tasks as Dataset</h3>
      </div>
      <form id="dataset-package-form" class="form-inline">
        <div class="input-group">
          <label>Dataset name</label>
          <input id="dataset-package-name" type="text" placeholder="e.g. Swahili CRUD v2.1" />
        </div>
        <div class="input-group">
          <label>Version</label>
          <input id="dataset-package-version" type="text" value="v1" />
        </div>
        <div class="input-group">
          <label>Release notes</label>
          <input id="dataset-package-notes" type="text" placeholder="Initial release" />
        </div>
        <label class="checkbox-label">
          <input type="checkbox" id="dataset-package-audio" /> Include audio files
        </label>
        <button type="submit" class="btn btn-primary">Package Dataset</button>
      </form>
      <div id="dataset-package-result"></div>
      <div id="dataset-package-list" style="margin-top:1rem;"></div>
    </div>
  `;

  await renderProjectDatasetList();

  document.getElementById('manifest-gen-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const includeContrib = document.getElementById('manifest-include-contrib').checked;
    const packageZip = document.getElementById('manifest-package-zip').checked;
    const result = await api.admin.generateManifest({
      project_id: _projectId,
      include_contributors: includeContrib,
      include_annotations: true,
      package_format: packageZip ? 'zip' : 'json',
      include_audio: packageZip,
    });
    const packageName = result.package_name || 'manifest.json';
    const actions = result.download_url
      ? `<button class="btn btn-sm btn-primary" id="btn-dl-manifest">Download ${escHtml(packageName)}</button>`
      : `<button class="btn btn-sm btn-primary" id="btn-dl-manifest">Download JSON</button>`;
    document.getElementById('manifest-result-panel').innerHTML = `
      <p class="text-success">Manifest generated — ${result.manifest.total_tasks} approved tasks</p>
      ${actions}
      <pre class="code-block" style="max-height:400px;overflow:auto">${escHtml(JSON.stringify(result.manifest, null, 2))}</pre>
    `;
    document.getElementById('btn-dl-manifest').addEventListener('click', async () => {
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
      a.download = `manifest-${_projectId}.json`;
      a.click();
    });
  });

  document.getElementById('dataset-package-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('dataset-package-name').value.trim();
    const version = document.getElementById('dataset-package-version').value.trim() || 'v1';
    const releaseNotes = document.getElementById('dataset-package-notes').value.trim();
    const includeAudio = document.getElementById('dataset-package-audio').checked;
    const dataset = await api.datasets.package(_projectId, {
      name: name || `${_project.name} dataset`,
      version,
      description: `Auto-packaged dataset for ${_project.name}.`,
      status: 'ready',
      release_notes: releaseNotes,
      include_audio: includeAudio,
    });
    const datasetInfo = dataset.dataset || dataset;
    document.getElementById('dataset-package-result').innerHTML = `
      <p class="text-success">Dataset packaged as ${escHtml(datasetInfo.name || name || 'dataset')} (${escHtml(datasetInfo.version || version)})</p>
      ${datasetInfo.download_url ? `<button class="btn btn-sm btn-primary" id="btn-dl-dataset">Download package</button>` : ''}
    `;
    if (datasetInfo.download_url) {
      const button = document.getElementById('btn-dl-dataset');
      button?.addEventListener('click', async () => {
        const blob = await api.datasets.download(datasetInfo.id);
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = datasetInfo.package_name || `${(datasetInfo.name || 'dataset').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${version}.zip`;
        a.click();
      });
    }
    await renderProjectDatasetList();
  });
}

async function renderProjectDatasetList() {
  const root = document.getElementById('dataset-package-list');
  if (!root) return;
  try {
    const data = await api.datasets.listForProject(_projectId);
    const datasets = Array.isArray(data.datasets) ? data.datasets : [];
    if (datasets.length === 0) {
      root.innerHTML = '<p class="empty-state">No packaged datasets yet.</p>';
      return;
    }
    root.innerHTML = `
      <div class="section-header"><h4>Dataset history</h4></div>
      <div class="card-grid">
        ${datasets.map(dataset => {
          const metadata = dataset.metadata || {};
          const packageName = metadata.package_name || '';
          const downloadUrl = metadata.download_url || '';
          return `
            <div class="card">
              <div class="card-body">
                <div class="card-title">${escHtml(dataset.name || 'Dataset')}</div>
                <div class="card-subtitle">${escHtml(dataset.description || 'No description')}</div>
                <div class="card-meta">
                  <span class="badge">${escHtml(dataset.status || 'draft')}</span>
                  <span class="badge badge-ghost">v${escHtml(String(dataset.version || dataset.schema_version || '1'))}</span>
                </div>
                <div class="text-muted">${escHtml((dataset.language || 'Unknown') + (dataset.region ? ` · ${dataset.region}` : ''))}</div>
                <div class="text-muted">Samples: ${Number(dataset.sample_count || 0)}</div>
                ${packageName ? `<button class="btn btn-sm btn-primary" data-project-dataset-download="${dataset.id}" data-package-name="${escHtml(packageName)}">Download ${escHtml(packageName)}</button>` : ''}
                ${downloadUrl ? `<div class="text-muted">Package ready</div>` : ''}
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `;

    root.querySelectorAll('[data-project-dataset-download]').forEach(button => {
      button.addEventListener('click', async () => {
        const datasetId = button.getAttribute('data-project-dataset-download');
        const blob = await api.datasets.download(datasetId);
        const packageName = button.getAttribute('data-package-name') || 'dataset.zip';
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = packageName;
        a.click();
      });
    });
  } catch (err) {
    root.innerHTML = `<p class="empty-state">Error loading dataset history: ${escHtml(err.message)}</p>`;
  }
}

// ── Bulk Assign ────────────────────────────────────────────────────────────

function showBulkAssignForm() {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `
    <div class="modal">
      <h3>Bulk Assign Tasks</h3>
      <form id="bulk-assign-form">
        <div class="input-group">
          <label>Contributor</label>
          <select id="ba-contributor" required>
            <option value="">Select contributor...</option>
          </select>
        </div>
        <div class="input-group">
          <label>Brief (optional)</label>
          <select id="ba-brief">
            <option value="">Any</option>
          </select>
        </div>
        <p class="text-muted">Assigns all selected tasks (check boxes in Tasks tab).</p>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" id="cancel-ba">Cancel</button>
          <button type="submit" class="btn btn-primary">Assign</button>
        </div>
      </form>
    </div>
  `;
  document.body.appendChild(overlay);
  overlay.querySelector('#cancel-ba').addEventListener('click', () => overlay.remove());
  overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });

  api.projectContributors.list(_projectId).then(d => {
    const sel = overlay.querySelector('#ba-contributor');
    d.contributors.forEach(c => {
      if (c.contributor_id && c.contributor_id !== '-') {
        sel.innerHTML += `<option value="${c.contributor_id}">${escHtml(c.full_name) || c.email || c.contributor_id}</option>`;
      }
    });
  });
  api.briefs.list(_projectId).then(d => {
    const sel = overlay.querySelector('#ba-brief');
    d.briefs.forEach(b => {
      sel.innerHTML += `<option value="${b.id}">${escHtml(b.title)}</option>`;
    });
  });

  overlay.querySelector('#bulk-assign-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const contributorId = overlay.querySelector('#ba-contributor').value;
    const briefId = overlay.querySelector('#ba-brief').value;
    if (!contributorId) return;
    const selectedTasks = [...document.querySelectorAll('.task-checkbox:checked')].map(cb => cb.value);
    if (selectedTasks.length === 0) {
      alert('Select tasks in the Tasks tab first');
      return;
    }
    await api.assignment.bulkAssign(_projectId, { contributor_id: contributorId, brief_id: briefId || '', task_ids: selectedTasks });
    overlay.remove();
    renderTasksPanel();
  });
}

// ── Helpers ────────────────────────────────────────────────────────────────

async function loadTaskTable(projectId, tbodyId, includeCheckbox, allowReview = false) {
  try {
    const data = await api.tasks.list(projectId, { limit: 50 });
    const tbody = document.getElementById(tbodyId);
    if (!tbody) return;
    tbody.innerHTML = '';
    for (const t of data.tasks) {
      const tr = document.createElement('tr');
      const briefLabel = t.brief_id ? t.brief_id.slice(0, 8) : '—';
      const reviewButtons = allowReview && (t.status === 'submitted' || t.status === 'in_progress')
        ? `<div style="display:flex; gap:6px; flex-wrap:wrap;">
             <button type="button" class="btn btn-sm btn-ghost" data-review-action="approve" data-review-id="${t.id}">Approve</button>
             <button type="button" class="btn btn-sm btn-ghost" data-review-action="reject" data-review-id="${t.id}">Reject</button>
           </div>`
        : '';
      tr.innerHTML = `
        ${includeCheckbox ? `<td><input type="checkbox" class="task-checkbox" value="${t.id}" /></td>` : ''}
        <td class="cell-mono">${escHtml(t.segment_id || t.id.slice(0, 8))}</td>
        <td><span class="badge badge-${t.task_type}">${escHtml(t.task_type)}</span></td>
        <td><span class="status-dot status-${t.status}"></span> ${t.status}</td>
        <td class="text-muted">${t.assigned_to ? escHtml(t.assigned_to.slice(0, 8)) + '...' : (t.assigned_contributor_id ? escHtml(t.assigned_contributor_id.slice(0, 8)) + '...' : '—')}</td>
        <td class="text-muted">${briefLabel}</td>
        <td class="text-muted">${new Date(t.created_at).toLocaleDateString()}</td>
        <td>
          <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
            <a href="#/projects/${projectId}/review/${t.id}" class="btn btn-sm btn-ghost">Review</a>
            ${reviewButtons}
          </div>
        </td>
      `;
      tbody.appendChild(tr);
    }

    if (allowReview) {
      tbody.querySelectorAll('[data-review-action]').forEach((button) => {
        button.addEventListener('click', async () => {
          const taskId = button.dataset.reviewId;
          const status = button.dataset.reviewAction === 'approve' ? 'approved' : 'rejected';
          await api.tasks.review(taskId, { status, notes: `Reviewed via project QA panel (${status})` });
          renderTasksPanel();
        });
      });
    }
  } catch (err) {
    console.error('Failed to load tasks:', err);
  }
}

async function loadExports(projectId) {
  try {
    const data = await api.exports.list(projectId);
    const el = document.getElementById('export-list');
    if (!el) return;
    el.innerHTML = data.exports.length === 0
      ? '<p class="text-muted">No exports yet</p>'
      : data.exports.map(e => `<p class="text-small">${new Date(e.created_at).toLocaleDateString()} — ${e.status} (${e.batch_size} items, ${e.manifest_type || 'annotations'})</p>`).join('');
  } catch {}
}

function escHtml(s) {
  if (!s) return '';
  const div = document.createElement('div');
  div.textContent = s;
  return div.innerHTML;
}