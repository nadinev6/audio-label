// Pre-submit transcript validation processor.
// Validates human-reviewed transcripts against the Audio Transcription &
// Labeling Guidelines (guidelines.md). Deterministic, no side effects.

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface SegmentFlags {
  backgroundNoise: boolean;
  otherPerson: boolean;
  sideSpeech: boolean;
  cutOff: boolean;
}

export interface SegmentInput {
  text: string;
  rawAsrDraft: string;
  languageCodes: string[];
  flags: SegmentFlags;
}

export interface ValidationIssue {
  ruleId: string;
  severity: 'error' | 'warning';
  message: string;
  span?: [number, number];
  suggestion?: string;
}

export interface ValidationResult {
  isValid: boolean;
  errors: ValidationIssue[];   // blocking
  warnings: ValidationIssue[]; // non-blocking
  autoFixedText?: string;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const APPROVED_ANGLE_TAGS = new Set([
  'cry',
  'gag',
  'throatclear',
  'gasp',
  'cough',
  'swallow',
  'breath',
  'laugh',
  'pause',
  'noise',
  'music',
  'inaudible',
]);

const APPROVED_BRACKET_TAGS = new Set([
  'uh',
  'uhm',
  'um',
  'hmm',
  'ugh',
  'oh',
  'aw',
  'ah',
  'ooh',
  'pftt',
  'mm-hmm',
  'uh-huh',
  'yep',
  'yup',
  'shh',
  'psst',
]);

const FINAL_PUNCTUATION = new Set(['.', ',', '?', '!', '—', '।']);

const TIME_REGEX = /\b\d{1,2}:\d{2}(?:am|pm)?\b/gi;

const LEXICAL_FILLERS = new Set([
  'like',
  'you know',
  'i mean',
  'kinda',
  'sorta',
  'basically',
  'literally',
  'actually',
]);

const MANDATORY_SPELLINGS: [string, string][] = [
  ['Okay', 'OK'],
  ['O.K.', 'OK'],
  ['ok', 'OK'],
  ['Cuz', "'cause"],
  ['cos', "'cause"],
  ['cause', "'cause"],
  ['alright', 'All right'],
  ['woah', 'Whoa'],
];

const TAG_REGEX = /(\[.*?\]|<.*?>|\{.*?\}|\(\(.*?\)\))/g;
const LEADING_TAG_REGEX = /^(\[.*?\]|<.*?>|\{.*?\}|\(\(.*?\)\))/;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isLexicalFiller(tag: string): boolean {
  const inner = tag.slice(1, -1).trim().toLowerCase();
  return LEXICAL_FILLERS.has(inner);
}

function allTagMatches(text: string): RegExpMatchArray | null {
  return text.match(TAG_REGEX);
}

function requiresLeadingSpace(text: string, matchStart: number): boolean {
  if (matchStart === 0) return false;
  const prev = text[matchStart - 1];
  return prev !== '\n';
}

function requiresTrailingSpace(text: string, matchEnd: number): boolean {
  if (matchEnd >= text.length) return false;
  const next = text[matchEnd];
  if (next === '\n') return false;
  if (FINAL_PUNCTUATION.has(next)) return false;
  return true;
}

function timeExpressionsInRange(text: string, start: number, end: number): boolean {
  const matches = [...text.matchAll(TIME_REGEX)];
  return matches.some((m) => m.index < end && m.index + m[0].length > start);
}

// ---------------------------------------------------------------------------
// Rule implementations
// ---------------------------------------------------------------------------

/** Rule 1 — Unedited Draft Check (warning) */
function rule1UneditedDraft(input: SegmentInput): ValidationIssue[] {
  if (input.text.trim() === input.rawAsrDraft.trim()) {
    return [
      {
        ruleId: 'R1_UNEDITED_DRAFT',
        severity: 'warning',
        message:
          'Transcript matches the ASR draft exactly — verify against the waveform before submitting.',
        span: [0, input.text.length],
        suggestion:
          'Read every word against the audio and revise the transcript text.',
      },
    ];
  }
  return [];
}

/** Rule 2 — Forbidden Punctuation (error) */
function rule2ForbiddenPunctuation(text: string): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  for (let i = 0; i < text.length; i++) {
    if (text[i] === ';') {
      issues.push({
        ruleId: 'R2_FORBIDDEN_PUNCT',
        severity: 'error',
        message: 'Semicolon (;) is forbidden in transcript text.',
        span: [i, i + 1],
        suggestion: 'Replace with a comma or period.',
      });
    }
  }

