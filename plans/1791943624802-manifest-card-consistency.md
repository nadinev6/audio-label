# Manifest Card Styling Fix Plan

## Context
The "Generate Client Manifest" card on the agency dashboard has inconsistent styling compared to other cards in the app:
- Card body padding is too large (2.5rem vs 1.5rem for other cards)
- Heading font is oversized (1.75rem vs 1.25rem for `.card-title`)
- Subtitle font is oversized (1.125rem vs 0.95rem)
- Form elements have excessive vertical spacing (margin-top: 2rem, 2.25rem, 2.5rem)
- Dropdown has too much padding (0.75rem 1rem)
- Button is oversized (0.75rem 2rem, font-size 1rem)
- Code block has too much padding (1.5rem) and max-height (500px)
- Admin cards grid uses minmax(400px) instead of consistent minmax(320px)
- Admin page max-width is 1400px instead of 1200px

## Goal
Make the manifest card styling consistent with other cards in the app while keeping the dropdown wider and more readable.

## Files to Modify
1. `src/index.css` - manifest card CSS block (lines 144-212)
2. `src/pages/admin.js` - manifest card HTML (already uses `manifest-card` class)

## Changes for `src/index.css`

### Admin page / cards (revert to consistent defaults)
- `.admin-page`: `max-width: 1400px → 1200px`
- `.admin-cards`: `minmax(400px, 1fr) → minmax(320px, 1fr)`, `gap: 2rem → 1.5rem`, `margin: 2rem 0 → 1.5rem 0`

### Manifest card (align with `.card` defaults, keep dropdown wider)
- `.manifest-card`: `min-height: 320px → 280px`
- `.manifest-card .card-body`: `padding: 2.5rem → 1.5rem`
- `.manifest-card .card-title`: `font-size: 1.75rem → 1.25rem`, `margin-bottom: 1rem → 0.5rem`
- `.manifest-card .card-subtitle`: `font-size: 1.125rem → 0.95rem`, `margin-bottom: 2rem → 1rem`
- `.manifest-card .form-inline`: `gap: 2rem → 1.5rem`, `margin-top: 2rem → 1.5rem`
- `.manifest-card .input-group`: `margin-bottom: 1.5rem → 1rem`, `min-width: 280px → 240px`
- `.manifest-card .input-group label`: `margin-bottom: 0.75rem → 0.5rem`
- `.manifest-card select`: `padding: 0.75rem 1rem → 0.6rem 0.75rem`, `font-size: 1rem → 0.875rem`
- `.manifest-card .checkbox-label`: `margin-top: 2.25rem → 1.5rem`, `font-size: 1rem → 0.875rem`
- `.manifest-card .btn`: `padding: 0.75rem 2rem → 0.5rem 1.25rem`, `font-size: 1rem → 0.875rem`, `margin-top: 2.25rem → 1.5rem`
- `.manifest-card .code-block`: `padding: 1.5rem → 1rem`, `margin-top: 2rem → 1.5rem`, `max-height: 500px → 350px`

## Validation
- Run `npm run build` to verify CSS compiles
- Verify `.manifest-card` rules appear in built CSS output
- Compare card padding with other `.card` elements (should be 1.5rem)
- Confirm dropdown still has adequate width (240px min-width)
- Check no horizontal overflow on mobile (768px breakpoint)

## Risk Assessment
- Low risk: All changes are size reductions to align with existing card defaults
- The dropdown remains wider than default inputs due to `min-width: 240px`
- No functional changes to JavaScript or form behavior