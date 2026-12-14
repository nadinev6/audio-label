-- ============================================================================
-- Audio Label — Migration 005: Read-Aloud Prompt Decks & Recording Environment
-- Eliminates the transcription bottleneck for new cohorts (South Africa, Madagascar, etc.)
-- Run in Supabase SQL Editor AFTER migrations 001–004.
-- ============================================================================

-- 1. Prompt Decks (per region / dialect / project)
CREATE TABLE IF NOT EXISTS public.prompt_decks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID REFERENCES public.projects(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  country TEXT NOT NULL DEFAULT '',
  dialect TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  active BOOLEAN NOT NULL DEFAULT true,
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_prompt_decks_active ON public.prompt_decks (active, country, dialect);

-- 2. Individual Prompt Sentences (ordered, supports multi-speaker targets)
CREATE TABLE IF NOT EXISTS public.prompt_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  deck_id UUID NOT NULL REFERENCES public.prompt_decks(id) ON DELETE CASCADE,
  sequence_number INT NOT NULL,
  prompt_text TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  target_recordings INT NOT NULL DEFAULT 1 CHECK (target_recordings >= 1),
  completed_recordings INT NOT NULL DEFAULT 0 CHECK (completed_recordings >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (deck_id, sequence_number)
);

CREATE INDEX IF NOT EXISTS idx_prompt_items_deck ON public.prompt_items (deck_id, sequence_number);

-- 3. Link voice_uploads to prompts + capture quiet/noisy recording environment
ALTER TABLE public.voice_uploads
  ADD COLUMN IF NOT EXISTS prompt_item_id UUID REFERENCES public.prompt_items(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS prompt_text TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS recording_environment TEXT NOT NULL DEFAULT 'quiet';

CREATE INDEX IF NOT EXISTS idx_voice_uploads_prompt ON public.voice_uploads (prompt_item_id, artist_id);

-- 4. Row-Level Security
ALTER TABLE public.prompt_decks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.prompt_items ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "prompt_decks_select_auth" ON public.prompt_decks;
CREATE POLICY "prompt_decks_select_auth" ON public.prompt_decks
  FOR SELECT USING (auth.role() = 'authenticated' AND (active = true OR public.current_user_role() IN ('admin', 'qa')));

DROP POLICY IF EXISTS "prompt_decks_staff_write" ON public.prompt_decks;
CREATE POLICY "prompt_decks_staff_write" ON public.prompt_decks
  FOR ALL USING (public.current_user_role() IN ('admin', 'qa'));

DROP POLICY IF EXISTS "prompt_items_select_auth" ON public.prompt_items;
CREATE POLICY "prompt_items_select_auth" ON public.prompt_items
  FOR SELECT USING (auth.role() = 'authenticated');

DROP POLICY IF EXISTS "prompt_items_staff_write" ON public.prompt_items;
CREATE POLICY "prompt_items_staff_write" ON public.prompt_items
  FOR ALL USING (public.current_user_role() IN ('admin', 'qa'));

-- 5. Safe RPC to record prompt completion when a voice artist uploads a prompted clip
CREATE OR REPLACE FUNCTION public.mark_prompt_recorded(p_prompt_item_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  UPDATE public.prompt_items
  SET completed_recordings = completed_recordings + 1
  WHERE id = p_prompt_item_id;
END;
$$;

-- 6. Starter Read-Aloud Prompt Decks (South African English & Madagascar Malagasy/French)
DO $$
DECLARE
  v_za_deck UUID;
  v_mg_deck UUID;
  v_za_proj UUID;
  v_mg_proj UUID;
BEGIN
  SELECT id INTO v_za_proj FROM public.projects WHERE slug = 'za-en-pilot' LIMIT 1;
  SELECT id INTO v_mg_proj FROM public.projects WHERE slug = 'mg-fr-pilot' LIMIT 1;

  IF NOT EXISTS (SELECT 1 FROM public.prompt_decks WHERE title = 'South African English — Starter Read-Aloud Deck') THEN
    INSERT INTO public.prompt_decks (project_id, title, country, dialect, description)
    VALUES (
      v_za_proj,
      'South African English — Starter Read-Aloud Deck',
      'South Africa',
      'South African English',
      'Everyday South African English prompts covering greetings, directions, numbers, and local phrasing.'
    )
    RETURNING id INTO v_za_deck;

    INSERT INTO public.prompt_items (deck_id, sequence_number, prompt_text, notes, target_recordings) VALUES
      (v_za_deck, 1, 'Howzit, I am just checking if my parcel will be delivered to Sandton before three o''clock this afternoon.', 'Natural conversational pace', 3),
      (v_za_deck, 2, 'Please turn left at the next robot and continue straight past the shopping centre.', 'Everyday directions', 3),
      (v_za_deck, 3, 'We are planning a braai on Saturday afternoon if the weather stays clear in Cape Town.', 'Local vocabulary', 3),
      (v_za_deck, 4, 'Could you transfer two thousand five hundred rand to my savings account right now, please?', 'Numbers and banking', 3),
      (v_za_deck, 5, 'Load shedding starts at six pm in our area, so let us finish the meeting twenty minutes early.', 'Time and local context', 3),
      (v_za_deck, 6, 'I will be there just now, I am only waiting for the minibus taxi at the corner.', 'South African idiom', 3),
      (v_za_deck, 7, 'Can you confirm the appointment for Tuesday the fourteenth of July at half past nine in the morning?', 'Dates and times', 3),
      (v_za_deck, 8, 'The traffic on the N1 highway is moving slowly today because of roadworks near Midrand.', 'Highway and city names', 3),
      (v_za_deck, 9, 'Thank you so much for your help today, I really appreciate how quickly you sorted that out.', 'Customer support tone', 3),
      (v_za_deck, 10, 'Let me read back my phone number slowly: zero eight two, four five one, nine zero three seven.', 'Spoken digits', 3);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.prompt_decks WHERE title = 'Madagascar — Starter Malagasy & French Deck') THEN
    INSERT INTO public.prompt_decks (project_id, title, country, dialect, description)
    VALUES (
      v_mg_proj,
      'Madagascar — Starter Malagasy & French Deck',
      'Madagascar',
      'Code-Switching (Malagasy / French)',
      'Starter prompts in Malagasy, Malagasy French, and natural Antananarivo code-switching.'
    )
    RETURNING id INTO v_mg_deck;

    INSERT INTO public.prompt_items (deck_id, sequence_number, prompt_text, notes, target_recordings) VALUES
      (v_mg_deck, 1, 'Salama tompoko, manao ahoana ianao androany maraina?', 'Malagasy greeting', 3),
      (v_mg_deck, 2, 'Bonjour, est-ce que je peux réserver une table pour quatre personnes à midi trente?', 'Malagasy French', 3),
      (v_mg_deck, 3, 'Handeha ho any Analakely aho rahampitso maraina hividy voankazo sy legioma.', 'Antananarivo everyday', 3),
      (v_mg_deck, 4, 'Le taxi-brousse pour Antsirabe part à six heures précises de la gare routière.', 'Transport in French', 3),
      (v_mg_deck, 5, 'Misaotra betsaka amin''ny fanampiana, tena faly izahay nahita anao.', 'Polite Malagasy', 3),
      (v_mg_deck, 6, 'Mba jereo kely ny connexion internet azafady fa misy réunion amin''ny telo ora.', 'Malagasy/French code-switching', 3),
      (v_mg_deck, 7, 'Pourriez-vous confirmer le montant total en ariary avant de valider la commande?', 'Commerce and currency', 3),
      (v_mg_deck, 8, 'Mafana be ny andro aty Toamasina fa mahafinaritra ny rivotra avy any an-dranomasina.', 'Regional geography', 3);
  END IF;
END $$;
