import { getAccessToken } from './auth.js';

const BASE = '';

async function authedFetch(path, options = {}) {
  const token = await getAccessToken();
  const headers = { 'Content-Type': 'application/json', ...(options.headers ?? {}) };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const r = await fetch(BASE + path, { ...options, headers });
  if (!r.ok) {
    const err = await r.json().catch(() => ({}));
    throw new Error(err.detail || `HTTP ${r.status}`);
  }
  return r.json();
}

function buildQuery(params) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    if (v !== undefined && v !== null) p.set(k, String(v));
  }
  const q = p.toString();
  return q ? '?' + q : '';
}

export const api = {
  // Teams
  teams: {
    list: () => authedFetch('/api/teams'),
    create: (data) => authedFetch('/api/teams', { method: 'POST', body: JSON.stringify(data) }),
    get: (id) => authedFetch(`/api/teams/${id}`),
    update: (id, data) => authedFetch(`/api/teams/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
    del: (id) => authedFetch(`/api/teams/${id}`, { method: 'DELETE' }),
    invite: (teamId, data) => authedFetch(`/api/teams/${teamId}/members`, { method: 'POST', body: JSON.stringify(data) }),
    removeMember: (teamId, userId) => authedFetch(`/api/teams/${teamId}/members/${userId}`, { method: 'DELETE' }),
  },

  // Projects
  projects: {
    list: (teamId) => authedFetch(`/api/teams/${teamId}/projects`),
    create: (data) => authedFetch('/api/projects', { method: 'POST', body: JSON.stringify(data) }),
    get: (id) => authedFetch(`/api/projects/${id}`),
    update: (id, data) => authedFetch(`/api/projects/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
    del: (id) => authedFetch(`/api/projects/${id}`, { method: 'DELETE' }),
    import_algolia: (id, data) => authedFetch(`/api/projects/${id}/import`, { method: 'POST', body: JSON.stringify(data) }),
    progress: (id) => authedFetch(`/api/projects/${id}/progress`),
    qaStats: (id) => authedFetch(`/api/projects/${id}/qa/stats`),
  },

  // Tasks
  tasks: {
    create: (projectId, data) => authedFetch(`/api/projects/${projectId}/tasks`, { method: 'POST', body: JSON.stringify(data) }),
    list: (projectId, params) => authedFetch(`/api/projects/${projectId}/tasks` + buildQuery(params)),
    next: (projectId) => authedFetch(`/api/projects/${projectId}/tasks/next`),
    get: (taskId) => authedFetch(`/api/tasks/${taskId}`),
    claim: (taskId) => authedFetch(`/api/tasks/${taskId}/claim`, { method: 'POST' }),
    skip: (taskId) => authedFetch(`/api/tasks/${taskId}/skip`, { method: 'POST' }),
    review: (taskId, data) => authedFetch(`/api/tasks/${taskId}/review`, { method: 'POST', body: JSON.stringify(data) }),
    submit: (taskId, data) => authedFetch(`/api/tasks/${taskId}/submit`, { method: 'POST', body: JSON.stringify(data) }),
    record: (taskId, data) => authedFetch(`/api/tasks/${taskId}/record`, { method: 'POST', body: JSON.stringify(data) }),
  },

  // Exports
  exports: {
    list: (projectId) => authedFetch(`/api/projects/${projectId}/exports`),
    create: (projectId, data) => authedFetch(`/api/projects/${projectId}/exports`, { method: 'POST', body: JSON.stringify(data) }),
  },

  datasets: {
    list: () => authedFetch('/api/datasets'),
    create: (data) => authedFetch('/api/datasets', { method: 'POST', body: JSON.stringify(data) }),
    package: (projectId, data) => authedFetch(`/api/projects/${projectId}/datasets/package`, { method: 'POST', body: JSON.stringify(data) }),
    listForProject: (projectId) => authedFetch(`/api/projects/${projectId}/datasets`),
    download: async (datasetId) => {
      const token = await getAccessToken();
      const headers = {};
      if (token) headers.Authorization = `Bearer ${token}`;
      const response = await fetch(`${BASE}/api/datasets/${datasetId}/download`, { headers });
      if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        throw new Error(err.detail || `HTTP ${response.status}`);
      }
      return response.blob();
    },
  },

  // Contributors
  contributors: {
    list: () => authedFetch('/api/contributors'),
    get: (id) => authedFetch(`/api/contributors/${id}`),
    create: (data) => authedFetch('/api/contributors', { method: 'POST', body: JSON.stringify(data) }),
    update: (id, data) => authedFetch(`/api/contributors/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
    verifyLanguage: (id, data) => authedFetch(`/api/contributors/${id}/verify-language`, { method: 'POST', body: JSON.stringify(data) }),
    setPayoutMethod: (id, data) => authedFetch(`/api/contributors/${id}/payout-method`, { method: 'POST', body: JSON.stringify(data) }),
  },

  vendors: {
    list: () => authedFetch('/api/vendors'),
    get: (id) => authedFetch(`/api/vendors/${id}`),
    create: (data) => authedFetch('/api/vendors', { method: 'POST', body: JSON.stringify(data) }),
    update: (id, data) => authedFetch(`/api/vendors/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  },

  // Invite flow
  invites: {
    create: (projectId) => authedFetch(`/api/projects/${projectId}/invite`, { method: 'POST', body: '{}' }),
    accept: (projectId, token, data) => authedFetch(`/api/projects/${projectId}/accept-invite/${token}`, { method: 'POST', body: JSON.stringify(data) }),
  },

  // NDA
  nda: {
    get: (projectId) => authedFetch(`/api/projects/${projectId}/nda`),
    sign: (projectId) => authedFetch(`/api/projects/${projectId}/nda/sign`, { method: 'POST', body: JSON.stringify({ accepted: true }) }),
    update: (projectId, data) => authedFetch(`/api/projects/${projectId}/nda`, { method: 'PUT', body: JSON.stringify(data) }),
  },

  // Briefs
  briefs: {
    list: (projectId) => authedFetch(`/api/projects/${projectId}/briefs`),
    get: (id) => authedFetch(`/api/briefs/${id}`),
    create: (projectId, data) => authedFetch(`/api/projects/${projectId}/briefs`, { method: 'POST', body: JSON.stringify(data) }),
    update: (id, data) => authedFetch(`/api/briefs/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
    del: (id) => authedFetch(`/api/briefs/${id}`, { method: 'DELETE' }),
    assign: (briefId, data) => authedFetch(`/api/briefs/${briefId}/assign`, { method: 'POST', body: JSON.stringify(data) }),
  },

  // Task assignment
  assignment: {
    assignTask: (taskId, data) => authedFetch(`/api/tasks/${taskId}/assign`, { method: 'POST', body: JSON.stringify(data) }),
    bulkAssign: (projectId, data) => authedFetch(`/api/projects/${projectId}/tasks/bulk-assign`, { method: 'POST', body: JSON.stringify(data) }),
  },

  // Project contributors
  projectContributors: {
    list: (projectId) => authedFetch(`/api/projects/${projectId}/contributors`),
    update: (projectId, contributorId, data) => authedFetch(`/api/projects/${projectId}/contributors/${contributorId}`, { method: 'PUT', body: JSON.stringify(data) }),
  },

  // Label Studio orchestration
  labelStudio: {
    health: () => authedFetch('/api/label-studio/health'),
    import: (data) => authedFetch('/api/label-studio/import', { method: 'POST', body: JSON.stringify(data) }),
    export: (data) => authedFetch('/api/label-studio/export', { method: 'POST', body: JSON.stringify(data) }),
  },

  // ASR (Hugging Face Whisper)
  asr: {
    transcribe: (data) => authedFetch('/api/asr/transcribe', { method: 'POST', body: JSON.stringify(data) }),
    health: () => authedFetch('/api/asr/health'),
  },

  // Admin dashboard
  admin: {
    stats: () => authedFetch('/api/admin/stats'),
    completion: () => authedFetch('/api/admin/completion'),
    payouts: (params) => authedFetch('/api/admin/payouts' + buildQuery(params)),
    contributorPayouts: (contributorId) => authedFetch(`/api/admin/payouts/${contributorId}`),
    generateManifest: (data) => authedFetch('/api/admin/manifest', { method: 'POST', body: JSON.stringify(data) }),
    getManifest: (exportId) => authedFetch(`/api/admin/manifest/${exportId}`),
    downloadManifest: async (exportId) => {
      const token = await getAccessToken();
      const headers = {};
      if (token) headers.Authorization = `Bearer ${token}`;
      const response = await fetch(`${BASE}/api/admin/manifest/${exportId}/download`, { headers });
      if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        throw new Error(err.detail || `HTTP ${response.status}`);
      }
      return response.blob();
    },
  },
};