  for (let i = 0; i < text.length; i++) {
    if (text[i] !== ':') continue;
    if (!timeExpressionsInRange(text, i, i + 1)) {
      issues.push({
        ruleId: 'R2_FORBIDDEN_PUNCT',
        severity: 'error',
        message:
          'Colon (:) is forbidden unless part of a time expression (e.g. 3:00pm).',
        span: [i, i + 1],
        suggestion:
          'Replace with a comma or period, or format as a valid time such as 3:00pm.',
      });
    }
  }

  return issues;
}

/** Rule 3 — Tag Spacing (error) */
function rule3TagSpacing(text: string): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const matches = allTagMatches(text);

  if (!matches) return issues;

  let cursor = 0;
  for (const match of matches) {
    const matchStart = text.indexOf(match, cursor);
    if (matchStart === -1) continue;
    const matchEnd = matchStart + match.length;
    cursor = matchEnd;

    if (requiresLeadingSpace(text, matchStart)) {
      const prev = text[matchStart - 1];
      if (prev !== ' ') {
        issues.push({
          ruleId: 'R3_TAG_SPACING',
          severity: 'error',
          message: `Tag "${match}" missing single leading space.`,
          span: [matchStart - 1, matchEnd],
          suggestion: `Insert a single space before "${match}".`,
        });
      }
    }

    if (requiresTrailingSpace(text, matchEnd)) {
      const next = text[matchEnd];
      if (next !== ' ') {
        issues.push({
          ruleId: 'R3_TAG_SPACING',
          severity: 'error',
          message: `Tag "${match}" missing single trailing space.`,
          span: [matchStart, matchEnd + 1],
          suggestion: `Insert a single space after "${match}".`,
        });
      }
    }

    const restStart =
      matchEnd +
      (text.slice(matchEnd).match(/^\s*/)?.[0]?.length ?? 0);
    const remaining = text.slice(restStart);
    const nextTagMatch = remaining.match(LEADING_TAG_REGEX);
    if (nextTagMatch && restStart < text.length) {
      const gap = text.slice(matchEnd, restStart);
      if (gap === '') {
        issues.push({
          ruleId: 'R3_TAG_SPACING',
          severity: 'error',
          message: 'Multiple tags adjacent without separator — one tag per event.',
          span: [matchStart, restStart + nextTagMatch[0].length],
          suggestion: `Separate with a single space: "${match} ${nextTagMatch[0]}".`,
        });
      }
    }
  }

  return issues;
}

