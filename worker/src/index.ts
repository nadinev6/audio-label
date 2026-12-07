/**
 * Cloudflare Worker — Zero-Egress Backblaze B2 Private Audio Gateway for Audio Label
 * (Cloudflare Bandwidth Alliance = $0 egress from B2, 10 GB free storage, no credit card!)
 *
 * Routes:
 *   GET  /health         -> liveness check
 *   POST /sign-audio     -> exchange Supabase JWT for 2h HMAC-signed /audio/<key> URL
 *   GET  /audio/<key>    -> Range-capable streaming from private B2 bucket (validates HMAC sig)
 *   POST /uploads/voice  -> authenticated Voice Artist direct upload to private B2 bucket
 */

export interface Env {
  ALLOWED_ORIGIN: string;
  SUPABASE_URL: string;
  SUPABASE_ANON_KEY: string;
  SIGNING_SECRET: string;
  B2_BUCKET_NAME: string;
  B2_BUCKET_ID: string;
  B2_KEY_ID: string;
  B2_APP_KEY: string;
}

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MB per clip
const ALLOWED_MIME_PREFIXES = ['audio/', 'video/webm'];

interface B2AuthCache {
  authToken: string;
  apiUrl: string;
  downloadUrl: string;
  bucketId: string;
  bucketName: string;
  expiresAt: number;
}

let cachedB2Auth: B2AuthCache | null = null;

function corsHeaders(env: Env, request: Request): Record<string, string> {
  const configured = (env.ALLOWED_ORIGIN || '*').trim();
  const reqOrigin = request.headers.get('Origin') || '';
  const origin =
    configured === '*'
      ? '*'
      : configured
          .split(',')
          .map((s) => s.trim())
          .includes(reqOrigin)
      ? reqOrigin
      : configured.split(',')[0].trim();

  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, Range',
    'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
  };
}

function jsonResponse(body: unknown, status: number, env: Env, request: Request): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...corsHeaders(env, request),
    },
  });
}

async function verifySupabaseToken(
  token: string,
  env: Env
): Promise<{ id: string; email?: string } | null> {
  if (!token || !env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) return null;
  const resp = await fetch(`${env.SUPABASE_URL.replace(/\/$/, '')}/auth/v1/user`, {
    headers: {
      Authorization: `Bearer ${token}`,
      apikey: env.SUPABASE_ANON_KEY,
    },
  });
  if (!resp.ok) return null;
  const user = (await resp.json()) as { id?: string; email?: string };
  if (!user?.id) return null;
  return { id: user.id, email: user.email };
}

