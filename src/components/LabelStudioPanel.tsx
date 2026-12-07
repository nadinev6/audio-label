import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Cpu, RefreshCw, SkipForward, Sparkles, Wand2 } from 'lucide-react';
import LabelStudioPkg from '@heartexlabs/label-studio/build/static/js/main.js';
import { formatMmSs } from '../lib/waveform';
import type { AudioTask, LabelStudioResultItem, LabelStudioTask } from '../types';
import { validateSegment, type SegmentFlags, type ValidationResult } from '../lib/transcriptValidator';

interface LabelStudioPanelProps {
  task: AudioTask;
  isSubmitting: boolean;
  isRerunningAsr: boolean;
  onSubmitAnnotation: (
    task: AudioTask,
    annotationPayload: Record<string, unknown>,
    meta: { is_update: boolean; time_spent_ms: number }
  ) => Promise<void>;
  onSkipTask: (task: AudioTask) => Promise<void>;
  onRerunAsr: (taskId: string) => Promise<void>;
}

const STANDARD_AUDIO_LABELS: { value: string; background: string }[] = [
  { value: 'Clean Speech', background: '#6468f0' },
  { value: 'Background Noise', background: '#d97706' },
  { value: 'Overlapping Speech', background: '#ab66f0' },
  { value: 'Code-Switching', background: '#2563eb' },
  { value: 'Speaker Change', background: '#059669' },
  { value: 'Unclear / Inaudible', background: '#f14444' },
];

const TAG_PALETTE = ['#6468f0', '#ab66f0', '#4f46e5', '#0d9488', '#7c3aed', '#2563eb'];

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function buildLabelConfig(metadataTags: string[]): string {
  const seen = new Set(STANDARD_AUDIO_LABELS.map((l) => l.value));
  const dynamicLabels = metadataTags
    .filter((tag) => tag && !seen.has(tag))
    .map((tag, idx) => ({
      value: tag,
      background: TAG_PALETTE[idx % TAG_PALETTE.length],
    }));

  const allLabels = [...STANDARD_AUDIO_LABELS, ...dynamicLabels];
  const labelXml = allLabels
    .map(
      (item) =>
        `    <Label value="${escapeXmlAttr(item.value)}" background="${escapeXmlAttr(item.background)}"/>`
    )
    .join('\n');

  return `<View style="padding: 8px 4px;">
  <Header value="Audio Segment Playback &amp; Regions"/>
  <AudioPlus name="audio" value="$audio"/>
  <Header value="Metadata, Dialect &amp; Quality Tags"/>
  <Labels name="tags" toName="audio" choice="multiple">
${labelXml}
  </Labels>
  <Header value="ASR Hypothesis &amp; Verified Transcription"/>
  <TextArea name="transcription" toName="audio" editable="true" perRegion="false" required="true" rows="4" placeholder="Edit or verify the ASR transcription..."/>
</View>`;
}

function deriveSegmentFlags(task: AudioTask): SegmentFlags {
  const tags = task.metadata_tags || [];
  return {
    backgroundNoise: tags.includes('Background Noise'),
    otherPerson: false,
    sideSpeech: tags.includes('Overlapping Speech'),
    cutOff: false,
  };
}

export function buildLabelStudioTask(task: AudioTask): LabelStudioTask {
  const initialText = task.verified_transcription || task.raw_asr_text || '';
  const result: LabelStudioResultItem[] = [];

  if (initialText) {
    result.push({
      id: `asr-text-${task.id}`,
      from_name: 'transcription',
      to_name: 'audio',
      type: 'textarea',
      value: {
        text: [initialText],
      },
    });
  }

  if (task.metadata_tags && task.metadata_tags.length > 0) {
    result.push({
      id: `asr-tags-${task.id}`,
      from_name: 'tags',
      to_name: 'audio',
      type: 'labels',
      value: {
        start: 0,
        end: task.duration || 30,
        labels: task.metadata_tags,
      },
    });
  }

  return {
    id: task.task_number,
    data: {
      audio: task.audio_path,
      task_id: task.id,
      filename: task.filename,
      start_time: task.start_time,
      end_time: task.end_time,
      cleaner_method: task.cleaner_method,
    },
    predictions: [
      {
        id: `pred-${task.id}`,
        model_version: task.asr_source || 'huggingface-asr',
        score: task.asr_confidence ?? 0.9,
        result,
      },
    ],
  };
}

