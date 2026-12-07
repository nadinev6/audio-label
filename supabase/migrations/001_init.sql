-- ============================================================================
-- Audio Label — Option A Serverless Schema (Supabase Free Tier + 10% IAA)
-- Run in Supabase SQL Editor (https://supabase.com/dashboard -> SQL Editor)
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ── 1. Profiles & Role Helper ────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'labeler'
    CHECK (role IN ('admin', 'qa', 'labeler', 'voice_artist')),
  languages TEXT[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION public.current_user_role()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT role FROM public.profiles WHERE id = auth.uid();
$$;

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  requested_role TEXT;
  safe_role TEXT;
BEGIN
  requested_role := COALESCE(NEW.raw_user_meta_data->>'role', 'labeler');
  -- Prevent self-signup privilege escalation; promote admins/QA via SQL Editor or service key.
  IF requested_role IN ('labeler', 'voice_artist') THEN
    safe_role := requested_role;
  ELSE
    safe_role := 'labeler';
  END IF;

  INSERT INTO public.profiles (id, email, display_name, role)
  VALUES (
    NEW.id,
    COALESCE(NEW.email, ''),
    COALESCE(NULLIF(NEW.raw_user_meta_data->>'display_name', ''), split_part(COALESCE(NEW.email, 'user'), '@', 1)),
    safe_role
  )
  ON CONFLICT (id) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- ── 2. Projects ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.projects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  iaa_overlap_pct NUMERIC(5,2) NOT NULL DEFAULT 10.00,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.projects (slug, name, description, iaa_overlap_pct)
VALUES (
  'pilot-v1',
  'Naija & Field ASR Pilot (20-60h)',
  'Pre-cleaned 30s audio segments with 10% double-annotation IAA overlap',
  10.00
)
ON CONFLICT (slug) DO NOTHING;

-- ── 3. Tasks ─────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  task_number SERIAL,
  sequence_index INT NOT NULL DEFAULT 0,
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  object_id TEXT UNIQUE,
  filename TEXT NOT NULL,
  source_file TEXT NOT NULL DEFAULT '',
  audio_key TEXT NOT NULL,
  audio_url TEXT NOT NULL DEFAULT '',
  start_time NUMERIC(10,2) NOT NULL DEFAULT 0,
  end_time NUMERIC(10,2) NOT NULL DEFAULT 30,
  duration NUMERIC(10,2) NOT NULL DEFAULT 30,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'completed', 'skipped', 'flagged')),
  cleaner_method TEXT NOT NULL DEFAULT 'builtin'
    CHECK (cleaner_method IN ('builtin', 'mcp')),
  enrichment_metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  metadata_tags TEXT[] NOT NULL DEFAULT '{}',
  raw_asr_text TEXT NOT NULL DEFAULT '',
  asr_source TEXT NOT NULL DEFAULT 'offline_whisper',
  asr_confidence NUMERIC(5,4),
  priority_score DOUBLE PRECISION NOT NULL DEFAULT 0,
  required_annotations INT NOT NULL DEFAULT 1 CHECK (required_annotations >= 1),
  completed_annotations INT NOT NULL DEFAULT 0 CHECK (completed_annotations >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_tasks_queue
  ON public.tasks (project_id, status, priority_score DESC, task_number ASC);
CREATE INDEX IF NOT EXISTS idx_tasks_object_id
  ON public.tasks (object_id);

-- ── 4. Task Claims (30-min Lease) & Per-Reviewer Skips ───────────────────────
CREATE TABLE IF NOT EXISTS public.task_claims (
  task_id UUID NOT NULL REFERENCES public.tasks(id) ON DELETE CASCADE,
  reviewer_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  claimed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '30 minutes'),
  PRIMARY KEY (task_id, reviewer_id)
);

CREATE INDEX IF NOT EXISTS idx_task_claims_expires ON public.task_claims (expires_at);

CREATE TABLE IF NOT EXISTS public.task_skips (
  task_id UUID NOT NULL REFERENCES public.tasks(id) ON DELETE CASCADE,
  reviewer_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  reason TEXT NOT NULL DEFAULT '',
  skipped_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (task_id, reviewer_id)
);

