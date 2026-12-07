import { describe, it, expect } from 'vitest';
import { validateSegment } from './transcriptValidator';
import type { SegmentInput } from './transcriptValidator';

const base: SegmentInput = {
  text: 'hello world',
  rawAsrDraft: 'hello world',
  languageCodes: ['en-US'],
  flags: { backgroundNoise: false, otherPerson: false, sideSpeech: false, cutOff: false },
};

function make(overrides: Partial<SegmentInput>): SegmentInput {
  return { ...base, ...overrides };
}

describe('R1_UNEDITED_DRAFT', () => {
  it('warns when text matches draft', () => {
    const r = validateSegment(base);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0].ruleId).toBe('R1_UNEDITED_DRAFT');
    expect(r.warnings[0].severity).toBe('warning');
  });

  it('does not warn when text differs', () => {
    const r = validateSegment(make({ text: 'hello world!', rawAsrDraft: 'hello world' }));
    expect(r.warnings).toHaveLength(0);
  });
});

describe('R2_FORBIDDEN_PUNCT', () => {
  it('flags semicolon', () => {
    const r = validateSegment(make({ text: 'hello; world', rawAsrDraft: 'x' }));
    expect(r.errors.some((e) => e.ruleId === 'R2_FORBIDDEN_PUNCT' && e.span?.[0] === 5)).toBe(true);
  });

  it('allows colon in time expression', () => {
    const r = validateSegment(make({ text: 'we meet at 3:00pm today', rawAsrDraft: 'x' }));
    expect(r.errors.some((e) => e.ruleId === 'R2_FORBIDDEN_PUNCT')).toBe(false);
  });

  it('flags non-time colon', () => {
    const r = validateSegment(make({ text: 'time: now', rawAsrDraft: 'x' }));
    expect(r.errors.some((e) => e.ruleId === 'R2_FORBIDDEN_PUNCT')).toBe(true);
  });
});

describe('R3_TAG_SPACING', () => {
  it('flags missing leading space', () => {
    const r = validateSegment(make({ text: 'hello[uh]world', rawAsrDraft: 'x' }));
    expect(r.errors.some((e) => e.ruleId === 'R3_TAG_SPACING')).toBe(true);
  });

  it('allows tag before sentence-final punctuation', () => {
    const r = validateSegment(make({ text: 'hello [uh].', rawAsrDraft: 'x' }));
    // Leading space present; trailing absent because next is '.'
    expect(r.errors.some((e) => e.ruleId === 'R3_TAG_SPACING')).toBe(false);
  });

  it('flags adjacent tags without separator', () => {
    const r = validateSegment(make({ text: 'hi [uh][hmm] there', rawAsrDraft: 'x' }));
    expect(r.errors.some((e) => e.ruleId === 'R3_TAG_SPACING' && e.message.includes('adjacent'))).toBe(true);
  });
});

describe('R4_APPROVED_TAG_INVENTORY', () => {
  it('allows approved angle tag', () => {
    const r = validateSegment(make({ text: 'he <laugh> hard', rawAsrDraft: 'x' }));
    expect(r.errors.some((e) => e.ruleId === 'R4_APPROVED_TAG_INVENTORY')).toBe(false);
  });

  it('flags custom angle tag', () => {
    const r = validateSegment(make({ text: 'he <giggle> hard', rawAsrDraft: 'x' }));
    expect(r.errors.some((e) => e.ruleId === 'R4_APPROVED_TAG_INVENTORY')).toBe(true);
  });

  it('flags lexical filler in brackets', () => {
    const r = validateSegment(make({ text: 'like [like] it', rawAsrDraft: 'x' }));
    expect(r.errors.some((e) => e.ruleId === 'R4_APPROVED_TAG_INVENTORY' && e.message.includes('Lexical'))).toBe(true);
  });

  it('allows approved bracket tag', () => {
    const r = validateSegment(make({ text: 'i [uh] think', rawAsrDraft: 'x' }));
    expect(r.errors.some((e) => e.ruleId === 'R4_APPROVED_TAG_INVENTORY')).toBe(false);
  });
});

describe('R5_MANDATORY_SPELLINGS', () => {
  it('flags Okay and suggests OK', () => {
    const r = validateSegment(make({ text: 'Okay, go.', rawAsrDraft: 'x' }));
    const issue = r.errors.find((e) => e.ruleId === 'R5_MANDATORY_SPELLINGS');
    expect(issue).toBeDefined();
    expect(issue?.suggestion).toBe('OK');
  });

  it('fixes alright to All right', () => {
    const r = validateSegment(make({ text: 'alright then', rawAsrDraft: 'x' }));
    expect(r.autoFixedText).toContain('All right then');
  });

  it('fixes woah to Whoa', () => {
    const r = validateSegment(make({ text: 'woah there', rawAsrDraft: 'x' }));
    expect(r.autoFixedText).toContain('Whoa there');
  });

  it('does not flag canonical OK', () => {
    const r = validateSegment(make({ text: 'OK, fine.', rawAsrDraft: 'x' }));
    expect(r.errors.some((e) => e.ruleId === 'R5_MANDATORY_SPELLINGS')).toBe(false);
  });
});

describe('isValid', () => {
  it('is false when any error exists', () => {
    const r = validateSegment(make({ text: 'hello; world', rawAsrDraft: 'x' }));
    expect(r.isValid).toBe(false);
  });

  it('is true with only warnings', () => {
    const r = validateSegment(base);
    expect(r.isValid).toBe(true);
  });
});