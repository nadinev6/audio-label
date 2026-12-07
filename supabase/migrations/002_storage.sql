-- ============================================================================
-- Audio Label — Migration 002: Supabase Storage Private Audio Bucket & RLS
-- Run in Supabase SQL Editor (https://supabase.com/dashboard -> SQL Editor)
-- ============================================================================

-- 1. Create private bucket 'audio-label-media' (50 MB per file limit)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'audio-label-media',
  'audio-label-media',
  false,
  52428800,
  ARRAY[
    'audio/mpeg',
    'audio/mp3',
    'audio/ogg',
    'audio/opus',
    'audio/wav',
    'audio/x-wav',
    'audio/flac',
    'audio/mp4',
    'audio/m4a',
    'audio/webm',
    'video/webm'
  ]
)
ON CONFLICT (id) DO UPDATE SET
  public = false,
  file_size_limit = 52428800;

-- 2. Storage RLS policies on storage.objects
DROP POLICY IF EXISTS "audio_bucket_read_authenticated" ON storage.objects;
CREATE POLICY "audio_bucket_read_authenticated"
ON storage.objects FOR SELECT
TO authenticated
USING (bucket_id = 'audio-label-media');

DROP POLICY IF EXISTS "audio_bucket_voice_artist_upload" ON storage.objects;
CREATE POLICY "audio_bucket_voice_artist_upload"
ON storage.objects FOR INSERT
TO authenticated
WITH CHECK (
  bucket_id = 'audio-label-media'
  AND (
    public.current_user_role() IN ('admin', 'qa')
    OR (
      public.current_user_role() = 'voice_artist'
      AND (storage.foldername(name))[1] = 'voice-uploads'
      AND (storage.foldername(name))[2] = auth.uid()::text
    )
  )
);

DROP POLICY IF EXISTS "audio_bucket_admin_manage" ON storage.objects;
CREATE POLICY "audio_bucket_admin_manage"
ON storage.objects FOR UPDATE
TO authenticated
USING (
  bucket_id = 'audio-label-media'
  AND public.current_user_role() IN ('admin', 'qa')
);

DROP POLICY IF EXISTS "audio_bucket_admin_delete" ON storage.objects;
CREATE POLICY "audio_bucket_admin_delete"
ON storage.objects FOR DELETE
TO authenticated
USING (
  bucket_id = 'audio-label-media'
  AND public.current_user_role() IN ('admin', 'qa')
);
