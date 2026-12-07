-- ============================================================================
-- Audio Label — Migration 003: Regions, Dialects, & "Both Roles" Support
-- Aligns audio-label with Accent Labs CareersPage.tsx + South Africa / Madagascar cohorts.
-- Run in Supabase SQL Editor AFTER 001_init.sql and 002_storage.sql.
-- ============================================================================

-- 1. Expand profiles with country, dialects[], and 'both' role (Voice Artist + Evaluator)
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS country TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS dialects TEXT[] NOT NULL DEFAULT '{}';

ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_role_check;
ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_role_check
  CHECK (role IN ('admin', 'qa', 'labeler', 'voice_artist', 'both'));

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  requested_role TEXT;
  safe_role TEXT;
  meta_country TEXT;
  meta_dialects TEXT[];
BEGIN
  requested_role := COALESCE(NEW.raw_user_meta_data->>'role', 'labeler');
  IF requested_role IN ('labeler', 'voice_artist', 'both') THEN
    safe_role := requested_role;
  ELSE
    safe_role := 'labeler';
  END IF;

  meta_country := COALESCE(NEW.raw_user_meta_data->>'country', '');
  SELECT COALESCE(array_agg(elem), '{}') INTO meta_dialects
  FROM jsonb_array_elements_text(
    CASE
      WHEN jsonb_typeof(NEW.raw_user_meta_data->'dialects') = 'array'
        THEN NEW.raw_user_meta_data->'dialects'
      ELSE '[]'::jsonb
    END
  ) AS elem;

  INSERT INTO public.profiles (id, email, display_name, role, country, dialects)
  VALUES (
    NEW.id,
    COALESCE(NEW.email, ''),
    COALESCE(NULLIF(NEW.raw_user_meta_data->>'display_name', ''), split_part(COALESCE(NEW.email, 'user'), '@', 1)),
    safe_role,
    meta_country,
    meta_dialects
  )
  ON CONFLICT (id) DO NOTHING;

  RETURN NEW;
END;
$$;

-- 2. Add region & target_dialects to projects + seed South Africa & Madagascar cohorts
ALTER TABLE public.projects
  ADD COLUMN IF NOT EXISTS region TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS target_dialects TEXT[] NOT NULL DEFAULT '{}';

UPDATE public.projects
SET region = 'Nigeria', target_dialects = ARRAY['Nigerian Pidgin (Naijá)', 'Nigerian English', 'Hausa', 'Igbo', 'Yoruba']
WHERE slug = 'pilot-v1' AND region = '';

INSERT INTO public.projects (slug, name, description, region, target_dialects, iaa_overlap_pct, active)
VALUES
  (
    'za-en-pilot',
    'South African English Cohort (40h Cap)',
    'South African English and multilingual South African speech collection & verbatim review (10% IAA)',
    'South Africa',
    ARRAY['South African English', 'isiZulu', 'isiXhosa', 'Afrikaans', 'Setswana', 'Sesotho'],
    10.00,
    true
  ),
  (
    'mg-fr-pilot',
    'Madagascar — Malagasy & French Dialects (40h Cap)',
    'Malagasy regional dialects, Malagasy French, and Malagasy/French code-switching cohort (10% IAA)',
    'Madagascar',
    ARRAY['Malagasy (Merina / Official)', 'Malagasy French', 'Standard French', 'Code-Switching (Malagasy / French)'],
    10.00,
    true
  )
ON CONFLICT (slug) DO NOTHING;

-- 3. Add country & dialect columns to tasks (indexed for dialect-aware claiming)
ALTER TABLE public.tasks
  ADD COLUMN IF NOT EXISTS country TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS dialect TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_tasks_region_dialect
  ON public.tasks (project_id, status, country, dialect);

-- 4. Add country & multi-select dialects[] to voice_uploads & allow 'both' role
ALTER TABLE public.voice_uploads
  ADD COLUMN IF NOT EXISTS country TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS dialects TEXT[] NOT NULL DEFAULT '{}';

DROP POLICY IF EXISTS "voice_uploads_insert_own" ON public.voice_uploads;
CREATE POLICY "voice_uploads_insert_own" ON public.voice_uploads
  FOR INSERT WITH CHECK (
    artist_id = auth.uid()
    AND public.current_user_role() IN ('voice_artist', 'both', 'admin')
  );