-- ── 5. Annotations (Supports Multi-Reviewer IAA) ─────────────────────────────
CREATE TABLE IF NOT EXISTS public.annotations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id UUID NOT NULL REFERENCES public.tasks(id) ON DELETE CASCADE,
  reviewer_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  verified_transcription TEXT NOT NULL,
  ls_result JSONB NOT NULL DEFAULT '[]'::jsonb,
  metadata_tags TEXT[] NOT NULL DEFAULT '{}',
  edit_distance INT NOT NULL DEFAULT 0,
  time_spent_ms INT NOT NULL DEFAULT 0,
  validation_warnings JSONB NOT NULL DEFAULT '[]'::jsonb,
  qa_status TEXT NOT NULL DEFAULT 'submitted'
    CHECK (qa_status IN ('submitted', 'approved', 'rejected')),
  qa_notes TEXT NOT NULL DEFAULT '',
  qa_reviewer_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (task_id, reviewer_id)
);

CREATE INDEX IF NOT EXISTS idx_annotations_task ON public.annotations (task_id);
CREATE INDEX IF NOT EXISTS idx_annotations_reviewer ON public.annotations (reviewer_id);
CREATE INDEX IF NOT EXISTS idx_annotations_qa ON public.annotations (qa_status, submitted_at DESC);

-- ── 6. Voice Artist Uploads ──────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.voice_uploads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  artist_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  r2_key TEXT NOT NULL UNIQUE,
  original_filename TEXT NOT NULL,
  mime_type TEXT NOT NULL DEFAULT 'audio/webm',
  file_size_bytes BIGINT NOT NULL DEFAULT 0,
  duration_s NUMERIC(10,2),
  language TEXT NOT NULL DEFAULT 'naija',
  accent TEXT NOT NULL DEFAULT '',
  gender TEXT NOT NULL DEFAULT '',
  age_group TEXT NOT NULL DEFAULT '',
  domain TEXT NOT NULL DEFAULT 'spontaneous',
  consent_granted BOOLEAN NOT NULL DEFAULT false CHECK (consent_granted = true),
  consent_version TEXT NOT NULL DEFAULT 'v1-2026',
  notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'uploaded'
    CHECK (status IN ('uploaded', 'cleaning', 'queued', 'rejected')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_voice_uploads_artist ON public.voice_uploads (artist_id, created_at DESC);

-- ── 7. Row-Level Security (RLS) ──────────────────────────────────────────────
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.task_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.task_skips ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.annotations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.voice_uploads ENABLE ROW LEVEL SECURITY;

-- Profiles: users read/update own display_name; admin/qa read all
CREATE POLICY "profiles_select_self_or_staff" ON public.profiles
  FOR SELECT USING (id = auth.uid() OR public.current_user_role() IN ('admin', 'qa'));

CREATE POLICY "profiles_update_self" ON public.profiles
  FOR UPDATE USING (id = auth.uid())
  WITH CHECK (id = auth.uid() AND role = (SELECT p.role FROM public.profiles p WHERE p.id = auth.uid()));

-- Projects: any authenticated user can view active projects; admins manage
CREATE POLICY "projects_select_auth" ON public.projects
  FOR SELECT USING (auth.role() = 'authenticated');

CREATE POLICY "projects_admin_all" ON public.projects
  FOR ALL USING (public.current_user_role() = 'admin');

-- Tasks: admin/qa see all; labelers see tasks they currently claimed or already annotated
CREATE POLICY "tasks_select_staff_or_claimed" ON public.tasks
  FOR SELECT USING (
    public.current_user_role() IN ('admin', 'qa')
    OR EXISTS (
      SELECT 1 FROM public.task_claims c
      WHERE c.task_id = tasks.id AND c.reviewer_id = auth.uid() AND c.expires_at > now()
    )
    OR EXISTS (
      SELECT 1 FROM public.annotations a
      WHERE a.task_id = tasks.id AND a.reviewer_id = auth.uid()
    )
  );

CREATE POLICY "tasks_admin_write" ON public.tasks
  FOR ALL USING (public.current_user_role() = 'admin');

-- Task claims & skips: own rows or staff
CREATE POLICY "claims_select_own_or_staff" ON public.task_claims
  FOR SELECT USING (reviewer_id = auth.uid() OR public.current_user_role() IN ('admin', 'qa'));

CREATE POLICY "skips_select_own_or_staff" ON public.task_skips
  FOR SELECT USING (reviewer_id = auth.uid() OR public.current_user_role() IN ('admin', 'qa'));

-- Annotations: labelers see only their own annotations (critical for blind IAA!); admin/qa see all
CREATE POLICY "annotations_select_own_or_staff" ON public.annotations
  FOR SELECT USING (reviewer_id = auth.uid() OR public.current_user_role() IN ('admin', 'qa'));

-- Voice uploads: artists insert & view their own; admin/qa view/manage all
CREATE POLICY "voice_uploads_insert_own" ON public.voice_uploads
  FOR INSERT WITH CHECK (
    artist_id = auth.uid()
    AND public.current_user_role() IN ('voice_artist', 'admin')
  );

CREATE POLICY "voice_uploads_select_own_or_staff" ON public.voice_uploads
  FOR SELECT USING (
    artist_id = auth.uid()
    OR public.current_user_role() IN ('admin', 'qa')
  );

CREATE POLICY "voice_uploads_admin_update" ON public.voice_uploads
  FOR UPDATE USING (public.current_user_role() IN ('admin', 'qa'));

-- ── 8. Atomic Queue & IAA RPC Functions ──────────────────────────────────────

-- Atomically claim the next available task for the authenticated reviewer.
-- Respects required_annotations (1 normal, 2 for 10% IAA overlap) and ensures
-- the same reviewer never double-labels an IAA clip.
CREATE OR REPLACE FUNCTION public.claim_next_task(p_project_id UUID DEFAULT NULL)
RETURNS SETOF public.tasks
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_role TEXT;
  v_project UUID := p_project_id;
  v_task_id UUID;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid;
  IF v_role NOT IN ('labeler', 'qa', 'admin') THEN
    RAISE EXCEPTION 'Role % is not permitted to claim labeling tasks', COALESCE(v_role, 'unknown');
  END IF;

  IF v_project IS NULL THEN
    SELECT id INTO v_project FROM public.projects WHERE active = true ORDER BY created_at ASC LIMIT 1;
  END IF;

  -- 1. Purge expired leases
  DELETE FROM public.task_claims WHERE expires_at <= now();

  -- 2. Return existing active claim for this reviewer if one exists (and renew lease)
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

  -- 3. Claim next highest-priority open slot with row-level lock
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
      t.completed_annotations + (
        SELECT count(*) FROM public.task_claims c
        WHERE c.task_id = t.id AND c.expires_at > now()
      )
    ) < t.required_annotations
  ORDER BY t.priority_score DESC, t.task_number ASC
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

