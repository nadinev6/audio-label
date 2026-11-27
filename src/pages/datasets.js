import { api } from '../api.js';

export async function renderDatasets() {
  const app = document.getElementById('root');
  app.innerHTML = `<p class="empty-state">Loading dataset catalog...</p>`;

  try {
    const data = await api.datasets.list();
    const datasets = Array.isArray(data.datasets) ? data.datasets : [];

    const teamsData = await api.teams.list();
    const projectOptions = [];
    for (const team of teamsData.teams || []) {
      const projectsData = await api.projects.list(team.id);
      for (const project of projectsData.projects || []) {
        projectOptions.push(project);
      }
    }

    app.innerHTML = `
      <div class="teams-page">
        <div class="page-header">
          <div>
            <h2>Dataset Catalog</h2>
            <p class="text-muted">Package ready-to-train audio collections with consent, quality, and schema metadata.</p>
          </div>
          <button class="btn btn-primary" id="btn-create-dataset">+ New Dataset</button>
        </div>

        <div class="stats-grid">
          <div class="stat-card">
            <div class="stat-value">${datasets.length}</div>
            <div class="stat-label">Total Datasets</div>
          </div>
          <div class="stat-card">
            <div class="stat-value">${datasets.filter(d => d.status === 'ready').length}</div>
            <div class="stat-label">Ready</div>
          </div>
          <div class="stat-card">
            <div class="stat-value">${datasets.reduce((sum, d) => sum + (Number(d.sample_count) || 0), 0)}</div>
            <div class="stat-label">Samples</div>
          </div>
        </div>

        <div class="card-grid" id="dataset-list">
          ${datasets.length === 0 ? '<p class="empty-state">No datasets yet. Package a completed project into a model-ready bundle.</p>' : ''}
        </div>
      </div>
    `;

    const list = document.getElementById('dataset-list');
    for (const dataset of datasets) {
      list.appendChild(createDatasetCard(dataset));
    }

    document.getElementById('btn-create-dataset')?.addEventListener('click', () => showCreateDatasetForm(projectOptions));
  } catch (err) {
    console.error('Failed to load datasets:', err);
    app.innerHTML = `<div class="teams-page"><p class="empty-state">Error loading datasets: ${escHtml(err.message)}</p></div>`;
  }
}

function createDatasetCard(dataset) {
  const card = document.createElement('article');
  card.className = 'card';
  const meta = dataset.metadata || {};
  const packageName = meta.package_name || '';
  card.innerHTML = `
    <div class="card-body">
      <div class="card-title">${escHtml(dataset.name || 'Untitled dataset')}</div>
      <div class="card-subtitle">${escHtml(dataset.description || 'No description')}</div>
      <div class="card-meta">
        <span class="badge">${escHtml(dataset.status || 'draft')}</span>
        <span class="badge badge-ghost">${escHtml(dataset.schema_version || 'v1')}</span>
        <span class="badge badge-ghost">v${escHtml(String(dataset.version || dataset.schema_version || '1'))}</span>
      </div>
      <div class="text-muted">Language: ${escHtml(dataset.language || 'Unknown')}</div>
      <div class="text-muted">Region: ${escHtml(dataset.region || 'Not specified')}</div>
      <div class="text-muted">Samples: ${Number(dataset.sample_count || 0)}</div>
      <div class="text-muted">Quality score: ${(Number(dataset.quality_score || 0)).toFixed(2)} / 1.00</div>
      <div class="text-muted">Consent: ${dataset.consent_required === false ? 'Not required' : 'Required'}</div>
      <div class="card-subtitle">${escHtml(dataset.license || 'restricted')}</div>
      ${packageName ? `<button class="btn btn-sm btn-primary" data-dataset-download="${dataset.id}">Download ${escHtml(packageName)}</button>` : ''}
    </div>
  `;

  const btn = card.querySelector('[data-dataset-download]');
  btn?.addEventListener('click', async () => {
    const blob = await api.datasets.download(dataset.id);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = packageName;
    a.click();
  });
  return card;
}