/** Rule 4 — Approved Tag Inventory (error) */
function rule4ApprovedTagInventory(text: string): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const matches = allTagMatches(text);

  if (!matches) return issues;

  for (const match of matches) {
    if (match.startsWith('<') && match.endsWith('>')) {
      const inner = match.slice(1, -1);
      if (!APPROVED_ANGLE_TAGS.has(inner.toLowerCase())) {
        issues.push({
          ruleId: 'R4_APPROVED_TAG_INVENTORY',
          severity: 'error',
          message: `Custom angle tag "${match}" is not an approved non-verbal tag.`,
          span: undefined,
          suggestion:
            'Use an approved tag (e.g. <laugh>, <pause>, <inaudible>) or remove the tag.',
        });
      }
    } else if (match.startsWith('[') && match.endsWith(']')) {
      const inner = match.slice(1, -1).trim();
      if (!APPROVED_BRACKET_TAGS.has(inner.toLowerCase())) {
        if (isLexicalFiller(match)) {
          issues.push({
            ruleId: 'R4_APPROVED_TAG_INVENTORY',
            severity: 'error',
            message: `Lexical filler "${match}" must not be bracketed.`,
            span: undefined,
            suggestion: 'Remove brackets and transcribe the word normally.',
          });
        } else {
          issues.push({
            ruleId: 'R4_APPROVED_TAG_INVENTORY',
            severity: 'error',
            message: `Bracketed term "${match}" is not an approved non-lexical filler.`,
            span: undefined,
            suggestion: 'Remove brackets unless it is a non-word vocalization from the approved list.',
          });
        }
      }
    }
  }

  return issues;
}

/** Rule 5 — Mandatory High-Variance Spellings (error + suggestion) */
function rule5MandatorySpellings(text: string): {
  issues: ValidationIssue[];
  fixedText: string;
} {
  const issues: ValidationIssue[] = [];
  let fixedText = text;

  for (const [forbidden, canonical] of MANDATORY_SPELLINGS) {
    const regex = new RegExp(escapeRegExp(forbidden), 'g');
    let match: RegExpExecArray | null;
    while ((match = regex.exec(fixedText)) !== null) {
      const start = match.index;
      const end = start + forbidden.length;
      issues.push({
        ruleId: 'R5_MANDATORY_SPELLINGS',
        severity: 'error',
        message: `Mandatory spelling: "${forbidden}" should be "${canonical}".`,
        span: [start, end],
        suggestion: canonical,
      });
    }
    fixedText = fixedText.replace(regex, canonical);
  }

  return { issues, fixedText };
}

// ---------------------------------------------------------------------------
// Auto-fixed text builder (deterministic)
// ---------------------------------------------------------------------------

function buildAutoFixedText(text: string): string {
  let result = text;
  const tagRegex = new RegExp(TAG_REGEX.source, TAG_REGEX.flags);

  const parts: string[] = [];
  let lastIndex = 0;
  let tagMatch: RegExpExecArray | null;
  while ((tagMatch = tagRegex.exec(result)) !== null) {
    const tag = tagMatch[0];
    const tagStart = tagMatch.index;
    const tagEnd = tagStart + tag.length;

    parts.push(result.slice(lastIndex, tagStart));

    if (tagStart > 0 && result[tagStart - 1] !== '\n' && result[tagStart - 1] !== ' ') {
      parts.push(' ');
    }

    parts.push(tag);

    if (
      tagEnd < result.length &&
      result[tagEnd] !== '\n' &&
      !FINAL_PUNCTUATION.has(result[tagEnd]) &&
      result[tagEnd] !== ' '
    ) {
      parts.push(' ');
    }

    lastIndex = tagEnd;
  }
  parts.push(result.slice(lastIndex));
  result = parts.join('');

  return result;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function validateSegment(input: SegmentInput): ValidationResult {
  const { text } = input;

  const r1 = rule1UneditedDraft(input);
  const r2 = rule2ForbiddenPunctuation(text);
  const r3 = rule3TagSpacing(text);
  const r4 = rule4ApprovedTagInventory(text);
  const r5 = rule5MandatorySpellings(text);

  const errors: ValidationIssue[] = [...r2, ...r3, ...r4, ...r5.issues];
  const warnings: ValidationIssue[] = [...r1];

  // Auto-fixed text: apply R5 deterministic replacements first, then R3 tag spacing.
  let autoFixedText = r5.fixedText;
  autoFixedText = buildAutoFixedText(autoFixedText);

  return {
    isValid: errors.length === 0,
    errors,
    warnings,
    autoFixedText: autoFixedText !== text ? autoFixedText : undefined,
  };
}
