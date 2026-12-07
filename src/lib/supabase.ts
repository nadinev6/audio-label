import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export const SUPABASE_URL = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim() || '';
export const SUPABASE_ANON_KEY =
  (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim() || '';
export const SUPABASE_STORAGE_BUCKET =
  (import.meta.env.VITE_SUPABASE_STORAGE_BUCKET as string | undefined)?.trim() ||
  'audio-label-media';

// Optional external audio gateway (only needed if using an external R2/B2 Worker instead of Supabase Storage)
export const R2_WORKER_URL =
  ((import.meta.env.VITE_R2_WORKER_URL as string | undefined)?.trim() || '').replace(/\/$/, '');

export const ALGOLIA_APP_ID =
  (import.meta.env.VITE_ALGOLIA_APP_ID as string | undefined)?.trim() || '';
export const ALGOLIA_SEARCH_KEY =
  (import.meta.env.VITE_ALGOLIA_SEARCH_KEY as string | undefined)?.trim() || '';
export const ALGOLIA_INDEX_NAME =
  (import.meta.env.VITE_ALGOLIA_INDEX_NAME as string | undefined)?.trim() || '';

export const isCloudMode = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);
export const isAlgoliaConfigured = Boolean(ALGOLIA_APP_ID && ALGOLIA_SEARCH_KEY && ALGOLIA_INDEX_NAME);

export const supabase: SupabaseClient | null = isCloudMode
  ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    })
  : null;
