import { api } from '../api.js';

export async function renderVendors() {
  const app = document.getElementById('root');
  app.innerHTML = `<p class="empty-state">Loading vendors...</p>`;

  try {
    const data = await api.vendors.list();
    app.innerHTML = `
      <div class="teams-page">
        <div class="page-header">
          <div>
            <h2>Vendor Network</h2>
            <p class="text-muted">Contributor pools, regional language vendors, and QC partners.</p>
          </div>
          <button class="btn btn-primary" id="btn-create-vendor">+ New Vendor</button>
        </div>

        <div class="stats-grid">
          <div class="stat-card">
            <div class="stat-value">${data.vendors.length}</div>
            <div class="stat-label">Active Vendors</div>
          </div>
          <div class="stat-card">
            <div class="stat-value">${data.vendors.filter(v => v.status === 'active').length}</div>
            <div class="stat-label">Ready</div>
          </div>
          <div class="stat-card">
            <div class="stat-value">${data.vendors.filter(v => v.compliance_status === 'verified').length}</div>
            <div class="stat-label">Verified</div>
          </div>
        </div>

        <div class="card-grid" id="vendor-list">
          ${data.vendors.length === 0 ? '<p class="empty-state">No vendors yet. Add your first partner network.</p>' : ''}
        </div>
      </div>
    `;

    const list = document.getElementById('vendor-list');
    for (const vendor of data.vendors) {
      list.appendChild(createVendorCard(vendor));
    }

    document.getElementById('btn-create-vendor')?.addEventListener('click', () => showCreateVendorForm());
  } catch (err) {
    console.error('Failed to load vendors:', err);
    app.innerHTML = `<div class="teams-page"><p class="empty-state">Error loading vendors: ${escHtml(err.message)}</p></div>`;
  }
}

function createVendorCard(vendor) {
  const card = document.createElement('article');
  card.className = 'card';
  card.innerHTML = `
    <div class="card-body">
      <div class="card-title">${escHtml(vendor.name)}</div>
      <div class="card-subtitle">${escHtml(vendor.vendor_type || 'community')}</div>
      <div class="card-meta">
        <span class="badge">${escHtml(vendor.status || 'active')}</span>
        <span class="badge badge-ghost">${escHtml(vendor.compliance_status || 'pending')}</span>
      </div>
      <div class="text-muted">${escHtml(vendor.region || 'Region not set')}</div>
      <div class="text-muted">${escHtml(vendor.contact_email || 'No contact email')}</div>
      <div class="card-subtitle">${(Array.isArray(vendor.focus_languages) ? vendor.focus_languages : []).map(lang => escHtml(lang)).join(', ') || 'No language focus defined'}</div>
      <div class="card-subtitle">${escHtml(vendor.notes || 'No notes')}</div>
    </div>
  `;
  return card;
}

function showCreateVendorForm() {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `
    <div class="modal">
      <h3>Add Vendor</h3>
      <form id="vendor-form">
        <div class="input-group">
          <label>Vendor name</label>
          <input type="text" id="vendor-name" required placeholder="e.g. North Rift Audio Network" />
        </div>
        <div class="input-group">
          <label>Contact email</label>
          <input type="email" id="vendor-email" placeholder="vendor@example.com" />
        </div>
        <div class="input-group">
          <label>Region</label>
          <input type="text" id="vendor-region" placeholder="e.g. Nairobi, Kenya" />
        </div>
        <div class="input-group">
          <label>Vendor type</label>
          <select id="vendor-type">
            <option value="community">Community</option>
            <option value="agency">Agency</option>
            <option value="research">Research</option>
            <option value="audit">Audit</option>
          </select>
        </div>
        <div class="input-group">
          <label>Focus languages</label>
          <input type="text" id="vendor-languages" placeholder="Swahili, Dholuo, Luganda" />
        </div>
        <div class="input-group">
          <label>Notes</label>
          <textarea id="vendor-notes" rows="3" placeholder="Vendor profile, partnership notes, QC information..."></textarea>
        </div>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" id="cancel-vendor">Cancel</button>
          <button type="submit" class="btn btn-primary">Create Vendor</button>
        </div>
      </form>
    </div>
  `;

  document.body.appendChild(overlay);
  overlay.querySelector('#cancel-vendor').addEventListener('click', () => overlay.remove());
  overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });

  overlay.querySelector('#vendor-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const payload = {
      name: document.getElementById('vendor-name').value.trim(),
      contact_email: document.getElementById('vendor-email').value.trim() || null,
      region: document.getElementById('vendor-region').value.trim() || null,
      vendor_type: document.getElementById('vendor-type').value,
      focus_languages: document.getElementById('vendor-languages').value.split(',').map((value) => value.trim()).filter(Boolean),
      notes: document.getElementById('vendor-notes').value.trim(),
      compliance_status: 'pending',
      status: 'active',
    };

    if (!payload.name) return;
    await api.vendors.create(payload);
    overlay.remove();
    renderVendors();
  });
}

function escHtml(s) {
  if (!s) return '';
  const div = document.createElement('div');
  div.textContent = s;
  return div.innerHTML;
}