-- Submit or update an annotation for a task
CREATE OR REPLACE FUNCTION public.submit_task_annotation(
  p_task_id UUID,
  p_verified_transcription TEXT,
  p_ls_result JSONB DEFAULT '[]'::jsonb,
  p_metadata_tags TEXT[] DEFAULT '{}',
  p_edit_distance INT DEFAULT 0,
  p_time_spent_ms INT DEFAULT 0,
  p_validation_warnings JSONB DEFAULT '[]'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_annotation_id UUID;
  v_completed INT;
  v_required INT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  INSERT INTO public.annotations (
    task_id, reviewer_id, verified_transcription, ls_result,
    metadata_tags, edit_distance, time_spent_ms, validation_warnings,
    qa_status, submitted_at, updated_at
  )
  VALUES (
    p_task_id, v_uid, p_verified_transcription, COALESCE(p_ls_result, '[]'::jsonb),
    COALESCE(p_metadata_tags, '{}'), GREATEST(0, COALESCE(p_edit_distance, 0)),
    GREATEST(0, COALESCE(p_time_spent_ms, 0)), COALESCE(p_validation_warnings, '[]'::jsonb),
    'submitted', now(), now()
  )
  ON CONFLICT (task_id, reviewer_id) DO UPDATE SET
    verified_transcription = EXCLUDED.verified_transcription,
    ls_result = EXCLUDED.ls_result,
    metadata_tags = EXCLUDED.metadata_tags,
    edit_distance = EXCLUDED.edit_distance,
    time_spent_ms = EXCLUDED.time_spent_ms,
    validation_warnings = EXCLUDED.validation_warnings,
    qa_status = 'submitted',
    updated_at = now()
  RETURNING id INTO v_annotation_id;

  -- Release this reviewer's lease
  DELETE FROM public.task_claims WHERE task_id = p_task_id AND reviewer_id = v_uid;

  -- Recompute valid (non-rejected) annotation count
  SELECT count(*) INTO v_completed
  FROM public.annotations
  WHERE task_id = p_task_id AND qa_status <> 'rejected';

  SELECT required_annotations INTO v_required
  FROM public.tasks
  WHERE id = p_task_id;

  UPDATE public.tasks
  SET
    completed_annotations = v_completed,
    status = CASE WHEN v_completed >= v_required THEN 'completed' ELSE 'pending' END,
    updated_at = now()
  WHERE id = p_task_id;

  RETURN jsonb_build_object(
    'annotation_id', v_annotation_id,
    'completed_annotations', v_completed,
    'required_annotations', v_required
  );
END;
$$;

-- Skip a claimed task (only affects this reviewer unless >= 2 reviewers skip it)
CREATE OR REPLACE FUNCTION public.skip_claimed_task(
  p_task_id UUID,
  p_reason TEXT DEFAULT ''
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_skip_count INT;
  v_completed INT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  DELETE FROM public.task_claims WHERE task_id = p_task_id AND reviewer_id = v_uid;

  INSERT INTO public.task_skips (task_id, reviewer_id, reason)
  VALUES (p_task_id, v_uid, COALESCE(p_reason, ''))
  ON CONFLICT (task_id, reviewer_id) DO UPDATE SET
    reason = EXCLUDED.reason,
    skipped_at = now();

  SELECT count(*) INTO v_skip_count FROM public.task_skips WHERE task_id = p_task_id;
  SELECT completed_annotations INTO v_completed FROM public.tasks WHERE id = p_task_id;

  IF v_completed = 0 AND v_skip_count >= 2 THEN
    UPDATE public.tasks SET status = 'skipped', updated_at = now() WHERE id = p_task_id;
  END IF;
END;
$$;

-- Workspace summary stats (fast aggregate, avoids sending 7k rows to labelers)
CREATE OR REPLACE FUNCTION public.get_workspace_stats(p_project_id UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_project UUID := p_project_id;
  v_total INT;
  v_pending INT;
  v_skipped INT;
  v_completed INT;
  v_my_completed INT;
  v_iaa_total INT;
  v_iaa_ready INT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF v_project IS NULL THEN
    SELECT id INTO v_project FROM public.projects WHERE active = true ORDER BY created_at ASC LIMIT 1;
  END IF;

  SELECT
    count(*),
    count(*) FILTER (WHERE status = 'pending'),
    count(*) FILTER (WHERE status = 'skipped'),
    count(*) FILTER (WHERE status = 'completed'),
    count(*) FILTER (WHERE required_annotations >= 2),
    count(*) FILTER (WHERE required_annotations >= 2 AND completed_annotations >= 2)
  INTO v_total, v_pending, v_skipped, v_completed, v_iaa_total, v_iaa_ready
  FROM public.tasks
  WHERE project_id = v_project;

  SELECT count(*) INTO v_my_completed
  FROM public.annotations a
  JOIN public.tasks t ON t.id = a.task_id
  WHERE t.project_id = v_project AND a.reviewer_id = v_uid;

  RETURN jsonb_build_object(
    'project_id', v_project,
    'total', COALESCE(v_total, 0),
    'pending', COALESCE(v_pending, 0),
    'skipped', COALESCE(v_skipped, 0),
    'completed', COALESCE(v_completed, 0),
    'my_completed', COALESCE(v_my_completed, 0),
    'iaa_total', COALESCE(v_iaa_total, 0),
    'iaa_ready', COALESCE(v_iaa_ready, 0)
  );
END;
$$;

-- Admin/QA: list tasks with >= 2 annotations for side-by-side IAA adjudication
CREATE OR REPLACE FUNCTION public.get_iaa_pairs(
  p_project_id UUID DEFAULT NULL,
  p_limit INT DEFAULT 100
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role TEXT := public.current_user_role();
  v_project UUID := p_project_id;
  v_result JSONB;
BEGIN
  IF v_role NOT IN ('admin', 'qa') THEN
    RAISE EXCEPTION 'QA or Admin role required';
  END IF;

  IF v_project IS NULL THEN
    SELECT id INTO v_project FROM public.projects WHERE active = true ORDER BY created_at ASC LIMIT 1;
  END IF;

  SELECT COALESCE(jsonb_agg(row_obj), '[]'::jsonb) INTO v_result
  FROM (
    SELECT jsonb_build_object(
      'task_id', t.id,
      'task_number', t.task_number,
      'filename', t.filename,
      'audio_path', COALESCE(NULLIF(t.audio_url, ''), t.audio_key),
      'raw_asr_text', t.raw_asr_text,
      'annotations', (
        SELECT jsonb_agg(
          jsonb_build_object(
            'id', a.id,
            'reviewer_id', a.reviewer_id,
            'reviewer_name', COALESCE(NULLIF(p.display_name, ''), p.email),
            'verified_transcription', a.verified_transcription,
            'metadata_tags', a.metadata_tags,
            'time_spent_ms', a.time_spent_ms,
            'qa_status', a.qa_status,
            'submitted_at', a.submitted_at
          )
          ORDER BY a.submitted_at ASC
        )
        FROM public.annotations a
        JOIN public.profiles p ON p.id = a.reviewer_id
        WHERE a.task_id = t.id
      )
    ) AS row_obj
    FROM public.tasks t
    WHERE t.project_id = v_project
      AND t.required_annotations >= 2
      AND t.completed_annotations >= 2
    ORDER BY t.updated_at DESC
    LIMIT LEAST(GREATEST(p_limit, 1), 500)
  ) sub;

  RETURN v_result;
END;
$$;

-- Admin/QA: approve or reject an annotation (rejection reopens the task slot)
CREATE OR REPLACE FUNCTION public.set_annotation_qa_status(
  p_annotation_id UUID,
  p_qa_status TEXT,
  p_qa_notes TEXT DEFAULT ''
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role TEXT := public.current_user_role();
  v_task_id UUID;
  v_completed INT;
  v_required INT;
BEGIN
  IF v_role NOT IN ('admin', 'qa') THEN
    RAISE EXCEPTION 'QA or Admin role required';
  END IF;

  IF p_qa_status NOT IN ('submitted', 'approved', 'rejected') THEN
    RAISE EXCEPTION 'Invalid qa_status: %', p_qa_status;
  END IF;

  UPDATE public.annotations
  SET
    qa_status = p_qa_status,
    qa_notes = COALESCE(p_qa_notes, ''),
    qa_reviewer_id = auth.uid(),
    updated_at = now()
  WHERE id = p_annotation_id
  RETURNING task_id INTO v_task_id;

  IF v_task_id IS NULL THEN
    RAISE EXCEPTION 'Annotation not found';
  END IF;

  SELECT count(*) INTO v_completed
  FROM public.annotations
  WHERE task_id = v_task_id AND qa_status <> 'rejected';

  SELECT required_annotations INTO v_required
  FROM public.tasks
  WHERE id = v_task_id;

  UPDATE public.tasks
  SET
    completed_annotations = v_completed,
    status = CASE WHEN v_completed >= v_required THEN 'completed' ELSE 'pending' END,
    updated_at = now()
  WHERE id = v_task_id;
END;
$$;

-- Admin/QA: requeue a task back to pending
CREATE OR REPLACE FUNCTION public.requeue_task(p_task_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF public.current_user_role() NOT IN ('admin', 'qa') THEN
    RAISE EXCEPTION 'QA or Admin role required';
  END IF;

  DELETE FROM public.task_claims WHERE task_id = p_task_id;
  DELETE FROM public.task_skips WHERE task_id = p_task_id;

  UPDATE public.tasks
  SET status = 'pending', updated_at = now()
  WHERE id = p_task_id;
END;
$$;
