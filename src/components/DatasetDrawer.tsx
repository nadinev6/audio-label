import { useState } from 'react';
import { ChevronDown, ChevronUp, FileSpreadsheet, Search } from 'lucide-react';
import type { DatasetRow } from '../types';

interface DatasetDrawerProps {
  rows: DatasetRow[];
  onJumpToTask: (taskId: string) => void;
  onExportCsv: () => void;
}

export function DatasetDrawer({ rows, onJumpToTask, onExportCsv }: DatasetDrawerProps) {
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState('');

  const filtered = rows.filter((row) => {
    if (!query.trim()) return true;
    const q = query.toLowerCase();
    return (
      row.task_id.toLowerCase().includes(q) ||
      row.audio_path.toLowerCase().includes(q) ||
      row.verified_transcription.toLowerCase().includes(q) ||
      row.enrichment_metadata.toLowerCase().includes(q)
    );
  });

  return (
    <section className="shrink-0 pt-2">
      <div className="clay-card overflow-hidden">
        <div className="px-5 py-3 flex items-center justify-between gap-4">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex items-center gap-2 text-xs font-semibold text-foreground hover:text-primary transition-colors cursor-pointer"
          >
            {expanded ? <ChevronDown className="w-4 h-4" /> : <ChevronUp className="w-4 h-4" />}
            <FileSpreadsheet className="w-4 h-4 text-primary" />
            <span>Verified CSV Dataset</span>
            <span className="font-mono tabular-nums text-muted-foreground font-normal">
              ({rows.length} {rows.length === 1 ? 'row' : 'rows'})
            </span>
          </button>

          {expanded && (
            <div className="flex items-center gap-3">
              <div className="relative">
                <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Filter verified rows..."
                  className="clay-input pl-8 pr-3.5 py-1.5 text-xs placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring w-52"
                />
              </div>
              <button
                type="button"
                onClick={onExportCsv}
                disabled={rows.length === 0}
                className="text-xs font-semibold text-primary hover:underline disabled:opacity-45 cursor-pointer"
              >
                Download .csv
              </button>
            </div>
          )}
        </div>

        {expanded && (
          <div className="max-h-48 overflow-auto border-t border-border/80">
            {filtered.length === 0 ? (
              <div className="px-5 py-6 text-center text-xs text-muted-foreground">
                {rows.length === 0
                  ? 'No verified annotations yet. Review a task above and press Submit & Next (Cmd/Ctrl + Enter).'
                  : 'No dataset rows match your filter.'}
              </div>
            ) : (
              <table className="w-full text-left border-collapse text-xs">
                <thead className="sticky top-0 bg-muted border-b border-border text-[11px] font-mono text-muted-foreground">
                  <tr>
                    <th className="py-2.5 px-3 font-medium">task_id</th>
                    <th className="py-2.5 px-3 font-medium">audio_path</th>
                    <th className="py-2.5 px-3 font-medium text-right">start_time</th>
                    <th className="py-2.5 px-3 font-medium text-right">end_time</th>
                    <th className="py-2.5 px-3 font-medium">verified_transcription</th>
                    <th className="py-2.5 px-3 font-medium">enrichment_metadata</th>
                    <th className="py-2.5 px-3 font-medium">reviewer</th>
                    <th className="py-2.5 px-3 font-medium">updated_at</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {filtered.map((row) => (
                    <tr
                      key={row.task_id}
                      onClick={() => onJumpToTask(row.task_id)}
                      className="hover:bg-primary/10 transition-colors cursor-pointer"
                    >
                      <td className="py-2.5 px-3 font-mono text-[11px] text-primary font-semibold whitespace-nowrap">
                        {row.task_id}
                      </td>
                      <td className="py-2.5 px-3 font-mono text-[11px] text-foreground max-w-[170px] truncate">
                        {row.audio_path}
                      </td>
                      <td className="py-2.5 px-3 font-mono tabular-nums text-right text-muted-foreground whitespace-nowrap">
                        {row.start_time.toFixed(1)}s
                      </td>
                      <td className="py-2.5 px-3 font-mono tabular-nums text-right text-muted-foreground whitespace-nowrap">
                        {row.end_time.toFixed(1)}s
                      </td>
                      <td className="py-2.5 px-3 text-foreground max-w-[300px] truncate">
                        {row.verified_transcription}
                      </td>
                      <td className="py-2.5 px-3 font-mono text-[11px] text-muted-foreground max-w-[180px] truncate">
                        {row.enrichment_metadata}
                      </td>
                      <td className="py-2.5 px-3 font-mono text-[11px] text-muted-foreground whitespace-nowrap">
                        {row.reviewer}
                      </td>
                      <td className="py-2.5 px-3 font-mono tabular-nums text-[11px] text-muted-foreground whitespace-nowrap">
                        {new Date(row.updated_at).toLocaleTimeString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
