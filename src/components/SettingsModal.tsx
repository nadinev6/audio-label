import { useState } from 'react';
import { Check, Cpu, Eye, EyeOff, FolderOpen, PlugZap, Server, X } from 'lucide-react';
import { reviewApi } from '../lib/api';
import type { PipelineConfigState } from '../types';

interface SettingsModalProps {
  config: PipelineConfigState;
  onSave: (payload: {
    freshAudioDir: string;
    hfEndpointUrl: string;
    hfApiToken?: string;
    hfLanguage: string;
    hfPrompt: string;
    hfUseMockFallback: boolean;
    mcpUrl: string;
    mcpAuthToken?: string;
    mcpConnected: boolean;
  }) => Promise<void>;
  onClose: () => void;
}

export function SettingsModal({ config, onSave, onClose }: SettingsModalProps) {
  const [freshAudioDir, setFreshAudioDir] = useState(config.freshAudioDir);
  const [hfEndpointUrl, setHfEndpointUrl] = useState(config.hfEndpointUrl);
  const [hfApiToken, setHfApiToken] = useState(config.hfHasToken ? '••••••••' : '');
  const [hfLanguage, setHfLanguage] = useState(config.hfLanguage);
  const [hfPrompt, setHfPrompt] = useState(config.hfPrompt);
  const [hfUseMockFallback, setHfUseMockFallback] = useState(config.hfUseMockFallback);

  const [mcpUrl, setMcpUrl] = useState(config.mcpUrl);
  const [mcpAuthToken, setMcpAuthToken] = useState('');
  const [mcpConnected, setMcpConnected] = useState(config.mcpConnected);

  const [showToken, setShowToken] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testingMcp, setTestingMcp] = useState(false);
  const [mcpTestStatus, setMcpTestStatus] = useState<{ ok: boolean; detail: string } | null>(null);

  async function handleTestMcp() {
    setTestingMcp(true);
    setMcpTestStatus(null);
    try {
      const res = await reviewApi.testMcp(mcpUrl, mcpAuthToken);
      setMcpTestStatus(res);
    } catch (err) {
      setMcpTestStatus({ ok: false, detail: err instanceof Error ? err.message : 'Test failed' });
    } finally {
      setTestingMcp(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      await onSave({
        freshAudioDir,
        hfEndpointUrl,
        hfApiToken,
        hfLanguage,
        hfPrompt,
        hfUseMockFallback,
        mcpUrl,
        mcpAuthToken,
        mcpConnected,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-foreground/30 dark:bg-black/60 backdrop-blur-xs p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="clay-card w-full max-w-2xl overflow-hidden">
        {/* Modal Header */}
        <div className="px-6 py-5 border-b border-border/80 flex items-center justify-between">
          <div>
            <h2 className="font-display text-lg font-semibold text-foreground">
              Pipeline & Integrations
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              Configure your local audio directory, Hugging Face ASR endpoint, and optional Custom MCP Server.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="clay-btn-secondary p-2 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-5 max-h-[78vh] overflow-y-auto">
          {/* 1. Local Audio Folder (FRESH_AUDIO_DIR) */}
          <div className="clay-well p-5 space-y-3">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-[14px] bg-primary/15 text-primary flex items-center justify-center">
                <FolderOpen className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-foreground">
                  1. Local Audio Folder (FRESH_AUDIO_DIR)
                </h3>
                <p className="text-[11px] text-muted-foreground">
                  Server watches this folder for pre-segmented 30s clips and slices longer WAVs automatically.
                </p>
              </div>
            </div>

            <input
              type="text"
              value={freshAudioDir}
              onChange={(e) => setFreshAudioDir(e.target.value)}
              placeholder="/path/to/fresh_audio"
              className="clay-input w-full px-3.5 py-2.5 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-ring"
            />
          </div>

          {/* 2. Hugging Face ASR Endpoint */}
          <div className="clay-well p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-[14px] bg-primary/15 text-primary flex items-center justify-center">
                  <Cpu className="w-4 h-4" />
                </div>
                <h3 className="text-sm font-semibold text-foreground">
                  2. Hugging Face ASR Endpoint
                </h3>
              </div>

              <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-card text-xs font-medium text-foreground shadow-[var(--clay-shadow-sm)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={hfUseMockFallback}
                  onChange={(e) => setHfUseMockFallback(e.target.checked)}
                  className="rounded-full border-border text-primary focus:ring-ring"
                />
                <span>Draft ASR Fallback</span>
              </label>
            </div>

            <div className="grid grid-cols-1 gap-3.5">
              <div>
                <label className="block text-xs font-medium text-foreground mb-1.5">
                  Inference Endpoint URL
                </label>
                <input
                  type="url"
                  value={hfEndpointUrl}
                  onChange={(e) => setHfEndpointUrl(e.target.value)}
                  placeholder="https://api-inference.huggingface.co/models/openai/whisper-large-v3"
                  className="clay-input w-full px-3.5 py-2.5 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-ring"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-medium text-foreground mb-1.5">
                    API Token (Hugging Face)
                  </label>
                  <div className="relative">
                    <input
                      type={showToken ? 'text' : 'password'}
                      value={hfApiToken}
                      onChange={(e) => setHfApiToken(e.target.value)}
                      placeholder="hf_••••••••••••••••"
                      className="clay-input w-full pl-3.5 pr-10 py-2.5 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-ring"
                    />
                    <button
                      type="button"
                      onClick={() => setShowToken((v) => !v)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
                    >
                      {showToken ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-foreground mb-1.5">
                    Language Hint (optional)
                  </label>
                  <input
                    type="text"
                    value={hfLanguage}
                    onChange={(e) => setHfLanguage(e.target.value)}
                    placeholder="en, yo, pcm, fr, auto"
                    className="clay-input w-full px-3.5 py-2.5 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-ring"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-foreground mb-1.5">
                  Optional Conditioning Prompt
                </label>
                <input
                  type="text"
                  value={hfPrompt}
                  onChange={(e) => setHfPrompt(e.target.value)}
                  placeholder="Domain vocabulary, speaker names, or accent notes..."
                  className="clay-input w-full px-3.5 py-2.5 text-xs focus:outline-none focus:ring-2 focus:ring-ring"
                />
              </div>
            </div>
          </div>

          {/* 3. Custom MCP Server */}
          <div className="clay-well p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-[14px] bg-accent/15 text-accent flex items-center justify-center">
                  <Server className="w-4 h-4" />
                </div>
                <h3 className="text-sm font-semibold text-foreground">
                  3. Custom MCP Server (Optional)
                </h3>
              </div>

              <div className="flex items-center gap-1 p-1 rounded-full bg-card shadow-[var(--clay-shadow-sm)]">
                <button
                  type="button"
                  onClick={() => setMcpConnected(false)}
                  className={`px-3 py-1 text-[11px] font-medium rounded-full transition-all cursor-pointer ${
                    !mcpConnected
                      ? 'bg-muted text-foreground shadow-[var(--clay-shadow-inset)]'
                      : 'text-muted-foreground'
                  }`}
                >
                  Default Cleaner
                </button>
                <button
                  type="button"
                  onClick={() => setMcpConnected(true)}
                  className={`px-3 py-1 text-[11px] font-medium rounded-full transition-all cursor-pointer ${
                    mcpConnected
                      ? 'bg-accent text-white shadow-[var(--clay-shadow-accent)]'
                      : 'text-muted-foreground'
                  }`}
                >
                  MCP Connected
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label className="block text-xs font-medium text-foreground mb-1.5">
                  MCP Server URL
                </label>
                <input
                  type="url"
                  value={mcpUrl}
                  onChange={(e) => setMcpUrl(e.target.value)}
                  placeholder="https://mcp.example.com/audio"
                  className="clay-input w-full px-3.5 py-2.5 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-ring"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-foreground mb-1.5">
                  Bearer Token / Key (optional)
                </label>
                <input
                  type="password"
                  value={mcpAuthToken}
                  onChange={(e) => setMcpAuthToken(e.target.value)}
                  placeholder="Optional MCP auth secret"
                  className="clay-input w-full px-3.5 py-2.5 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-ring"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                onClick={handleTestMcp}
                disabled={testingMcp}
                className="clay-btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium cursor-pointer"
              >
                <PlugZap className="w-3.5 h-3.5 text-primary" />
                <span>{testingMcp ? 'Testing...' : 'Test Connection'}</span>
              </button>

              {mcpTestStatus && (
                <span
                  className={`text-xs font-mono font-medium ${
                    mcpTestStatus.ok ? 'text-primary' : 'text-destructive'
                  }`}
                >
                  {mcpTestStatus.detail}
                </span>
              )}
            </div>
          </div>

          {/* Modal Footer */}
          <div className="flex items-center justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="clay-btn-secondary px-5 py-2.5 text-xs font-medium cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="clay-btn-primary inline-flex items-center gap-1.5 px-5 py-2.5 text-xs font-semibold cursor-pointer disabled:opacity-45"
            >
              <Check className="w-3.5 h-3.5" />
              <span>{saving ? 'Applying & Rescanning...' : 'Save & Rescan Folder'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
