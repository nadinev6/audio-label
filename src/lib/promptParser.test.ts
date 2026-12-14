import { describe, expect, it } from 'vitest';
import { parsePromptDeckText } from './promptParser';

describe('parsePromptDeckText', () => {
  it('parses plain one-sentence-per-line prompts and skips blank/comment lines', () => {
    const input = `
# South African English prompts
Howzit, how are you doing?

Please turn left at the next robot.
`;
    const parsed = parsePromptDeckText(input);
    expect(parsed).toEqual([
      { sequence_number: 1, prompt_text: 'Howzit, how are you doing?', notes: '' },
      { sequence_number: 2, prompt_text: 'Please turn left at the next robot.', notes: '' },
    ]);
  });

  it('parses Lig-Aikuma "sentence # " and "sentence # note" format', () => {
    const input = [
      'Salama tompoko, manao ahoana ianao? # ',
      'Bonjour, une table pour deux personnes. # restaurant context',
      'Line without hash',
    ].join('\r\n');

    const parsed = parsePromptDeckText(input);
    expect(parsed).toEqual([
      { sequence_number: 1, prompt_text: 'Salama tompoko, manao ahoana ianao?', notes: '' },
      {
        sequence_number: 2,
        prompt_text: 'Bonjour, une table pour deux personnes.',
        notes: 'restaurant context',
      },
      { sequence_number: 3, prompt_text: 'Line without hash', notes: '' },
    ]);
  });
});