DROP POLICY IF EXISTS "audio_bucket_voice_artist_upload" ON storage.objects;
CREATE POLICY "audio_bucket_voice_artist_upload"
ON storage.objects FOR INSERT
TO authenticated
WITH CHECK (
  bucket_id = 'audio-label-media'
  AND (
    public.current_user_role() IN ('admin', 'qa')
    OR (
      public.current_user_role() IN ('voice_artist', 'both')
      AND (storage.foldername(name))[1] = 'voice-uploads'
      AND (storage.foldername(name))[2] = auth.uid()::text
    )
  )
);

-- 5. Dialect-aware claim_next_task (supports 'both' role & routes by profile dialects/country)
CREATE OR REPLACE FUNCTION public.claim_next_task(p_project_id UUID DEFAULT NULL)
RETURNS SETOF public.tasks
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_role TEXT;
  v_country TEXT;
  v_dialects TEXT[];
  v_project UUID := p_project_id;
  v_task_id UUID;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT role, country, dialects INTO v_role, v_country, v_dialects
  FROM public.profiles WHERE id = v_uid;

  IF v_role NOT IN ('labeler', 'both', 'qa', 'admin') THEN
    RAISE EXCEPTION 'Role % is not permitted to claim labeling tasks', COALESCE(v_role, 'unknown');
  END IF;

  IF v_project IS NULL THEN
    SELECT id INTO v_project FROM public.projects WHERE active = true ORDER BY created_at ASC LIMIT 1;
  END IF;

  -- Purge expired leases
  DELETE FROM public.task_claims WHERE expires_at <= now();

  -- Return existing active claim for this reviewer if one exists
  SELECT c.task_id INTO v_task_id
  FROM public.task_claims c
  JOIN public.tasks t ON t.id = c.task_id
  WHERE c.reviewer_id = v_uid
    AND t.project_id = v_project
    AND t.status = 'pending'
  ORDER BY c.claimed_at ASC
  LIMIT 1;

  IF v_task_id IS NOT NULL THEN
    UPDATE public.task_claims
    SET expires_at = now() + interval '30 minutes'
    WHERE task_id = v_task_id AND reviewer_id = v_uid;

    RETURN QUERY SELECT * FROM public.tasks WHERE id = v_task_id;
    RETURN;
  END IF;

  -- Claim next highest-priority open slot matching reviewer's dialect/country when configured
  SELECT t.id INTO v_task_id
  FROM public.tasks t
  WHERE t.project_id = v_project
    AND t.status = 'pending'
    AND NOT EXISTS (
      SELECT 1 FROM public.annotations a
      WHERE a.task_id = t.id AND a.reviewer_id = v_uid
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.task_skips s
      WHERE s.task_id = t.id AND s.reviewer_id = v_uid
    )
    AND (
      -- Admins/QA or reviewers with no dialect restriction can claim any task
      v_role IN ('admin', 'qa')
      OR (COALESCE(array_length(v_dialects, 1), 0) = 0 AND COALESCE(v_country, '') = '')
      OR t.dialect = ''
      OR t.dialect = ANY(v_dialects)
      OR (COALESCE(v_country, '') <> '' AND lower(t.country) = lower(v_country) AND COALESCE(array_length(v_dialects, 1), 0) = 0)
    )
    AND (
      t.completed_annotations + (
        SELECT count(*) FROM public.task_claims c
        WHERE c.task_id = t.id AND c.expires_at > now()
      )
    ) < t.required_annotations
  ORDER BY
    -- Prefer exact dialect match first
    CASE WHEN t.dialect <> '' AND t.dialect = ANY(v_dialects) THEN 0 ELSE 1 END ASC,
    t.priority_score DESC,
    t.task_number ASC
  FOR UPDATE OF t SKIP LOCKED
  LIMIT 1;

  IF v_task_id IS NULL THEN
    RETURN;
  END IF;

  INSERT INTO public.task_claims (task_id, reviewer_id, claimed_at, expires_at)
  VALUES (v_task_id, v_uid, now(), now() + interval '30 minutes')
  ON CONFLICT (task_id, reviewer_id)
  DO UPDATE SET claimed_at = now(), expires_at = now() + interval '30 minutes';

  RETURN QUERY SELECT * FROM public.tasks WHERE id = v_task_id;
END;
$$;