export function LabelStudioPanel({
  task,
  isSubmitting,
  isRerunningAsr,
  onSubmitAnnotation,
  onSkipTask,
  onRerunAsr,
}: LabelStudioPanelProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const lsInstanceRef = useRef<any>(null);
  const taskStartedAtRef = useRef<number>(Date.now());
  const latestTaskRef = useRef<AudioTask>(task);
  const latestSubmitRef = useRef(onSubmitAnnotation);
  const latestSkipRef = useRef(onSkipTask);

  const [draftTranscript, setDraftTranscript] = useState<string>(
    task.verified_transcription || task.raw_asr_text || ''
  );

  const [validationResult, setValidationResult] = useState<ValidationResult | null>(null);

  const runTranscriptValidation = (text: string): ValidationResult => {
    const taskResult = validateSegment({
      text,
      rawAsrDraft: task.raw_asr_text,
      languageCodes: ['en-US'],
      flags: deriveSegmentFlags(task),
    });
    setValidationResult(taskResult);
    return taskResult;
  };

  const handleApplyAutoFix = () => {
    if (!validationResult?.autoFixedText) return;
    const textarea = containerRef.current?.querySelector('textarea') as HTMLTextAreaElement | null;
    if (textarea) {
      const valueSetter = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        'value',
      )?.set;
      valueSetter?.call(textarea, validationResult.autoFixedText);
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    }
    setDraftTranscript(validationResult.autoFixedText);
    setValidationResult(null);
  };

  useEffect(() => {
    latestTaskRef.current = task;
    latestSubmitRef.current = onSubmitAnnotation;
    latestSkipRef.current = onSkipTask;
  }, [task, onSubmitAnnotation, onSkipTask]);

  useEffect(() => {
    setDraftTranscript(task.verified_transcription || task.raw_asr_text || '');
  }, [task.id, task.verified_transcription, task.raw_asr_text]);

  const labelConfig = useMemo(
    () => buildLabelConfig(task.metadata_tags || []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [task.id, (task.metadata_tags || []).join('|')]
  );

  // Read live textarea value directly from the embedded Label Studio DOM
  const readCurrentTranscript = (): string => {
    const textarea = containerRef.current?.querySelector('textarea') as HTMLTextAreaElement | null;
    if (textarea && typeof textarea.value === 'string') {
      return textarea.value;
    }
    return draftTranscript;
  };

  useEffect(() => {
    const host = containerRef.current;
    if (!host) return;

    taskStartedAtRef.current = Date.now();
    host.innerHTML = '';

    const mountEl = document.createElement('div');
    mountEl.className = 'ls-embed-root';
    host.appendChild(mountEl);

    const lsTask = buildLabelStudioTask(task);
    const LabelStudioCtor = (LabelStudioPkg as any)?.default || LabelStudioPkg;

    const ls = new LabelStudioCtor(mountEl, {
      config: labelConfig,
      interfaces: [
        'panel',
        'update',
        'submit',
        'skip',
        'controls',
        'infopanel',
        'topbar',
        'instruction',
        'side-column',
        'annotations:tabs',
        'annotations:menu',
        'predictions:menu',
      ],
      user: {
        pk: 1,
        firstName: 'Audio',
        lastName: 'Reviewer',
      },
      task: lsTask,
      onLabelStudioLoad: (instance: any) => {
        try {
          const store = instance?.annotationStore;
          if (store && (!store.annotations || store.annotations.length === 0)) {
            const c = store.addAnnotation({ userGenerate: true });
            store.selectAnnotation(c.id);
          }
        } catch {
          // Safe fallback if Label Studio auto-initializes annotation
        }
      },
      onSubmitAnnotation: async (_ls: any, annotation: any) => {
        const serialized =
          typeof annotation?.serializeAnnotation === 'function'
            ? annotation.serializeAnnotation()
            : [];
        const liveText = readCurrentTranscript();
        const result = runTranscriptValidation(liveText);
        if (!result.isValid) {
          return;
        }
        await latestSubmitRef.current(
          latestTaskRef.current,
          {
            id: annotation?.id,
            result: serialized,
            verified_transcription: liveText,
          },
          {
            is_update: false,
            time_spent_ms: Date.now() - taskStartedAtRef.current,
          }
        );
      },
      onUpdateAnnotation: async (_ls: any, annotation: any) => {
        const serialized =
          typeof annotation?.serializeAnnotation === 'function'
            ? annotation.serializeAnnotation()
            : [];
        const liveText = readCurrentTranscript();
        await latestSubmitRef.current(
          latestTaskRef.current,
          {
            id: annotation?.id,
            result: serialized,
            verified_transcription: liveText,
          },
          {
            is_update: true,
            time_spent_ms: Date.now() - taskStartedAtRef.current,
          }
        );
      },
      onSkipTask: async () => {
        await latestSkipRef.current(latestTaskRef.current);
      },
    });

    lsInstanceRef.current = ls;

    const handleInput = (e: Event) => {
      const target = e.target as HTMLElement | null;
      if (target && target.tagName === 'TEXTAREA') {
        setDraftTranscript((target as HTMLTextAreaElement).value);
      }
    };
    host.addEventListener('input', handleInput);

    return () => {
      host.removeEventListener('input', handleInput);
      try {
        if (typeof ls?.destroy === 'function') {
          ls.destroy();
        }
      } catch {
        // Ignore cleanup errors on unmount
      }
      lsInstanceRef.current = null;
      host.innerHTML = '';
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task.id, task.raw_asr_text, task.cleaner_method, labelConfig]);

  const handleHeaderApprove = async () => {
    const liveText = readCurrentTranscript().trim() || task.raw_asr_text;
    const result = runTranscriptValidation(liveText);
    if (!result.isValid) {
      return;
    }
    await onSubmitAnnotation(
      task,
      {
        verified_transcription: liveText,
        result: [
          {
            from_name: 'transcription',
            to_name: 'audio',
            type: 'textarea',
            value: { text: [liveText] },
          },
          ...(task.metadata_tags?.length
            ? [
                {
                  from_name: 'tags',
                  to_name: 'audio',
                  type: 'labels',
                  value: {
                    start: 0,
                    end: task.duration || 30,
                    labels: task.metadata_tags,
                  },
                },
              ]
            : []),
        ],
      },
      {
        is_update: task.status === 'completed',
        time_spent_ms: Date.now() - taskStartedAtRef.current,
      }
    );
  };

  return (
    <section className="clay-card flex flex-col gap-4 p-4 sm:p-5">
      {/* Task Metadata & Queue Action Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 pb-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center rounded-full bg-primary px-3 py-1 font-mono text-xs font-semibold text-primary-foreground shadow-sm">
            Task #{task.task_number}
          </span>
          <span className="font-mono text-sm font-medium text-foreground">
            {task.filename}
          </span>
          <span className="rounded-full bg-muted px-2.5 py-1 font-mono text-xs text-muted-foreground">
            {formatMmSs(task.start_time)} – {formatMmSs(task.end_time)} ({task.duration.toFixed(1)}s)
          </span>
          <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary">
            <Cpu className="h-3.5 w-3.5" />
            {task.cleaner_method === 'mcp' ? 'MCP Cleaner' : 'Default 16kHz Cleaner'}
          </span>
          <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2.5 py-1 text-xs font-medium text-muted-foreground">
            <Sparkles className="h-3.5 w-3.5 text-accent" />
            {task.asr_source === 'huggingface' ? 'HF ASR' : 'Demo ASR'} ·{' '}
            {Math.round((task.asr_confidence ?? 0.9) * 100)}%
          </span>
        </div>

        {/* Queue Progression Controls */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onRerunAsr(task.id)}
            disabled={isRerunningAsr || isSubmitting}
            className="inline-flex items-center gap-1.5 rounded-2xl border border-border bg-card px-3 py-2 text-xs font-medium text-foreground shadow-sm transition hover:bg-muted disabled:opacity-50"
            title="Re-run Hugging Face ASR on this 30s segment"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isRerunningAsr ? 'animate-spin' : ''}`} />
            {isRerunningAsr ? 'Running ASR...' : 'Re-run ASR'}
          </button>

          <button
            type="button"
            onClick={() => onSkipTask(task)}
            disabled={isSubmitting}
            className="inline-flex items-center gap-1.5 rounded-2xl bg-secondary px-3.5 py-2 text-xs font-semibold text-secondary-foreground shadow-sm transition hover:opacity-90 disabled:opacity-50"
            title="Skip this clip and advance to next task"
          >
            <SkipForward className="h-3.5 w-3.5" />
            Skip Task
          </button>

          <button
            type="button"
            onClick={handleHeaderApprove}
            disabled={isSubmitting}
            className="inline-flex items-center gap-1.5 rounded-2xl bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground shadow-md transition hover:opacity-95 disabled:opacity-50"
            title="Save verified transcript to dataset and advance to next clip"
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            {isSubmitting ? 'Saving...' : 'Approve & Next'}
          </button>
        </div>
      </div>

      {/* Validation Results */}
      {validationResult && (
        <div className="rounded-2xl border border-border bg-card p-3 text-xs gap-2">
          {validationResult.errors.length > 0 && (
            <div className="flex flex-wrap items-start gap-2 text-destructive">
              <AlertTriangle className="h-4 w-4 flex-shrink-0 mt-0.5" />
              <div className="flex-1 min-w-[200px]">
                <div className="font-medium mb-1">Validation errors (fix to submit):</div>
                <ul className="list-disc list-inside space-y-0.5">
                  {validationResult.errors.map((e, i) => (
                    <li key={i}>{e.message}</li>
                  ))}
                </ul>
              </div>
              {validationResult.autoFixedText && (
                <button
                  type="button"
                  onClick={handleApplyAutoFix}
                  className="inline-flex items-center gap-1 rounded-lg bg-primary/10 px-2 py-1 text-xs font-medium text-primary hover:bg-primary/20 transition"
                  title="Apply deterministic fixes (spacing, spellings)"
                >
                  <Wand2 className="h-3 w-3" />
                  Auto-fix
                </button>
              )}
            </div>
          )}
          {validationResult.warnings.length > 0 && (
            <div className="flex flex-wrap items-start gap-2 text-amber-600">
              <AlertTriangle className="h-4 w-4 flex-shrink-0 mt-0.5" />
              <div>
                <div className="font-medium mb-1">Warnings:</div>
                <ul className="list-disc list-inside space-y-0.5">
                  {validationResult.warnings.map((e, i) => (
                    <li key={i}>{e.message}</li>
                  ))}
                </ul>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Embedded @heartexlabs/label-studio@1.4.0 Mount Container */}
      <div
        ref={containerRef}
        className="min-h-[460px] w-full overflow-x-auto rounded-2xl bg-background/40 p-1"
      />
    </section>
  );
}

export default LabelStudioPanel;