function getBearerToken(request: Request): string {
  const auth = request.headers.get('Authorization') || '';
  if (auth.toLowerCase().startsWith('bearer ')) {
    return auth.slice(7).trim();
  }
  return '';
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha1Hex(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-1', data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function sanitizeFilename(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'recording.webm';
}

function guessContentType(key: string, fallback = 'application/octet-stream'): string {
  const lower = key.toLowerCase();
  if (lower.endsWith('.wav')) return 'audio/wav';
  if (lower.endsWith('.flac')) return 'audio/flac';
  if (lower.endsWith('.mp3')) return 'audio/mpeg';
  if (lower.endsWith('.ogg') || lower.endsWith('.opus')) return 'audio/ogg';
  if (lower.endsWith('.m4a')) return 'audio/mp4';
  if (lower.endsWith('.webm')) return 'audio/webm';
  return fallback;
}

async function authorizeB2(env: Env, forceRefresh = false): Promise<B2AuthCache> {
  if (!forceRefresh && cachedB2Auth && Date.now() < cachedB2Auth.expiresAt) {
    return cachedB2Auth;
  }

  if (!env.B2_KEY_ID || !env.B2_APP_KEY) {
    throw new Error('B2_KEY_ID and B2_APP_KEY secrets are not configured');
  }

  const basic = btoa(`${env.B2_KEY_ID.trim()}:${env.B2_APP_KEY.trim()}`);
  const resp = await fetch('https://api.backblazeb2.com/b2api/v2/b2_authorize_account', {
    method: 'GET',
    headers: { Authorization: `Basic ${basic}` },
  });

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`B2 authorize failed (${resp.status}): ${errText}`);
  }

  const data = (await resp.json()) as {
    authorizationToken: string;
    apiUrl: string;
    downloadUrl: string;
    allowed?: { bucketId?: string; bucketName?: string };
  };

  cachedB2Auth = {
    authToken: data.authorizationToken,
    apiUrl: data.apiUrl,
    downloadUrl: data.downloadUrl,
    bucketId: env.B2_BUCKET_ID || data.allowed?.bucketId || '',
    bucketName: env.B2_BUCKET_NAME || data.allowed?.bucketName || 'audio-label-media',
    // B2 tokens last 24h; refresh after 12h for safety
    expiresAt: Date.now() + 12 * 60 * 60 * 1000,
  };
  return cachedB2Auth;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(env, request) });
    }

    const url = new URL(request.url);

    // 1. Health check
    if (url.pathname === '/health' && request.method === 'GET') {
      return jsonResponse(
        {
          ok: true,
          service: 'audio-label-b2-worker',
          storage: 'backblaze-b2',
          bucket: env.B2_BUCKET_NAME || 'audio-label-media',
        },
        200,
        env,
        request
      );
    }

    // 2. Sign audio URL (short-lived 2h HMAC URL so WaveSurfer / <audio> needs no custom headers)
    if (url.pathname === '/sign-audio' && request.method === 'POST') {
      const user = await verifySupabaseToken(getBearerToken(request), env);
      if (!user) {
        return jsonResponse({ detail: 'Unauthorized' }, 401, env, request);
      }

      const body = (await request.json().catch(() => ({}))) as { key?: string; keys?: string[] };
      const keys = Array.isArray(body.keys)
        ? body.keys.filter((k) => typeof k === 'string' && k.trim())
        : body.key
        ? [body.key]
        : [];

      if (keys.length === 0) {
        return jsonResponse({ detail: 'key or keys[] required' }, 400, env, request);
      }

      const exp = Math.floor(Date.now() / 1000) + 7200; // 2 hours
      const secret = env.SIGNING_SECRET || env.SUPABASE_ANON_KEY;
      const signed: Record<string, string> = {};

      for (const rawKey of keys) {
        const cleanKey = rawKey.replace(/^\/+/, '');
        const sig = await hmacHex(secret, `${cleanKey}:${exp}`);
        const encodedKey = cleanKey.split('/').map(encodeURIComponent).join('/');
        signed[rawKey] = `${url.origin}/audio/${encodedKey}?exp=${exp}&sig=${sig}`;
      }

      return jsonResponse(
        {
          url: body.key ? signed[body.key] : undefined,
          urls: signed,
          expires_at: exp,
        },
        200,
        env,
        request
      );
    }

    // 3. Stream audio from private Backblaze B2 bucket with Range support
    if (url.pathname.startsWith('/audio/') && request.method === 'GET') {
      const encodedKey = url.pathname.slice('/audio/'.length);
      const key = encodedKey
        .split('/')
        .map((seg) => decodeURIComponent(seg))
        .join('/');

      if (!key || key.includes('..')) {
        return jsonResponse({ detail: 'Invalid key' }, 400, env, request);
      }

      const expStr = url.searchParams.get('exp') || '';
      const sig = url.searchParams.get('sig') || '';
      const tokenParam = url.searchParams.get('token') || getBearerToken(request);

      let authorized = false;
      if (expStr && sig) {
        const exp = Number(expStr);
        if (Number.isFinite(exp) && exp > Math.floor(Date.now() / 1000)) {
          const secret = env.SIGNING_SECRET || env.SUPABASE_ANON_KEY;
          const expected = await hmacHex(secret, `${key}:${exp}`);
          authorized = timingSafeEqual(sig, expected);
        }
      } else if (tokenParam) {
        const user = await verifySupabaseToken(tokenParam, env);
        authorized = Boolean(user);
      }

      if (!authorized) {
        return jsonResponse({ detail: 'Unauthorized or expired audio URL' }, 401, env, request);
      }

      try {
        let b2 = await authorizeB2(env);
        const safePath = key.split('/').map(encodeURIComponent).join('/');
        const rangeHeader = request.headers.get('Range');

        const fetchFromB2 = async (auth: B2AuthCache) => {
          const b2Headers: Record<string, string> = {
            Authorization: auth.authToken,
          };
          if (rangeHeader) b2Headers.Range = rangeHeader;
          return fetch(`${auth.downloadUrl}/file/${encodeURIComponent(auth.bucketName)}/${safePath}`, {
            method: 'GET',
            headers: b2Headers,
          });
        };

        let b2Resp = await fetchFromB2(b2);
        // Retry once on expired B2 auth token
        if (b2Resp.status === 401) {
          b2 = await authorizeB2(env, true);
          b2Resp = await fetchFromB2(b2);
        }

        if (b2Resp.status === 404) {
          return jsonResponse({ detail: 'Audio object not found' }, 404, env, request);
        }
        if (!b2Resp.ok && b2Resp.status !== 206) {
          return jsonResponse({ detail: `B2 fetch failed (${b2Resp.status})` }, 502, env, request);
        }

        const headers = new Headers(corsHeaders(env, request));
        headers.set('Content-Type', b2Resp.headers.get('Content-Type') || guessContentType(key));
        headers.set('Accept-Ranges', 'bytes');
        headers.set('Cache-Control', 'private, max-age=3600');
        const contentLength = b2Resp.headers.get('Content-Length');
        const contentRange = b2Resp.headers.get('Content-Range');
        if (contentLength) headers.set('Content-Length', contentLength);
        if (contentRange) headers.set('Content-Range', contentRange);

        return new Response(b2Resp.body, {
          status: b2Resp.status,
          headers,
        });
      } catch (err) {
        return jsonResponse(
          { detail: err instanceof Error ? err.message : 'B2 gateway error' },
          500,
          env,
          request
        );
      }
    }

    // 4. Voice Artist direct audio upload to private Backblaze B2 bucket
    if (url.pathname === '/uploads/voice' && request.method === 'POST') {
      const user = await verifySupabaseToken(getBearerToken(request), env);
      if (!user) {
        return jsonResponse({ detail: 'Unauthorized' }, 401, env, request);
      }

      const contentType = request.headers.get('Content-Type') || '';
      let fileData: ArrayBuffer;
      let originalFilename = 'recording.webm';
      let mimeType = 'audio/webm';

      if (contentType.includes('multipart/form-data')) {
        const form = await request.formData();
        const file = form.get('file');
        if (!(file instanceof File)) {
          return jsonResponse({ detail: 'Missing audio file field' }, 400, env, request);
        }
        if (file.size > MAX_UPLOAD_BYTES) {
          return jsonResponse({ detail: 'File exceeds 50 MB limit' }, 413, env, request);
        }
        originalFilename = file.name || originalFilename;
        mimeType = file.type || guessContentType(originalFilename, 'audio/webm');
        fileData = await file.arrayBuffer();
      } else {
        originalFilename = request.headers.get('X-Filename') || originalFilename;
        mimeType = contentType || guessContentType(originalFilename, 'audio/webm');
        fileData = await request.arrayBuffer();
        if (fileData.byteLength > MAX_UPLOAD_BYTES) {
          return jsonResponse({ detail: 'File exceeds 50 MB limit' }, 413, env, request);
        }
      }

      if (!ALLOWED_MIME_PREFIXES.some((p) => mimeType.toLowerCase().startsWith(p))) {
        return jsonResponse({ detail: `Unsupported media type: ${mimeType}` }, 415, env, request);
      }

      try {
        const b2 = await authorizeB2(env);
        if (!b2.bucketId) {
          return jsonResponse(
            { detail: 'B2_BUCKET_ID not configured (or key not scoped to a single bucket)' },
            500,
            env,
            request
          );
        }

        const uploadUrlResp = await fetch(`${b2.apiUrl}/b2api/v2/b2_get_upload_url`, {
          method: 'POST',
          headers: {
            Authorization: b2.authToken,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ bucketId: b2.bucketId }),
        });

        if (!uploadUrlResp.ok) {
          const errText = await uploadUrlResp.text();
          return jsonResponse(
            { detail: `B2 get_upload_url failed (${uploadUrlResp.status}): ${errText}` },
            502,
            env,
            request
          );
        }

        const uploadInfo = (await uploadUrlResp.json()) as {
          uploadUrl: string;
          authorizationToken: string;
        };

        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const safeName = sanitizeFilename(originalFilename);
        const objectKey = `voice-uploads/${user.id}/${timestamp}_${safeName}`;
        const encodedBzName = objectKey.split('/').map(encodeURIComponent).join('/');
        const digest = await sha1Hex(fileData);

        const putResp = await fetch(uploadInfo.uploadUrl, {
          method: 'POST',
          headers: {
            Authorization: uploadInfo.authorizationToken,
            'X-Bz-File-Name': encodedBzName,
            'Content-Type': mimeType,
            'X-Bz-Content-Sha1': digest,
            'X-Bz-Info-artist-id': encodeURIComponent(user.id),
            'X-Bz-Info-original-filename': encodeURIComponent(safeName),
          },
          body: fileData,
        });

        if (!putResp.ok) {
          const errText = await putResp.text();
          return jsonResponse(
            { detail: `B2 upload failed (${putResp.status}): ${errText}` },
            502,
            env,
            request
          );
        }

        return jsonResponse(
          {
            ok: true,
            r2_key: objectKey,
            original_filename: safeName,
            mime_type: mimeType,
            file_size_bytes: fileData.byteLength,
          },
          201,
          env,
          request
        );
      } catch (err) {
        return jsonResponse(
          { detail: err instanceof Error ? err.message : 'B2 upload error' },
          500,
          env,
          request
        );
      }
    }

    return jsonResponse({ detail: 'Not found' }, 404, env, request);
  },
};
