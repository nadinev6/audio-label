import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Filter,
  GitCompare,
  RefreshCw,
  Search,
  Sparkles,
  XCircle,
} from 'lucide-react';
import { cloudApi, computeWordAgreementPct } from '../lib/cloudApi';
import {
  ALGOLIA_APP_ID,
  ALGOLIA_INDEX_NAME,
  ALGOLIA_SEARCH_KEY,
  isAlgoliaConfigured,
  isCloudMode,
} from '../lib/supabase';
import type { IaaAnnotationPair } from '../types';

export interface AlgoliaHit {
  objectID: string;
  title?: string;
  transcript?: string;
  verified_transcription?: string;
  status?: string;
  qa_status?: string;
  reviewer?: string;
  edit_distance?: number;
  time_spent_ms?: number;
  _tags?: string[];
  metadata?: {
    speaker_id?: string;
    gender?: string;
    age_group?: string;
    duration?: number;
    language?: string;
    accent?: string;
    domain?: string;
    snr?: number;
    audio_path?: string;
  };
}

interface AlgoliaSearchResponse {
  hits: AlgoliaHit[];
  nbHits: number;
  facets?: Record<string, Record<string, number>>;
}

async function queryAlgolia(params: {
  query: string;
  filters?: string;
  hitsPerPage?: number;
}): Promise<AlgoliaSearchResponse> {
  const endpoint = `https://${ALGOLIA_APP_ID}-dsn.algolia.net/1/indexes/${encodeURIComponent(
    ALGOLIA_INDEX_NAME
  )}/query`;

  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Algolia-API-Key': ALGOLIA_SEARCH_KEY,
      'X-Algolia-Application-Id': ALGOLIA_APP_ID,
    },
    body: JSON.stringify({
      query: params.query,
      filters: params.filters || '',
      hitsPerPage: params.hitsPerPage ?? 25,
      facets: ['metadata.language', 'metadata.domain', 'status', 'qa_status'],
    }),
  });

  if (!resp.ok) {
    throw new Error(`Algolia search failed (HTTP ${resp.status})`);
  }
  return (await resp.json()) as AlgoliaSearchResponse;
}

const QA_PRESETS: { label: string; query: string; filters: string; hint: string }[] = [
  {
    label: 'Contains <inaudible>',
    query: '<inaudible>',
    filters: '',
    hint: 'Spot-check whether slow-speed listening could recover speech',
  },
  {
    label: 'Possible Rubber-Stamp',
    query: '',
    filters: 'edit_distance = 0 AND time_spent_ms < 5000',
    hint: 'Submitted in <5s with zero edits to draft ASR',
  },
  {
    label: 'Low SNR (<20 dB)',
    query: '',
    filters: 'metadata.snr < 20',
    hint: 'Hard acoustic samples for senior QA review',
  },
  {
    label: 'Forbidden Spellings',
    query: 'okay alright woah',
    filters: '',
    hint: 'Checks guidelines.md mandatory spelling regressions',
  },
];

interface AlgoliaQaInspectorProps {
  projectId?: string;
  onInspectTaskByObjectId: (objectId: string) => Promise<void>;
  onNotify: (toast: {
    tone: 'info' | 'success' | 'warning' | 'error';
    title: string;
    detail?: string;
  }) => void;
}

