import { api } from '../api.js';

function escHtml(value) {
  if (value === null || value === undefined) return '';
  const div = document.createElement('div');
  div.textContent = String(value);
  return div.innerHTML;
}

function renderStatusCard(label, value, tone = 'neutral') {
  const card = document.createElement('div');
  card.className = 'card';
  card.innerHTML = `
    <div class="card-body">
      <div class="card-meta text-muted">${escHtml(label)}</div>
      <div class="card-title" style="margin-top:6px; color:${tone === 'ok' ? '#1d5d52' : tone === 'warn' ? '#a3641a' : '#17150f'};">${escHtml(value)}</div>
    </div>
  `;
  return card;
}

export async function renderLabelStudio() {
  const app = document.getElementById('root');
  app.innerHTML = `
    <div class="teams-page">
      <div class="page-header">
        <h2>Audio Labeling Studio</h2>
      </div>
      <div id="ls-status" class="card-grid"></div>

      <div class="card" style="margin-top:18px;">
        <div class="card-body">
          <div class="card-title">Import audio files</div>
          <div class="card-meta text-muted">Pick one or many audio files (or a whole folder). Each file is saved, split into ideal-length segments, and turned into labeling tasks.</div>
          <input id="ls-audio-files" type="file" accept="audio/*" multiple style="display:block; margin-top:10px;" />
          <div class="modal-actions" style="margin-top:12px;">
            <input id="ls-asr-project-id" type="text" placeholder="Project ID (required to create tasks)" style="flex:1;" />
            <input id="ls-asr-language" type="text" placeholder="Language (e.g. swahili)" style="flex:1;" />
            <input id="ls-asr-target-dur" type="number" value="20" placeholder="segment seconds" style="flex:1;" />
          </div>
          <div class="modal-actions" style="margin-top:12px;">
            <button id="btn-asr-import" class="btn btn-primary">Upload, split & create tasks</button>
          </div>
          <div id="ls-asr-import-result" class="text-muted" style="margin-top:10px; min-height:20px;"></div>
        </div>
      </div>

      <div class="card-grid two-up" style="margin-top:18px;">
        <div class="card">
          <div class="card-body">
            <div class="card-title">Export approved tasks</div>
            <div class="card-meta text-muted">Pull only approved tasks from Label Studio for final ML-ready export.</div>
            <input id="ls-export-project-id" type="text" placeholder="Project ID (optional)" style="width:100%; margin-top:12px;" />
            <div class="modal-actions" style="margin-top:12px;">
              <button id="btn-ls-export" class="btn btn-primary">Export approved rows</button>
            </div>
            <div id="ls-export-result" class="text-muted" style="margin-top:10px; min-height:20px;"></div>
          </div>
        </div>

        <div class="card">
          <div class="card-body">
            <div class="card-title">Label Studio health</div>
            <div class="card-meta text-muted">External Label Studio connection status.</div>
            <div id="ls-ls-status" style="margin-top:12px;"></div>
          </div>
        </div>
      </div>

      <div class="card" style="margin-top:18px;">
        <div class="card-body">
          <div class="card-title">Approved rows</div>
          <div id="ls-export-table" class="table-wrap" style="margin-top:8px;"></div>
        </div>
      </div>
    </div>
  `;

  // Status cards for HF ASR + Label Studio
  const statusHost = document.getElementById('ls-status');
  const lsStatusHost = document.getElementById('ls-ls-status');

  try {
    const [asrHealth, lsHealth] = await Promise.all([
      api.asr.health().catch(() => ({ ok: false })),
      api.labelStudio.health().catch(() => ({ ok: false })),
    ]);

    statusHost.replaceChildren(
      renderStatusCard('ASR Model', asrHealth.model || 'unknown', asrHealth.ok ? 'ok' : 'warn'),
      renderStatusCard('HF Token', asrHealth.token_present ? 'configured' : 'missing', asrHealth.token_present ? 'ok' : 'warn'),
    );

    lsStatusHost.replaceChildren(
      renderStatusCard('Endpoint', lsHealth.base_url || 'not configured', lsHealth.configured ? 'ok' : 'warn'),
      renderStatusCard('Project', lsHealth.project_id || 'unset', lsHealth.configured ? 'ok' : 'warn'),
      renderStatusCard('Auth', lsHealth.api_key_present ? 'ready' : 'missing', lsHealth.api_key_present ? 'ok' : 'warn'),
    );

    if (!lsHealth.configured) {
      lsStatusHost.appendChild(renderStatusCard('Setup', 'Add LABEL_STUDIO_URL, LABEL_STUDIO_API_KEY, LABEL_STUDIO_PROJECT_ID to .env', 'warn'));
    }
  } catch (err) {
    statusHost.replaceChildren(renderStatusCard('ASR Status', 'Unable to reach ASR service', 'warn'));
    lsStatusHost.replaceChildren(renderStatusCard('Label Studio Status', 'Unable to reach Label Studio service', 'warn'));
    console.error(err);
  }

  // Upload audio files, split, create tasks
  document.getElementById('btn-asr-import').addEventListener('click', async () => {
    const fileInput = document.getElementById('ls-audio-files');
    const files = fileInput?.files;
    if (!files || files.length === 0) {
      document.getElementById('ls-asr-import-result').textContent = 'Select at least one audio file.';
      return;
    }
    const projectId = document.getElementById('ls-asr-project-id').value.trim();
    if (!projectId) {
      document.getElementById('ls-asr-import-result').textContent = 'Project ID is required.';
      return;
    }
    const language = document.getElementById('ls-asr-language').value.trim() || undefined;
    const targetDur = parseFloat(document.getElementById('ls-asr-target-dur').value) || 20;

    const resultEl = document.getElementById('ls-asr-import-result');
    resultEl.textContent = 'Uploading, splitting & creating tasks...';

    try {
      const form = new FormData();
      for (const f of files) form.append('files', f);
      form.set('project_id', projectId);
      if (language) form.set('language', language);
      form.set('target_duration', String(targetDur));
      form.set('max_duration', String(targetDur + 10));

      const token = localStorage.getItem('access_token') || 'dev-token';
      const resp = await fetch('/api/asr/import-audio', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}` },
        body: form,
      });
      const json = await resp.json();
      if (resp.ok) {
        resultEl.textContent = `Created ${json.task_count} segmented task(s) from ${files.length} file(s).`;
      } else {
        throw new Error(json.detail || 'import failed');
      }
    } catch (err) {
      resultEl.textContent = err.message || 'Import failed';
    }
  });

  // Export approved from Label Studio
  document.getElementById('btn-ls-export').addEventListener('click', async () => {
    const payload = { project_id: document.getElementById('ls-export-project-id').value.trim() || undefined };
    try {
      const result = await api.labelStudio.export(payload);
      document.getElementById('ls-export-result').textContent = `Approved rows: ${result.count}`;
      const rows = result.rows || [];
      const table = document.getElementById('ls-export-table');
      if (!rows.length) {
        table.innerHTML = '<p class="empty-state">No approved rows yet.</p>';
        return;
      }
      table.innerHTML = `
        <table style="width:100%; border-collapse:collapse;">
          <thead>
            <tr>
              <th style="text-align:left; padding:8px;">Task</th>
              <th style="text-align:left; padding:8px;">Audio</th>
            </tr>
          </thead>
          <tbody>
            ${rows.slice(0, 8).map((row) => `
              <tr>
                <td style="padding:8px; border-top:1px solid #ddd4c1;">${escHtml(row.task_id)}</td>
                <td style="padding:8px; border-top:1px solid #ddd4c1;">${escHtml(row.audio_url || '—')}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      `;
    } catch (err) {
      document.getElementById('ls-export-result').textContent = err.message || 'Export failed';
    }
  });
}