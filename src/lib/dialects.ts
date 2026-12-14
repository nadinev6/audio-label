/**
 * Shared Region, Country & Dialect Taxonomy
 * Aligned with Accent Labs CareersPage.tsx + Madagascar (Malagasy / French dialects).
 */

export const COUNTRY_OPTIONS = [
  'South Africa',
  'Madagascar',
  'Nigeria',
  'Kenya',
  'Ghana',
  'Uganda',
  'Tanzania',
  'Ethiopia',
  'Zimbabwe',
  'Botswana',
  'Namibia',
  'Other',
] as const;

export type CountryOption = (typeof COUNTRY_OPTIONS)[number];

export const COUNTRY_DIALECT_OPTIONS: Record<Exclude<CountryOption, 'Other'>, string[]> = {
  'South Africa': [
    'South African English',
    'isiZulu',
    'isiXhosa',
    'Afrikaans',
    'Sepedi (Northern Sotho)',
    'Setswana',
    'Sesotho',
    'Xitsonga',
    'siSwati',
    'Tshivenda',
    'isiNdebele',
    'Other',
  ],
  Madagascar: [
    'Malagasy (Merina / Official)',
    'Malagasy French',
    'Standard French',
    'Code-Switching (Malagasy / French)',
    'Malagasy (Betsimisaraka)',
    'Malagasy (Betsileo)',
    'Malagasy (Sakalava)',
    'Malagasy (Tsimihety)',
    'Malagasy (Antandroy)',
    'Other',
  ],
  Nigeria: [
    'Nigerian English',
    'Nigerian Pidgin (Naijá)',
    'Yoruba',
    'Igbo',
    'Hausa',
    'Fulfulde (Fula)',
    'Ibibio / Efik',
    'Tiv',
    'Edo (Bini)',
    'Kanuri',
    'Ijaw',
    'Urhobo',
    'Nupe',
    'Other',
  ],
  Kenya: [
    'Kenyan English',
    'Kiswahili',
    'Sheng',
    'Kikuyu',
    'Luo',
    'Luhya',
    'Kalenjin',
    'Kamba',
    'Other',
  ],
  Ghana: [
    'Ghanaian English',
    'Ghanaian Pidgin',
    'Twi (Akan)',
    'Fante',
    'Ewe',
    'Ga',
    'Dagbani',
    'Hausa',
    'Other',
  ],
  Uganda: [
    'Ugandan English',
    'Luganda',
    'Runyankole / Rukiga',
    'Lusoga',
    'Acholi',
    'Lango',
    'Kiswahili',
    'Other',
  ],
  Tanzania: [
    'Kiswahili',
    'Tanzanian English',
    'Sukuma',
    'Chagga',
    'Haya',
    'Nyamwezi',
    'Other',
  ],
  Ethiopia: [
    'Amharic',
    'Afaan Oromo',
    'Tigrigna',
    'Somali',
    'Sidamo',
    'Ethiopian English',
    'Other',
  ],
  Zimbabwe: [
    'Shona',
    'Northern Ndebele',
    'Zimbabwean English',
    'Kalanga',
    'Tonga',
    'Other',
  ],
  Botswana: ['Setswana', 'Botswana English', 'Kalanga', 'Kgalagadi', 'Other'],
  Namibia: [
    'Namibian English',
    'Oshiwambo',
    'Afrikaans',
    'Khoekhoegowab',
    'Otjiherero',
    'Rukwangali',
    'Other',
  ],
};

export const DOMAIN_OPTIONS = [
  { value: 'spontaneous', label: 'Spontaneous Conversation' },
  { value: 'read', label: 'Read / Scripted Prompt' },
  { value: 'business', label: 'Business / Finance' },
  { value: 'everyday', label: 'Everyday / Street' },
  { value: 'news', label: 'News / Broadcast' },
  { value: 'health', label: 'Health / Community' },
] as const;

export const RECORDING_ENVIRONMENT_OPTIONS = [
  { value: 'quiet', label: 'Quiet Room / Studio' },
  { value: 'indoor_ambient', label: 'Indoor Ambient (fan / distant sound)' },
  { value: 'outdoor', label: 'Outdoor / Street' },
  { value: 'noisy', label: 'Noisy / Cafe / Crowd' },
] as const;

export function getDialectsForCountry(country: string): string[] {
  if (country in COUNTRY_DIALECT_OPTIONS) {
    return COUNTRY_DIALECT_OPTIONS[country as Exclude<CountryOption, 'Other'>];
  }
  return [];
}