function showCreateDatasetForm(projectOptions) {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  const projectOptionsHtml = (projectOptions || []).map(project => `<option value="${project.id}">${escHtml(project.name)}</option>`).join('');

  overlay.innerHTML = `
    <div class="modal">
      <h3>Package a Dataset</h3>
      <form id="dataset-form">
        <div class="input-group">
          <label>Project</label>
          <select id="dataset-project" required>
            <option value="">Select a project</option>
            ${projectOptionsHtml || '<option value="">No projects available</option>'}
          </select>
        </div>
        <div class="input-group">
          <label>Dataset name</label>
          <input type="text" id="dataset-name" required placeholder="e.g. Swahili Conversational Audio" />
        </div>
        <div class="input-group">
          <label>Description</label>
          <textarea id="dataset-description" rows="3" placeholder="What does this bundle contain?"></textarea>
        </div>
        <div class="form-row">
          <div class="input-group">
            <label>Language</label>
            <input type="text" id="dataset-language" placeholder="Swahili" />
          </div>
          <div class="input-group">
            <label>Region</label>
            <input type="text" id="dataset-region" placeholder="Nairobi" />
          </div>
        </div>
        <div class="form-row">
          <div class="input-group">
            <label>Schema version</label>
            <input type="text" id="dataset-schema" value="v1" />
          </div>
          <div class="input-group">
            <label>Dataset version</label>
            <input type="text" id="dataset-version" value="v1" />
          </div>
        </div>
        <div class="form-row">
          <div class="input-group">
            <label>Status</label>
            <select id="dataset-status">
              <option value="draft">Draft</option>
              <option value="ready">Ready</option>
              <option value="approved">Approved</option>
            </select>
          </div>
          <div class="input-group">
            <label>Release note</label>
            <input type="text" id="dataset-release-note" placeholder="Initial export package" />
          </div>
        </div>
        <div class="form-row">
          <div class="input-group">
            <label>Sample count</label>
            <input type="number" id="dataset-samples" value="0" min="0" />
          </div>
          <div class="input-group">
            <label>Quality score</label>
            <input type="number" id="dataset-quality" value="0.85" min="0" max="1" step="0.01" />
          </div>
        </div>
        <div class="input-group">
          <label>License</label>
          <select id="dataset-license">
            <option value="restricted">Restricted</option>
            <option value="cc-by">CC-BY</option>
            <option value="commercial">Commercial</option>
          </select>
        </div>
        <label class="checkbox-label">
          <input type="checkbox" id="dataset-consent" checked /> Consent metadata required
        </label>
        <label class="checkbox-label">
          <input type="checkbox" id="dataset-package-approved" /> Package approved tasks from this project
        </label>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" id="cancel-dataset">Cancel</button>
          <button type="submit" class="btn btn-primary">Create Dataset</button>
        </div>
      </form>
    </div>
  `;

  document.body.appendChild(overlay);
  overlay.querySelector('#cancel-dataset').addEventListener('click', () => overlay.remove());
  overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });

  overlay.querySelector('#dataset-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const projectId = document.getElementById('dataset-project').value;
    if (!projectId) {
      alert('Select a project before creating a dataset.');
      return;
    }

    const version = document.getElementById('dataset-version').value.trim() || 'v1';
    const releaseNote = document.getElementById('dataset-release-note').value.trim();
    const allowPackage = document.getElementById('dataset-package-approved').checked;
    const payload = {
      project_id: projectId,
      name: document.getElementById('dataset-name').value.trim(),
      description: document.getElementById('dataset-description').value.trim(),
      language: document.getElementById('dataset-language').value.trim(),
      region: document.getElementById('dataset-region').value.trim(),
      schema_version: document.getElementById('dataset-schema').value.trim() || 'v1',
      version,
      status: document.getElementById('dataset-status').value,
      sample_count: Number(document.getElementById('dataset-samples').value || 0),
      quality_score: Number(document.getElementById('dataset-quality').value || 0),
      license: document.getElementById('dataset-license').value,
      consent_required: document.getElementById('dataset-consent').checked,
      metadata: {
        source: 'audio-label-platform',
        export_format: 'wav+jsonl',
        review_status: 'complete',
        release_notes: releaseNote,
      },
    };

    if (!payload.name) return;
    if (allowPackage) {
      await api.datasets.package(projectId, {
        name: payload.name,
        version,
        description: payload.description,
        language: payload.language,
        region: payload.region,
        status: payload.status,
        sample_count: payload.sample_count,
        quality_score: payload.quality_score,
        license: payload.license,
        consent_required: payload.consent_required,
        release_notes: releaseNote,
      });
    } else {
      await api.datasets.create(payload);
    }
    overlay.remove();
    renderDatasets();
  });
}

function escHtml(s) {
  if (!s) return '';
  const div = document.createElement('div');
  div.textContent = s;
  return div.innerHTML;
}
