import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  Check,
  CheckCircle2,
  Clock,
  FileAudio,
  Globe,
  Mic,
  RefreshCw,
  ShieldCheck,
  Square,
  Trash2,
  Upload,
} from 'lucide-react';
import { cloudApi, signR2Keys } from '../lib/cloudApi';
import {
  COUNTRY_OPTIONS,
  DOMAIN_OPTIONS,
  getDialectsForCountry,
  type CountryOption,
} from '../lib/dialects';
import { isCloudMode } from '../lib/supabase';
import type { UserProfile, VoiceUploadRecord } from '../types';

interface VoiceArtistPortalProps {
  profile: UserProfile;
  onNotify: (toast: {
    tone: 'info' | 'success' | 'warning' | 'error';
    title: string;
    detail?: string;
  }) => void;
}

function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function resolveInitialCountry(profileCountry?: string): CountryOption {
  if (profileCountry && (COUNTRY_OPTIONS as readonly string[]).includes(profileCountry)) {
    return profileCountry as CountryOption;
  }
  return 'South Africa';
}

export function VoiceArtistPortal({ profile, onNotify }: VoiceArtistPortalProps) {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [durationSec, setDurationSec] = useState<number | null>(null);

  // Microphone recording state
  const [isRecording, setIsRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const timerRef = useRef<number | null>(null);

  // Region & dialect metadata (aligned with Accent Labs CareersPage.tsx + Madagascar)
  const initialCountry = resolveInitialCountry(profile.country);
  const [country, setCountry] = useState<CountryOption>(initialCountry);
  const [customCountry, setCustomCountry] = useState(
    profile.country && !(COUNTRY_OPTIONS as readonly string[]).includes(profile.country)
      ? profile.country
      : ''
  );
  const [selectedDialects, setSelectedDialects] = useState<string[]>(() => {
    if (profile.dialects && profile.dialects.length > 0) return profile.dialects;
    const defaults = getDialectsForCountry(initialCountry);
    return defaults.length > 0 ? [defaults[0]] : [];
  });
  const [otherDialect, setOtherDialect] = useState('');
  const [gender, setGender] = useState('');
  const [ageGroup, setAgeGroup] = useState('18-29');
  const [domain, setDomain] = useState('spontaneous');
  const [notes, setNotes] = useState('');
  const [consentGranted, setConsentGranted] = useState(false);

  // Upload & history state
  const [uploading, setUploading] = useState(false);
  const [uploads, setUploads] = useState<VoiceUploadRecord[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [signedUrls, setSignedUrls] = useState<Record<string, string>>({});

  const availableDialects = country === 'Other' ? [] : getDialectsForCountry(country);
  const hasOtherDialect = selectedDialects.includes('Other');

  const handleCountryChange = (next: CountryOption) => {
    setCountry(next);
    setCustomCountry('');
    setOtherDialect('');
    if (next === 'Other') {
      setSelectedDialects([]);
    } else {
      const options = getDialectsForCountry(next);
      setSelectedDialects(options.length > 0 ? [options[0]] : []);
    }
  };

  const toggleDialect = (dialect: string) => {
    setSelectedDialects((prev) =>
      prev.includes(dialect) ? prev.filter((d) => d !== dialect) : [...prev, dialect]
    );
  };

  const loadUploads = useCallback(async () => {
    if (!isCloudMode) return;
    setLoadingHistory(true);
    try {
      const list = await cloudApi.listVoiceUploads();
      setUploads(list);
      const urls = await signR2Keys(list.map((u) => u.r2_key));
      setSignedUrls(urls);
    } catch (err) {
      onNotify({
        tone: 'error',
        title: 'Failed to load uploads',
        detail: err instanceof Error ? err.message : 'Unknown error',
      });
    } finally {
      setLoadingHistory(false);
    }
  }, [onNotify]);

  useEffect(() => {
    void loadUploads();
  }, [loadUploads]);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      if (timerRef.current) window.clearInterval(timerRef.current);
    };
  }, [previewUrl]);

  const attachAudioFile = (file: File, knownDuration?: number) => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    const nextUrl = URL.createObjectURL(file);
    setSelectedFile(file);
    setPreviewUrl(nextUrl);

    if (typeof knownDuration === 'number' && Number.isFinite(knownDuration)) {
      setDurationSec(Number(knownDuration.toFixed(2)));
    } else {
      const audio = new Audio(nextUrl);
      audio.addEventListener('loadedmetadata', () => {
        if (Number.isFinite(audio.duration)) {
          setDurationSec(Number(audio.duration.toFixed(2)));
        }
      });
    }
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    attachAudioFile(file);
  };

  const startRecording = async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      onNotify({
        tone: 'error',
        title: 'Microphone unavailable',
        detail: 'Your browser does not support in-browser recording. Please upload an audio file instead.',
      });
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm')
        ? 'audio/webm'
        : '';

      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      chunksRef.current = [];
      const startedAt = Date.now();

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };

      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        if (timerRef.current) {
          window.clearInterval(timerRef.current);
          timerRef.current = null;
        }
        const elapsed = (Date.now() - startedAt) / 1000;
        const blob = new Blob(chunksRef.current, { type: mimeType || 'audio/webm' });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const slugTag = (selectedDialects[0] || country)
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '_')
          .slice(0, 28);
        const file = new File([blob], `voice_${slugTag}_${stamp}.webm`, {
          type: blob.type || 'audio/webm',
        });
        attachAudioFile(file, elapsed);
        setIsRecording(false);
      };

      mediaRecorderRef.current = recorder;
      recorder.start(250);
      setRecordSeconds(0);
      setIsRecording(true);
      timerRef.current = window.setInterval(() => {
        setRecordSeconds((s) => s + 1);
      }, 1000);
    } catch (err) {
      onNotify({
        tone: 'error',
        title: 'Microphone permission denied',
        detail: err instanceof Error ? err.message : 'Allow mic access in your browser settings.',
      });
    }
  };

  const stopRecording = () => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
  };

  const clearSelection = () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setSelectedFile(null);
    setPreviewUrl(null);
    setDurationSec(null);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedFile) {
      onNotify({ tone: 'warning', title: 'No audio selected', detail: 'Record or choose an audio file first.' });
      return;
    }

    const resolvedCountry = country === 'Other' ? customCountry.trim() : country;
    if (!resolvedCountry) {
      onNotify({ tone: 'warning', title: 'Region required', detail: 'Please specify your country or region.' });
      return;
    }

    const extraDialects = otherDialect
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const resolvedDialects =
      country === 'Other'
        ? extraDialects
        : [...selectedDialects.filter((d) => d !== 'Other'), ...(hasOtherDialect ? extraDialects : [])];

    if (resolvedDialects.length === 0) {
      onNotify({
        tone: 'warning',
        title: 'Dialect required',
        detail: 'Select at least one dialect or language spoken in this clip.',
      });
      return;
    }

    if (!consentGranted) {
      onNotify({
        tone: 'warning',
        title: 'Consent required',
        detail: 'Please confirm the recording consent checkbox before submitting.',
      });
      return;
    }
    if (!isCloudMode) {
      onNotify({
        tone: 'info',
        title: 'Cloud mode not active',
        detail: 'Configure VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY to upload voice clips to Supabase Storage.',
      });
      return;
    }

    setUploading(true);
    try {
      const primaryDialect = resolvedDialects[0];
      const created = await cloudApi.uploadVoiceClip(profile, selectedFile, {
        duration_s: durationSec,
        country: resolvedCountry,
        dialects: resolvedDialects,
        language: resolvedDialects.join(', '),
        accent: primaryDialect,
        gender,
        age_group: ageGroup,
        domain,
        consent_granted: consentGranted,
        notes: notes.trim(),
      });
      onNotify({
        tone: 'success',
        title: 'Audio clip uploaded',
        detail: `Saved ${created.original_filename} (${resolvedCountry} · ${primaryDialect}) to Supabase Storage.`,
      });
      clearSelection();
      setNotes('');
      await loadUploads();
    } catch (err) {
      onNotify({
        tone: 'error',
        title: 'Upload failed',
        detail: err instanceof Error ? err.message : 'Unknown error',
      });
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="max-w-5xl w-full mx-auto p-3 sm:p-5 space-y-5 overflow-y-auto">
      <div className="clay-card p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-display text-lg font-bold text-foreground">Voice Artist Studio</h2>
            <p className="text-xs text-muted-foreground mt-1">
              Record directly in a quiet room with a wired mic, or upload WAV/FLAC/MP3/M4A clips
              (max 50 MB). Select your region and all dialects spoken in the clip (multi-select
              supported for code-switching).
            </p>
          </div>
          <div className="flex items-center gap-2">
            {profile.country && (
              <span className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-primary/10 text-[11px] font-medium text-primary">
                <Globe className="w-3 h-3" />
                {profile.country}
              </span>
            )}
            <span className="px-3 py-1 rounded-full bg-muted text-[11px] font-mono text-muted-foreground">
              Artist: {profile.display_name}
            </span>
          </div>
        </div>

        {/* Capture Controls: Record OR Upload */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="rounded-2xl bg-muted/60 p-4 border border-border/60 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                <Mic className="w-4 h-4 text-primary" />
                Record in Browser
              </span>
              {isRecording && (
                <span className="inline-flex items-center gap-1.5 text-xs font-mono text-destructive font-semibold">
                  <span className="w-2 h-2 rounded-full bg-destructive animate-pulse" />
                  {formatDuration(recordSeconds)}
                </span>
              )}
            </div>
            <p className="text-[11px] text-muted-foreground">
              Aim for 10–30 second natural utterances. Echo cancellation is disabled automatically
              to preserve authentic acoustic quality.
            </p>
            <div className="flex items-center gap-2">
              {!isRecording ? (
                <button
                  type="button"
                  onClick={startRecording}
                  className="clay-btn-primary inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold cursor-pointer"
                >
                  <Mic className="w-3.5 h-3.5" />
                  Start Recording
                </button>
              ) : (
                <button
                  type="button"
                  onClick={stopRecording}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-destructive text-white text-xs font-semibold cursor-pointer"
                >
                  <Square className="w-3.5 h-3.5" />
                  Stop ({formatDuration(recordSeconds)})
                </button>
              )}
            </div>
          </div>

          <div className="rounded-2xl bg-muted/60 p-4 border border-border/60 space-y-3">
            <span className="text-xs font-semibold text-foreground flex items-center gap-1.5">
              <Upload className="w-4 h-4 text-primary" />
              Upload Pre-Recorded File
            </span>
            <p className="text-[11px] text-muted-foreground">
              16 kHz+ mono WAV or FLAC preferred; MP3, M4A, OGG, and WebM also accepted.
            </p>
            <label className="clay-btn-secondary inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold cursor-pointer">
              <FileAudio className="w-3.5 h-3.5 text-primary" />
              <span>Choose Audio File</span>
              <input
                type="file"
                accept="audio/*,.wav,.flac,.mp3,.m4a,.ogg,.webm"
                onChange={handleFileChange}
                className="hidden"
              />
            </label>
          </div>
        </div>

        {/* Active Audio Preview */}
        {selectedFile && previewUrl && (
          <div className="rounded-2xl bg-primary/5 border border-primary/25 p-4 flex flex-col sm:flex-row sm:items-center gap-3 justify-between">
            <div className="space-y-1 min-w-0 flex-1">
              <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                <FileAudio className="w-4 h-4 text-primary shrink-0" />
                <span className="truncate">{selectedFile.name}</span>
                <span className="text-[11px] font-mono text-muted-foreground shrink-0">
                  {formatBytes(selectedFile.size)}
                  {durationSec ? ` · ${durationSec}s` : ''}
                </span>
              </div>
              <audio controls src={previewUrl} className="w-full h-9" />
            </div>
            <button
              type="button"
              onClick={clearSelection}
              className="clay-btn-secondary p-2 text-destructive self-start sm:self-center cursor-pointer"
              title="Discard audio"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Region, Dialect & Speaker Metadata + Mandatory Consent Form */}
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            <label className="space-y-1 text-xs">
              <span className="font-medium text-foreground">Country / Region</span>
              <select
                value={country}
                onChange={(e) => handleCountryChange(e.target.value as CountryOption)}
                className="w-full px-3 py-2 rounded-xl bg-muted border border-border/70 text-foreground"
              >
                {COUNTRY_OPTIONS.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
            </label>

            {country === 'Other' && (
              <label className="space-y-1 text-xs">
                <span className="font-medium text-foreground">Specify Country / Region</span>
                <input
                  type="text"
                  required
                  value={customCountry}
                  onChange={(e) => setCustomCountry(e.target.value)}
                  placeholder="e.g. Senegal, Cameroon, Mauritius"
                  className="w-full px-3 py-2 rounded-xl bg-muted border border-border/70 text-foreground"
                />
              </label>
            )}

            <label className="space-y-1 text-xs">
              <span className="font-medium text-foreground">Speaking Style / Domain</span>
              <select
                value={domain}
                onChange={(e) => setDomain(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-muted border border-border/70 text-foreground"
              >
                {DOMAIN_OPTIONS.map((d) => (
                  <option key={d.value} value={d.value}>
                    {d.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1 text-xs">
              <span className="font-medium text-foreground">Speaker Gender (optional)</span>
              <select
                value={gender}
                onChange={(e) => setGender(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-muted border border-border/70 text-foreground"
              >
                <option value="">Prefer not to say</option>
                <option value="female">Female</option>
                <option value="male">Male</option>
                <option value="non-binary">Non-binary</option>
              </select>
            </label>

            <label className="space-y-1 text-xs">
              <span className="font-medium text-foreground">Age Group</span>
              <select
                value={ageGroup}
                onChange={(e) => setAgeGroup(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-muted border border-border/70 text-foreground"
              >
                <option value="18-29">18–29</option>
                <option value="30-44">30–44</option>
                <option value="45-59">45–59</option>
                <option value="60+">60+</option>
              </select>
            </label>

            <label className="space-y-1 text-xs sm:col-span-2 lg:col-span-1">
              <span className="font-medium text-foreground">Notes / City / Mic (optional)</span>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="e.g. Johannesburg, Antananarivo, lapel mic"
                className="w-full px-3 py-2 rounded-xl bg-muted border border-border/70 text-foreground"
              />
            </label>
          </div>

          {/* Country-Specific Multi-Select Dialects (supports code-switching) */}
          <div className="space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-medium text-foreground">
                Dialects &amp; Languages Spoken in Clip{' '}
                <span className="text-muted-foreground font-normal">
                  (select all if code-switching)
                </span>
              </span>
              {selectedDialects.length > 0 && country !== 'Other' && (
                <span className="text-[11px] font-mono text-primary">
                  {selectedDialects.length} selected
                </span>
              )}
            </div>

            {country === 'Other' ? (
              <input
                type="text"
                required
                value={otherDialect}
                onChange={(e) => setOtherDialect(e.target.value)}
                placeholder="Enter dialects / languages spoken (comma-separated)"
                className="w-full px-3 py-2 rounded-xl bg-muted border border-border/70 text-foreground"
              />
            ) : (
              <>
                <div className="flex flex-wrap gap-2">
                  {availableDialects.map((dialect) => {
                    const active = selectedDialects.includes(dialect);
                    return (
                      <button
                        key={dialect}
                        type="button"
                        onClick={() => toggleDialect(dialect)}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium transition-all cursor-pointer border ${
                          active
                            ? 'bg-primary text-primary-foreground border-primary shadow-sm'
                            : 'bg-muted/70 text-foreground border-border/70 hover:border-primary/50'
                        }`}
                      >
                        {active && <Check className="w-3 h-3" />}
                        <span>{dialect}</span>
                      </button>
                    );
                  })}
                </div>

                {hasOtherDialect && (
                  <input
                    type="text"
                    required
                    value={otherDialect}
                    onChange={(e) => setOtherDialect(e.target.value)}
                    placeholder="Specify other dialect or regional variety (comma-separated)"
                    className="mt-2 w-full px-3 py-2 rounded-xl bg-muted border border-border/70 text-foreground"
                  />
                )}
              </>
            )}
          </div>

          <label className="flex items-start gap-2.5 p-3.5 rounded-xl bg-muted/70 border border-border/70 cursor-pointer text-xs">
            <input
              type="checkbox"
              checked={consentGranted}
              onChange={(e) => setConsentGranted(e.target.checked)}
              className="mt-0.5 accent-primary"
              required
            />
            <span className="text-muted-foreground leading-relaxed">
              <strong className="text-foreground inline-flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5 text-primary" /> Recording Consent (v1-2026):
              </strong>{' '}
              I confirm this recording is my own voice (or recorded with documented speaker
              permission) and I grant permission for it to be cleaned, transcribed, and used for
              speech recognition research &amp; model training.
            </span>
          </label>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={uploading || !selectedFile || !consentGranted}
              className="clay-btn-primary inline-flex items-center gap-2 px-5 py-2.5 text-xs font-semibold cursor-pointer disabled:opacity-45"
            >
              <Upload className="w-4 h-4" />
              {uploading ? 'Uploading...' : 'Submit Recording'}
            </button>
          </div>
        </form>
      </div>

      {/* Submission History */}
      <div className="clay-card p-6 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="font-display text-sm font-bold text-foreground">
              Recent Voice Submissions ({uploads.length})
            </h3>
            <p className="text-[11px] text-muted-foreground">
              Track clips from upload through offline cleaning into the labeling queue.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadUploads()}
            disabled={loadingHistory}
            className="clay-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingHistory ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>

        {uploads.length === 0 ? (
          <p className="text-xs text-muted-foreground py-6 text-center">
            {isCloudMode
              ? 'No voice uploads yet. Record or upload your first clip above.'
              : 'Connect Supabase env vars to enable cloud voice uploads.'}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left border-collapse">
              <thead>
                <tr className="border-b border-border text-muted-foreground">
                  <th className="py-2 pr-3">File</th>
                  <th className="py-2 pr-3">Region / Dialects</th>
                  <th className="py-2 pr-3">Duration</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2">Preview</th>
                </tr>
              </thead>
              <tbody>
                {uploads.map((u) => (
                  <tr key={u.id} className="border-b border-border/50">
                    <td className="py-2.5 pr-3 font-mono text-[11px] text-foreground">
                      {u.original_filename}
                      <div className="text-[10px] text-muted-foreground">
                        {formatBytes(u.file_size_bytes)}
                      </div>
                    </td>
                    <td className="py-2.5 pr-3">
                      <div className="font-medium text-foreground">
                        {u.country || '—'}
                      </div>
                      <div className="text-[11px] text-muted-foreground">
                        {u.dialects && u.dialects.length > 0
                          ? u.dialects.join(', ')
                          : `${u.language} / ${u.accent}`}
                      </div>
                    </td>
                    <td className="py-2.5 pr-3 font-mono">
                      {u.duration_s ? `${u.duration_s}s` : '—'}
                    </td>
                    <td className="py-2.5 pr-3">
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium ${
                          u.status === 'queued'
                            ? 'bg-primary/15 text-primary'
                            : u.status === 'rejected'
                            ? 'bg-destructive/15 text-destructive'
                            : 'bg-muted text-muted-foreground'
                        }`}
                      >
                        {u.status === 'queued' ? (
                          <CheckCircle2 className="w-3 h-3" />
                        ) : (
                          <Clock className="w-3 h-3" />
                        )}
                        {u.status}
                      </span>
                    </td>
                    <td className="py-2.5">
                      {signedUrls[u.r2_key] ? (
                        <audio controls src={signedUrls[u.r2_key]} className="h-8 max-w-[200px]" />
                      ) : (
                        <span className="text-[11px] text-muted-foreground">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
