-- ============================================================================
-- Audio Label — Migration 004: Per-Project Hugging Face STT Model Config
-- Lets Admins switch from default openai/whisper-large-v3 to any fine-tuned HF
-- model or Dedicated HF Inference Endpoint directly from the frontend.
-- ============================================================================

ALTER TABLE public.projects
  ADD COLUMN IF NOT EXISTS hf_model_url TEXT NOT NULL DEFAULT 'openai/whisper-large-v3',
  ADD COLUMN IF NOT EXISTS hf_language TEXT NOT NULL DEFAULT 'auto';

-- RPC allowing authenticated reviewers/admins to persist refreshed HF ASR drafts
CREATE OR REPLACE FUNCTION public.update_task_asr_draft(
  p_task_id UUID,
  p_raw_asr_text TEXT,
  p_asr_source TEXT DEFAULT 'huggingface'
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_role TEXT := public.current_user_role();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF v_role NOT IN ('admin', 'qa', 'labeler', 'both') THEN
    RAISE EXCEPTION 'Insufficient permissions to refresh ASR draft';
  END IF;

  UPDATE public.tasks
  SET
    raw_asr_text = COALESCE(p_raw_asr_text, ''),
    asr_source = COALESCE(NULLIF(p_asr_source, ''), 'huggingface'),
    updated_at = now()
  WHERE id = p_task_id;
END;
$$;
