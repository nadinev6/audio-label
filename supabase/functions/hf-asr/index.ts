/**
 * Supabase Edge Function: hf-asr
 * Secure server-side proxy from Audio Label frontend -> any Hugging Face STT model
 * (default: openai/whisper-large-v3, or any fine-tuned HF repo / Dedicated Endpoint).
 *
 * Deploy (free tier = 500,000 calls/month):
 *   supabase secrets set HF_API_TOKEN=hf_your_token_here
 *   supabase functions deploy hf-asr
 */

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, apikey, x-client-info',
};

function resolveHfEndpoint(modelOrUrl: string): string {
  const trimmed = (modelOrUrl || '').trim() || 'openai/whisper-large-v3';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://router.huggingface.co/hf-inference/models/${trimmed.replace(/^\/+/, '')}`;
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ detail: 'Method not allowed' }), {
      status: 405,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
    });
  }

  try {
    const body = (await req.json()) as {
      audio_url?: string;
      model_url?: string;
      language?: string;
      hf_token?: string;
    };

    const audioUrl = (body.audio_url || '').trim();
    if (!audioUrl) {
      return new Response(JSON.stringify({ detail: 'audio_url is required' }), {
        status: 400,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      });
    }

    const hfToken = (body.hf_token || Deno.env.get('HF_API_TOKEN') || '').trim();
    if (!hfToken) {
      return new Response(
        JSON.stringify({
          detail:
            'HF_API_TOKEN not set. Configure it via Supabase secrets or enter a session token in STT Model settings.',
        }),
        { status: 400, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } }
      );
    }

    // Download audio bytes from signed Supabase Storage URL
    const audioResp = await fetch(audioUrl);
    if (!audioResp.ok) {
      return new Response(
        JSON.stringify({ detail: `Failed to fetch audio (${audioResp.status})` }),
        { status: 502, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } }
      );
    }
    const audioBytes = await audioResp.arrayBuffer();
    const contentType = audioResp.headers.get('Content-Type') || 'audio/mpeg';

    const endpoint = resolveHfEndpoint(body.model_url || 'openai/whisper-large-v3');
    const hfHeaders: Record<string, string> = {
      Authorization: `Bearer ${hfToken}`,
      'Content-Type': contentType,
    };
    if (body.language && body.language !== 'auto') {
      hfHeaders['X-Whisper-Language'] = body.language;
    }

    const hfResp = await fetch(endpoint, {
      method: 'POST',
      headers: hfHeaders,
      body: audioBytes,
    });

    if (!hfResp.ok) {
      const errText = await hfResp.text();
      return new Response(
        JSON.stringify({ detail: `Hugging Face error (${hfResp.status}): ${errText.slice(0, 300)}` }),
        { status: hfResp.status, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } }
      );
    }

    const payload = await hfResp.json();
    const rawText = Array.isArray(payload)
      ? payload[0]?.text || ''
      : payload?.text || payload?.generated_text || '';

    return new Response(
      JSON.stringify({
        text: String(rawText).trim(),
        source: body.model_url || 'openai/whisper-large-v3',
      }),
      { status: 200, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ detail: err instanceof Error ? err.message : 'STT proxy error' }),
      { status: 500, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } }
    );
  }
});