export function AlgoliaQaInspector({
  projectId,
  onInspectTaskByObjectId,
  onNotify,
}: AlgoliaQaInspectorProps) {
  const [subTab, setSubTab] = useState<'algolia' | 'iaa'>('algolia');

  // Algolia search state (debounced to conserve Free tier 10k searches/mo)
  const [query, setQuery] = useState('');
  const [filterExpr, setFilterExpr] = useState('');
  const [hits, setHits] = useState<AlgoliaHit[]>([]);
  const [totalHits, setTotalHits] = useState<number>(0);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const debounceRef = useRef<number | null>(null);

  // IAA overlap pairs state
  const [iaaPairs, setIaaPairs] = useState<IaaAnnotationPair[]>([]);
  const [loadingIaa, setLoadingIaa] = useState(false);

  const runSearch = useCallback(async (q: string, f: string) => {
    if (!isAlgoliaConfigured) return;
    setSearching(true);
    setSearchError(null);
    try {
      const res = await queryAlgolia({ query: q, filters: f, hitsPerPage: 25 });
      setHits(res.hits || []);
      setTotalHits(res.nbHits || 0);
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : 'Algolia query failed');
    } finally {
      setSearching(false);
    }
  }, []);

  useEffect(() => {
    if (!isAlgoliaConfigured || subTab !== 'algolia') return;
    if (debounceRef.current) window.clearTimeout(debounceRef.current);
    debounceRef.current = window.setTimeout(() => {
      void runSearch(query, filterExpr);
    }, 450);
    return () => {
      if (debounceRef.current) window.clearTimeout(debounceRef.current);
    };
  }, [query, filterExpr, subTab, runSearch]);

  const loadIaaPairs = useCallback(async () => {
    if (!isCloudMode) return;
    setLoadingIaa(true);
    try {
      const data = await cloudApi.getIaaPairs(projectId);
      setIaaPairs(data);
    } catch (err) {
      onNotify({
        tone: 'error',
        title: 'Failed to load IAA overlap pairs',
        detail: err instanceof Error ? err.message : 'Unknown error',
      });
    } finally {
      setLoadingIaa(false);
    }
  }, [projectId, onNotify]);

  useEffect(() => {
    if (subTab === 'iaa') {
      void loadIaaPairs();
    }
  }, [subTab, loadIaaPairs]);

  const handleQaDecision = async (
    annotationId: string,
    decision: 'approved' | 'rejected'
  ) => {
    try {
      await cloudApi.setAnnotationQaStatus(annotationId, decision);
      onNotify({
        tone: decision === 'approved' ? 'success' : 'warning',
        title: decision === 'approved' ? 'Annotation approved' : 'Annotation rejected & slot reopened',
      });
      await loadIaaPairs();
    } catch (err) {
      onNotify({
        tone: 'error',
        title: 'QA update failed',
        detail: err instanceof Error ? err.message : 'Unknown error',
      });
    }
  };

  return (
    <div className="max-w-6xl w-full mx-auto p-3 sm:p-5 space-y-4 overflow-y-auto">
      {/* Sub-tabs: Algolia Metabase vs IAA 10% Overlap */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex gap-1.5 p-1 rounded-2xl bg-muted shadow-[var(--clay-shadow-inset)]">
          <button
            type="button"
            onClick={() => setSubTab('algolia')}
            className={`px-4 py-2 rounded-xl text-xs font-semibold transition-all cursor-pointer inline-flex items-center gap-1.5 ${
              subTab === 'algolia'
                ? 'bg-card text-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <Search className="w-3.5 h-3.5 text-primary" />
            Algolia QA Metabase
          </button>
          <button
            type="button"
            onClick={() => setSubTab('iaa')}
            className={`px-4 py-2 rounded-xl text-xs font-semibold transition-all cursor-pointer inline-flex items-center gap-1.5 ${
              subTab === 'iaa'
                ? 'bg-card text-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <GitCompare className="w-3.5 h-3.5 text-accent" />
            IAA 10% Overlap Adjudication
          </button>
        </div>

        <span className="text-[11px] text-muted-foreground">
          Algolia stays read-only (debounced 450ms) · Supabase Postgres is source of truth
        </span>
      </div>

      {subTab === 'algolia' ? (
        <div className="clay-card p-6 space-y-5">
          {!isAlgoliaConfigured ? (
            <div className="rounded-2xl bg-muted/60 p-6 text-center space-y-2">
              <Sparkles className="w-6 h-6 text-primary mx-auto" />
              <h3 className="font-display text-sm font-bold text-foreground">
                Connect Your Algolia Build (Free) App
              </h3>
              <p className="text-xs text-muted-foreground max-w-lg mx-auto">
                Add <code className="font-mono">VITE_ALGOLIA_APP_ID</code>,{' '}
                <code className="font-mono">VITE_ALGOLIA_SEARCH_KEY</code> (search-only key), and{' '}
                <code className="font-mono">VITE_ALGOLIA_INDEX_NAME</code> to your environment, then
                run <code className="font-mono">scripts/sync_supabase_to_algolia.py</code> to index
                your 8,207+ segments for instant QA inspection.
              </p>
            </div>
          ) : (
            <>
              {/* Search + Filter bar */}
              <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
                <div className="md:col-span-6 relative">
                  <Search className="w-4 h-4 text-muted-foreground absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Search transcripts, objectID, speaker_id, tags..."
                    className="w-full pl-10 pr-3.5 py-2.5 rounded-xl bg-muted text-xs text-foreground border border-border/70 focus:outline-none focus:ring-2 focus:ring-primary/40"
                  />
                </div>
                <div className="md:col-span-5 relative">
                  <Filter className="w-4 h-4 text-muted-foreground absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={filterExpr}
                    onChange={(e) => setFilterExpr(e.target.value)}
                    placeholder="Algolia filter, e.g. metadata.snr < 20 AND status:completed"
                    className="w-full pl-10 pr-3.5 py-2.5 rounded-xl bg-muted text-xs font-mono text-foreground border border-border/70 focus:outline-none focus:ring-2 focus:ring-primary/40"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => void runSearch(query, filterExpr)}
                  disabled={searching}
                  className="md:col-span-1 clay-btn-primary px-3 py-2.5 text-xs font-semibold cursor-pointer flex items-center justify-center"
                >
                  <RefreshCw className={`w-4 h-4 ${searching ? 'animate-spin' : ''}`} />
                </button>
              </div>

              {/* One-click QA Audit Presets */}
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11px] font-semibold text-muted-foreground">QA Presets:</span>
                {QA_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    title={preset.hint}
                    onClick={() => {
                      setQuery(preset.query);
                      setFilterExpr(preset.filters);
                    }}
                    className="clay-btn-secondary px-3 py-1.5 text-[11px] font-medium cursor-pointer"
                  >
                    {preset.label}
                  </button>
                ))}
                {(query || filterExpr) && (
                  <button
                    type="button"
                    onClick={() => {
                      setQuery('');
                      setFilterExpr('');
                    }}
                    className="text-[11px] text-primary hover:underline cursor-pointer ml-1"
                  >
                    Clear
                  </button>
                )}
              </div>

              {searchError && (
                <div className="rounded-xl bg-destructive/10 border border-destructive/30 px-3.5 py-2.5 text-xs text-destructive">
                  {searchError}
                </div>
              )}

              <div className="text-xs text-muted-foreground flex items-center justify-between">
                <span>
                  Showing <strong className="text-foreground">{hits.length}</strong> of{' '}
                  <strong className="text-foreground">{totalHits.toLocaleString()}</strong> matching
                  records in <code className="font-mono">{ALGOLIA_INDEX_NAME}</code>
                </span>
              </div>

              {/* Hits list */}
              <div className="space-y-2.5">
                {hits.map((hit) => (
                  <div
                    key={hit.objectID}
                    className="rounded-2xl bg-muted/50 border border-border/60 p-4 space-y-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-mono font-semibold text-foreground">
                          {hit.objectID}
                        </span>
                        {hit.metadata?.language && (
                          <span className="px-2 py-0.5 rounded-full bg-primary/15 text-primary text-[10px] font-semibold">
                            {hit.metadata.language}
                          </span>
                        )}
                        {hit.metadata?.domain && (
                          <span className="px-2 py-0.5 rounded-full bg-muted text-muted-foreground text-[10px]">
                            {hit.metadata.domain}
                          </span>
                        )}
                        {typeof hit.metadata?.snr === 'number' && (
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-mono ${
                              hit.metadata.snr < 20
                                ? 'bg-destructive/15 text-destructive'
                                : 'bg-muted text-muted-foreground'
                            }`}
                          >
                            SNR {hit.metadata.snr} dB
                          </span>
                        )}
                        {hit.status && (
                          <span className="px-2 py-0.5 rounded-full bg-accent/15 text-accent text-[10px] font-semibold">
                            {hit.status}
                          </span>
                        )}
                        {typeof hit.edit_distance === 'number' && (
                          <span className="text-[10px] font-mono text-muted-foreground">
                            edits: {hit.edit_distance}
                          </span>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => void onInspectTaskByObjectId(hit.objectID)}
                        className="clay-btn-secondary inline-flex items-center gap-1.5 px-3 py-1 text-[11px] font-medium cursor-pointer"
                      >
                        <ExternalLink className="w-3 h-3 text-primary" />
                        Open in Reviewer
                      </button>
                    </div>

                    <p className="text-xs text-foreground leading-relaxed">
                      {hit.verified_transcription || hit.transcript || hit.title || '—'}
                    </p>

                    {hit.verified_transcription &&
                      hit.transcript &&
                      hit.verified_transcription !== hit.transcript && (
                        <p className="text-[11px] text-muted-foreground">
                          <span className="font-semibold">Draft ASR:</span> {hit.transcript}
                        </p>
                      )}
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      ) : (
        <div className="clay-card p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-display text-sm font-bold text-foreground">
                Inter-Annotator Agreement (10% Overlap Queue)
              </h3>
              <p className="text-xs text-muted-foreground">
                Clips independently labeled by 2 reviewers. Approve the gold-standard transcript or
                reject an outlier to reopen the slot.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void loadIaaPairs()}
              disabled={loadingIaa}
              className="clay-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingIaa ? 'animate-spin' : ''}`} />
              Refresh IAA
            </button>
          </div>

          {!isCloudMode ? (
            <p className="text-xs text-muted-foreground py-8 text-center">
              IAA multi-reviewer adjudication activates in Cloud Serverless Mode (Supabase).
            </p>
          ) : iaaPairs.length === 0 ? (
            <p className="text-xs text-muted-foreground py-8 text-center">
              No completed 2-reviewer IAA pairs yet. Once two labelers annotate the same 10%
              overlap clip, it will appear here automatically.
            </p>
          ) : (
            <div className="space-y-4">
              {iaaPairs.map((pair) => {
                const a = pair.annotations[0];
                const b = pair.annotations[1];
                const agreement =
                  a && b
                    ? computeWordAgreementPct(a.verified_transcription, b.verified_transcription)
                    : 100;
                const needsAttention = agreement < 85;

                return (
                  <div
                    key={pair.task_id}
                    className="rounded-2xl bg-muted/50 border border-border/70 p-4 space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs">
                        <span className="font-mono font-bold text-primary">
                          Task #{pair.task_number}
                        </span>
                        <span className="font-mono text-muted-foreground">{pair.filename}</span>
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${
                            needsAttention
                              ? 'bg-destructive/15 text-destructive'
                              : 'bg-primary/15 text-primary'
                          }`}
                        >
                          {needsAttention && <AlertTriangle className="w-3 h-3" />}
                          {agreement}% Word Agreement
                        </span>
                      </div>
                      <audio controls src={pair.audio_path} className="h-8 max-w-[260px]" />
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {pair.annotations.map((ann) => (
                        <div
                          key={ann.id}
                          className="rounded-xl bg-card border border-border/60 p-3.5 space-y-2"
                        >
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="font-semibold text-foreground">
                              {ann.reviewer_name}
                            </span>
                            <span className="font-mono text-muted-foreground">
                              {(ann.time_spent_ms / 1000).toFixed(1)}s · {ann.qa_status}
                            </span>
                          </div>
                          <p className="text-xs text-foreground leading-relaxed bg-muted/40 rounded-lg p-2.5">
                            {ann.verified_transcription}
                          </p>
                          <div className="flex items-center justify-end gap-2 pt-1">
                            <button
                              type="button"
                              onClick={() => void handleQaDecision(ann.id, 'approved')}
                              className="clay-btn-primary inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold cursor-pointer"
                            >
                              <CheckCircle2 className="w-3 h-3" />
                              Approve
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleQaDecision(ann.id, 'rejected')}
                              className="clay-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-destructive cursor-pointer"
                            >
                              <XCircle className="w-3 h-3" />
                              Reject
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Compact read-only "Approved Precedents" lookup for labelers during review.
 * Helps maintain consistent Nigerian Pidgin / code-switching / proper noun spelling.
 */
export function AlgoliaPrecedentLookup() {
  const [term, setTerm] = useState('');
  const [results, setResults] = useState<AlgoliaHit[]>([]);
  const [loading, setLoading] = useState(false);

  if (!isAlgoliaConfigured) return null;

  const handleSearch = async () => {
    const cleaned = term.trim();
    if (!cleaned) return;
    setLoading(true);
    try {
      const res = await queryAlgolia({
        query: cleaned,
        filters: '',
        hitsPerPage: 5,
      });
      setResults(res.hits || []);
    } catch {
      setResults([]);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="p-3 border-t border-border/70 space-y-2">
      <div className="text-[11px] font-semibold text-foreground flex items-center gap-1.5">
        <Search className="w-3.5 h-3.5 text-primary" />
        Precedent Spelling Lookup
      </div>
      <div className="flex gap-1.5">
        <input
          type="text"
          value={term}
          onChange={(e) => setTerm(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void handleSearch();
          }}
          placeholder="Check Pidgin / loanword..."
          className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg bg-muted text-[11px] text-foreground border border-border/60"
        />
        <button
          type="button"
          onClick={() => void handleSearch()}
          disabled={loading}
          className="clay-btn-secondary px-2.5 py-1.5 text-[11px] font-medium cursor-pointer"
        >
          {loading ? '...' : 'Go'}
        </button>
      </div>
      {results.length > 0 && (
        <div className="space-y-1.5 max-h-36 overflow-y-auto">
          {results.map((r) => (
            <div
              key={r.objectID}
              className="rounded-lg bg-muted/60 p-2 text-[11px] text-foreground leading-snug"
            >
              {r.verified_transcription || r.transcript || r.title}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
