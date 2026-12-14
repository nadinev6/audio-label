import { useMemo, useState, type ChangeEvent, type FormEvent } from 'react';
import { BookOpen, FileText, Plus, X } from 'lucide-react';
import {
  COUNTRY_OPTIONS,
  getDialectsForCountry,
  type CountryOption,
} from '../lib/dialects';
import { parsePromptDeckText } from '../lib/promptParser';

interface PromptDeckManagerModalProps {
  onCreateDeck: (payload: {
    title: string;
    country: string;
    dialect: string;
    description: string;
    targetRecordings: number;
    items: { sequence_number: number; prompt_text: string; notes: string }[];
  }) => Promise<void>;
  onClose: () => void;
}

export function PromptDeckManagerModal({
  onCreateDeck,
  onClose,
}: PromptDeckManagerModalProps) {
  const [title, setTitle] = useState('');
  const [country, setCountry] = useState<CountryOption>('South Africa');
  const [customCountry, setCustomCountry] = useState('');
  const [dialect, setDialect] = useState('South African English');
  const [description, setDescription] = useState('');
  const [targetRecordings, setTargetRecordings] = useState(3);
  const [rawText, setRawText] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const dialectsForCountry = country === 'Other' ? [] : getDialectsForCountry(country);
  const parsedItems = useMemo(() => parsePromptDeckText(rawText), [rawText]);

  const handleCountryChange = (next: CountryOption) => {
    setCountry(next);
    setCustomCountry('');
    const list = next === 'Other' ? [] : getDialectsForCountry(next);
    setDialect(list[0] || '');
  };

  const handleFileUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setRawText(text);
    if (!title.trim()) {
      setTitle(file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' '));
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const resolvedCountry = country === 'Other' ? customCountry.trim() : country;
    if (!title.trim()) {
      setError('Deck title is required.');
      return;
    }
    if (!resolvedCountry) {
      setError('Country / Region is required.');
      return;
    }
    if (parsedItems.length === 0) {
      setError('Add at least one prompt sentence (paste lines or upload a .txt file).');
      return;
    }

    setSaving(true);
    try {
      await onCreateDeck({
        title: title.trim(),
        country: resolvedCountry,
        dialect: dialect.trim() || resolvedCountry,
        description: description.trim(),
        targetRecordings: Math.max(1, targetRecordings),
        items: parsedItems,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save prompt deck');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4">
      <div className="clay-card max-w-2xl w-full p-6 space-y-5 max-h-[90vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-2xl bg-primary text-primary-foreground flex items-center justify-center">
              <BookOpen className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-display text-base font-bold text-foreground">
                Create Read-Aloud Prompt Deck
              </h2>
              <p className="text-[11px] text-muted-foreground">
                Upload a <code>.txt</code> script (plain lines or Lig-Aikuma{' '}
                <code>sentence # note</code> format) for voice artists to read aloud.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="clay-btn-secondary p-2 cursor-pointer"
            aria-label="Close prompt deck modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="space-y-1 sm:col-span-2">
              <span className="font-semibold text-foreground block">Deck Title</span>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. South African English — Banking & Retail Scripts"
                className="w-full px-3 py-2 rounded-xl bg-muted border border-border/70 text-foreground"
              />
            </label>

            <label className="space-y-1">
              <span className="font-semibold text-foreground block">Country / Region</span>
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

            {country === 'Other' ? (
              <label className="space-y-1">
                <span className="font-semibold text-foreground block">Specify Country</span>
                <input
                  type="text"
                  required
                  value={customCountry}
                  onChange={(e) => setCustomCountry(e.target.value)}
                  placeholder="Enter country"
                  className="w-full px-3 py-2 rounded-xl bg-muted border border-border/70 text-foreground"
                />
              </label>
            ) : (
              <label className="space-y-1">
                <span className="font-semibold text-foreground block">Target Dialect</span>
                <select
                  value={dialect}
                  onChange={(e) => setDialect(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-muted border border-border/70 text-foreground"
                >
                  {dialectsForCountry.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <label className="space-y-1">
              <span className="font-semibold text-foreground block">Description (optional)</span>
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Tone or topic instructions for artists"
                className="w-full px-3 py-2 rounded-xl bg-muted border border-border/70 text-foreground"
              />
            </label>

            <label className="space-y-1">
              <span className="font-semibold text-foreground block">
                Target Speakers per Prompt
              </span>
              <input
                type="number"
                min={1}
                max={50}
                value={targetRecordings}
                onChange={(e) => setTargetRecordings(Number(e.target.value) || 1)}
                className="w-full px-3 py-2 rounded-xl bg-muted border border-border/70 text-foreground font-mono"
              />
            </label>
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-foreground">
                Prompt Sentences ({parsedItems.length} parsed)
              </span>
              <label className="clay-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold cursor-pointer">
                <FileText className="w-3.5 h-3.5 text-primary" />
                <span>Import .txt File</span>
                <input
                  type="file"
                  accept=".txt,.csv,text/plain"
                  onChange={(e) => void handleFileUpload(e)}
                  className="hidden"
                />
              </label>
            </div>
            <textarea
              rows={8}
              value={rawText}
              onChange={(e) => setRawText(e.target.value)}
              placeholder={
                'Paste one sentence per line (or Lig-Aikuma format):\n' +
                'Howzit, could you check my delivery status? # casual greeting\n' +
                'Please turn left at the next robot. # directions'
              }
              className="w-full px-3.5 py-2.5 rounded-xl bg-muted border border-border/70 font-mono text-xs text-foreground leading-relaxed"
            />
          </div>

          {parsedItems.length > 0 && (
            <div className="rounded-xl bg-muted/60 border border-border/60 p-3 space-y-1.5 max-h-32 overflow-y-auto">
              <div className="text-[11px] font-semibold text-muted-foreground">
                Preview (first {Math.min(3, parsedItems.length)} of {parsedItems.length}):
              </div>
              {parsedItems.slice(0, 3).map((item) => (
                <div key={item.sequence_number} className="text-xs text-foreground">
                  <span className="font-mono text-primary mr-1.5">#{item.sequence_number}</span>
                  {item.prompt_text}
                  {item.notes && (
                    <span className="ml-2 text-[10px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground">
                      {item.notes}
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}

          {error && (
            <div className="rounded-xl bg-destructive/10 border border-destructive/30 px-3.5 py-2.5 text-xs text-destructive">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="clay-btn-secondary px-4 py-2 text-xs font-medium cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || parsedItems.length === 0}
              className="clay-btn-primary inline-flex items-center gap-1.5 px-5 py-2 text-xs font-semibold cursor-pointer disabled:opacity-45"
            >
              <Plus className="w-4 h-4" />
              {saving ? 'Creating Deck...' : `Save Deck (${parsedItems.length} Prompts)`}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
