import { useState, type FormEvent } from 'react';
import { Cpu, KeyRound, Save, Sparkles, Wand2, X } from 'lucide-react';
import {
  DEFAULT_HF_STT_MODEL,
  getSessionHfToken,
  setSessionHfToken,
} from '../lib/cloudApi';

interface CloudSttModalProps {
  projectName: string;
  initialModelUrl: string;
  initialLanguage: string;
  pendingCount: number;
  onSave: (payload: { hfModelUrl: string; hfLanguage: string }) => Promise<void>;
  onBatchTranscribe: (payload: {
    hfModelUrl: string;
    hfLanguage: string;
    onProgress: (done: number, total: number) => void;
  }) => Promise<{ updated: number; failed: number }>;
  onClose: () => void;
}

const PRESET_MODELS = [
  { label: 'Whisper Large v3 (Default)', value: 'openai/whisper-large-v3' },
  { label: 'Whisper Large v3 Turbo (Faster)', value: 'openai/whisper-large-v3-turbo' },
  { label: 'Meta MMS-1B-All (1,100+ langs incl. Malagasy)', value: 'facebook/mms-1b-all' },
];

const LANGUAGE_CHOICES = [
  { value: 'auto', label: 'Auto-detect' },
  { value: 'en', label: 'English (South African / Nigerian / etc.)' },
  { value: 'fr', label: 'French (Malagasy / Standard French)' },
  { value: 'mg', label: 'Malagasy' },
  { value: 'sw', label: 'Kiswahili' },
  { value: 'ha', label: 'Hausa' },
  { value: 'yo', label: 'Yoruba' },
  { value: 'ig', label: 'Igbo' },
  { value: 'zu', label: 'isiZulu' },
  { value: 'xh', label: 'isiXhosa' },
  { value: 'af', label: 'Afrikaans' },
];

export function CloudSttModal({
  projectName,
  initialModelUrl,
  initialLanguage,
  pendingCount,
  onSave,
  onBatchTranscribe,
  onClose,
}: CloudSttModalProps) {
  const [modelUrl, setModelUrl] = useState(initialModelUrl || DEFAULT_HF_STT_MODEL);
  const [language, setLanguage] = useState(initialLanguage || 'auto');
  const [sessionToken, setSessionToken] = useState(() => getSessionHfToken());
  const [saving, setSaving] = useState(false);
  const [batchRunning, setBatchRunning] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      setSessionHfToken(sessionToken.trim());
      await onSave({
        hfModelUrl: modelUrl.trim() || DEFAULT_HF_STT_MODEL,
        hfLanguage: language,
      });
      setStatusMsg('Saved STT model settings for this project.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save STT settings');
    } finally {
      setSaving(false);
    }
  };

  const handleBatch = async () => {
    setBatchRunning(true);
    setErrorMsg(null);
    setStatusMsg(null);
    setSessionHfToken(sessionToken.trim());
    try {
      const res = await onBatchTranscribe({
        hfModelUrl: modelUrl.trim() || DEFAULT_HF_STT_MODEL,
        hfLanguage: language,
        onProgress: (done, total) => setProgress({ done, total }),
      });
      setStatusMsg(
        `Pre-transcribed ${res.updated} pending clips` +
          (res.failed > 0 ? ` (${res.failed} failed — check HF token / model warmup).` : '.')
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Batch transcription failed');
    } finally {
      setBatchRunning(false);
      setProgress(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4">
      <div className="clay-card max-w-xl w-full p-6 space-y-5 max-h-[90vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-2xl bg-primary text-primary-foreground flex items-center justify-center">
              <Cpu className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-display text-base font-bold text-foreground">
                Hugging Face STT Model
              </h2>
              <p className="text-[11px] text-muted-foreground">
                Project: <strong className="text-foreground">{projectName}</strong>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="clay-btn-secondary p-2 cursor-pointer"
            aria-label="Close STT settings"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSave} className="space-y-4">
          <div className="space-y-1.5 text-xs">
            <label htmlFor="hf-model-input" className="font-semibold text-foreground block">
              Model Repo ID or Dedicated Inference Endpoint URL
            </label>
            <input
              id="hf-model-input"
              type="text"
              required
              value={modelUrl}
              onChange={(e) => setModelUrl(e.target.value)}
              placeholder="openai/whisper-large-v3 or https://xxx.endpoints.huggingface.cloud"
              className="w-full px-3.5 py-2.5 rounded-xl bg-muted border border-border/70 font-mono text-xs text-foreground"
            />
            <p className="text-[11px] text-muted-foreground">
              Paste a Hugging Face repo ID (e.g. <code>your-org/finetuned-whisper-za</code>) or a
              full HF Dedicated Endpoint URL.
            </p>
            <div className="flex flex-wrap gap-1.5 pt-1">
              {PRESET_MODELS.map((preset) => (
                <button
                  key={preset.value}
                  type="button"
                  onClick={() => setModelUrl(preset.value)}
                  className="clay-btn-secondary px-2.5 py-1 text-[11px] cursor-pointer"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <label className="space-y-1">
              <span className="font-semibold text-foreground block">Language Hint</span>
              <select
                value={language}
                onChange={(e) => setLanguage(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-muted border border-border/70 text-foreground"
              >
                {LANGUAGE_CHOICES.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className="font-semibold text-foreground flex items-center gap-1">
                <KeyRound className="w-3.5 h-3.5 text-primary" />
                HF Token (Session-Only, optional)
              </span>
              <input
                type="password"
                value={sessionToken}
                onChange={(e) => setSessionToken(e.target.value)}
                placeholder="hf_... (leave blank if set in Edge Function)"
                className="w-full px-3 py-2 rounded-xl bg-muted border border-border/70 font-mono text-xs text-foreground"
              />
            </label>
          </div>

          <p className="text-[11px] text-muted-foreground bg-muted/60 rounded-xl p-3 leading-relaxed">
            <Sparkles className="w-3.5 h-3.5 text-primary inline mr-1" />
            <strong>How it stays secure:</strong> Your session token stays only in this browser tab
            (never saved to Postgres or shown to labelers). For team-wide 1-click{' '}
            <strong>Refresh ASR</strong> without pasting a token, set <code>HF_API_TOKEN</code> on
            the free <code>hf-asr</code> Supabase Edge Function.
          </p>

          {errorMsg && (
            <div className="rounded-xl bg-destructive/10 border border-destructive/30 px-3.5 py-2.5 text-xs text-destructive">
              {errorMsg}
            </div>
          )}

          {statusMsg && (
            <div className="rounded-xl bg-primary/10 border border-primary/30 px-3.5 py-2.5 text-xs text-primary">
              {statusMsg}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
            <button
              type="button"
              onClick={() => void handleBatch()}
              disabled={batchRunning || pendingCount === 0}
              className="clay-btn-secondary inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold cursor-pointer disabled:opacity-45"
            >
              <Wand2 className="w-3.5 h-3.5 text-accent" />
              {batchRunning && progress
                ? `Transcribing ${progress.done}/${progress.total}...`
                : `Pre-Transcribe Pending (${pendingCount})`}
            </button>

            <button
              type="submit"
              disabled={saving}
              className="clay-btn-primary inline-flex items-center gap-1.5 px-5 py-2 text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              {saving ? 'Saving...' : 'Save STT Model'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
