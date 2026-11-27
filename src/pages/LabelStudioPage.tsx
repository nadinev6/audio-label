import { useEffect } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { api } from '../api.js';

function escHtml(value: unknown): string {
  if (value === null || value === undefined) return '';
  const div = document.createElement('div');
  div.textContent = String(value);
  return div.innerHTML;
}

type StatusTone = 'ok' | 'warn' | 'neutral';

function renderStatusCard(label: string, value: string, tone: StatusTone = 'neutral'): HTMLDivElement {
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

export function LabelStudioPage() {
  const { user } = useAuth();

  useEffect(() => {
    const statusHost = document.getElementById('ls-status');

    const fetchHealth = async () => {
      try {
        const health = await api.labelStudio.health();
        const cards = [
          renderStatusCard('Endpoint', health.base_url || 'not configured', health.configured ? 'ok' : 'warn'),
          renderStatusCard('Project', health.project_id || 'unset', health.configured ? 'ok' : 'warn'),
          renderStatusCard('Auth', health.api_key_present ? 'ready' : 'missing', health.api_key_present ? 'ok' : 'warn'),
        ];
        statusHost?.replaceChildren(...cards);

        if (!health.configured) {
          statusHost?.appendChild(renderStatusCard('Setup', 'Add LABEL_STUDIO_URL, LABEL_STUDIO_API_KEY, LABEL_STUDIO_PROJECT_ID to .env', 'warn'));
        }
      } catch (err) {
        statusHost?.replaceChildren(renderStatusCard('Status', 'Unable to reach Label Studio service', 'warn'));
        console.error(err);
      }
    };

    fetchHealth();

    const handleImport = async () => {
      const input = (document.getElementById('ls-import-urls') as HTMLTextAreaElement).value;
      const urls = input.split(/\n|,/).map((u) => u.trim()).filter(Boolean);
      const resultEl = document.getElementById('ls-import-result');
      if (!urls.length) {
        if (resultEl) resultEl.textContent = 'Add at least one audio URL.';
        return;
      }

      const request = {
        project_id: (document.getElementById('ls-project-id') as HTMLInputElement).value.trim() || undefined,
        assignee: (document.getElementById('ls-assignee') as HTMLInputElement).value.trim() || undefined,
        tasks: urls.map((audio_url) => ({
          id: `audio-label-${crypto.randomUUID()}`,
          audio_url,
          dataset_id: (document.getElementById('ls-dataset-id') as HTMLInputElement).value.trim() || undefined,
          meta: { source: 'audio-label-dashboard' },
        })),
      };

      try {
        const result = await api.labelStudio.import(request);
        if (resultEl) resultEl.textContent = `Imported ${result.tasks.length} task(s).`;
      } catch (err) {
        if (resultEl) resultEl.textContent = (err as Error).message || 'Import failed';
      }
    };

    const handleExport = async () => {
      const payload = {
        project_id: (document.getElementById('ls-export-project-id') as HTMLInputElement).value.trim() || undefined,
      };
      const resultEl = document.getElementById('ls-export-result');
      const table = document.getElementById('ls-export-table');
      try {
        const result = await api.labelStudio.export(payload);
        if (resultEl) resultEl.textContent = `Approved rows: ${result.count}`;
        if (!table) return;
        const rows = result.rows || [];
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
        if (resultEl) resultEl.textContent = (err as Error).message || 'Export failed';
      }
    };

    const importBtn = document.getElementById('btn-ls-import');
    const exportBtn = document.getElementById('btn-ls-export');
    importBtn?.addEventListener('click', handleImport);
    exportBtn?.addEventListener('click', handleExport);

    return () => {
      importBtn?.removeEventListener('click', handleImport);
      exportBtn?.removeEventListener('click', handleExport);
    };
  }, []);

  return (
    <div className="teams-page">
      <div className="page-header">
        <h2>Label Studio Orchestration</h2>
        {user?.email ? <div className="card-meta text-muted">Signed in as {user.email}</div> : null}
      </div>
      <div id="ls-status" className="card-grid" />
      <div className="card-grid two-up" style={{ marginTop: 18 }}>
        <div className="card">
          <div className="card-body">
            <div className="card-title">Import audio tasks</div>
            <div className="card-meta text-muted">Paste one audio URL per line; each row becomes a Label Studio task.</div>
            <textarea
              id="ls-import-urls"
              rows={8}
              placeholder={'https://example.com/audio-1.wav\nhttps://example.com/audio-2.wav'}
              style={{ width: '100%', marginTop: 12, resize: 'vertical' }}
            />
            <div className="modal-actions" style={{ marginTop: 12 }}>
              <input id="ls-project-id" type="text" placeholder="Project ID (optional)" style={{ flex: 1 }} />
              <input id="ls-dataset-id" type="text" placeholder="Dataset ID" style={{ flex: 1 }} />
              <input id="ls-assignee" type="text" placeholder="Assignee group" style={{ flex: 1 }} />
            </div>
            <div className="modal-actions" style={{ marginTop: 12 }}>
              <button id="btn-ls-import" className="btn btn-primary">Import to Label Studio</button>
            </div>
            <div id="ls-import-result" className="text-muted" style={{ marginTop: 10, minHeight: 20 }} />
          </div>
        </div>

        <div className="card">
          <div className="card-body">
            <div className="card-title">Export approved tasks</div>
            <div className="card-meta text-muted">Pull only approved tasks from Label Studio for final ML-ready export.</div>
            <input id="ls-export-project-id" type="text" placeholder="Project ID (optional)" style={{ width: '100%', marginTop: 12 }} />
            <div className="modal-actions" style={{ marginTop: 12 }}>
              <button id="btn-ls-export" className="btn btn-primary">Export approved rows</button>
            </div>
            <div id="ls-export-result" className="text-muted" style={{ marginTop: 10, minHeight: 20 }} />
          </div>
        </div>
      </div>
      <div className="card" style={{ marginTop: 18 }}>
        <div className="card-body">
          <div className="card-title">Approved rows</div>
          <div id="ls-export-table" className="table-wrap" style={{ marginTop: 8 }} />
        </div>
      </div>
    </div>
  );
}

export default LabelStudioPage;