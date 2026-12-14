/**
 * Parser for Read-Aloud Prompt Deck text files.
 * Supports:
 *   - Plain one-sentence-per-line text files
 *   - Lig-Aikuma elicitation format: "Sentence text # optional note" or "Sentence text # "
 *   - Skips blank lines and full-line comments starting with "#"
 */

export interface ParsedPromptLine {
  sequence_number: number;
  prompt_text: string;
  notes: string;
}

export function parsePromptDeckText(raw: string): ParsedPromptLine[] {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const results: ParsedPromptLine[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    // Skip comment-only lines (e.g. "# Section 1")
    if (trimmed.startsWith('#')) continue;

    let promptText = trimmed;
    let notes = '';

    // Support Lig-Aikuma " # " separator (or trailing " #")
    const hashIdx = trimmed.indexOf(' #');
    if (hashIdx > 0) {
      promptText = trimmed.slice(0, hashIdx).trim();
      notes = trimmed.slice(hashIdx + 2).trim();
    }

    if (!promptText) continue;

    results.push({
      sequence_number: results.length + 1,
      prompt_text: promptText,
      notes,
    });
  }

  return results;
}
