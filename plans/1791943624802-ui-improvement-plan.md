# UI Improvement Plan

## Goal
Increase container sizes and font sizes throughout the application for better user-friendliness and readability.

## Priority
Focus on overall layout containers with moderate font size increases (H1: 3-4rem, subtitles: ~2.5rem).

## Files to Modify
1. `index (1).html` - Login/hero page inline styles
2. `src/index.css` - Main application styles

---

## Changes for `index (1).html` (Login/Hero Page)

### Container Sizing
- **`.hero-section`**: Increase width from `min(640px, 86vw)` to `min(720px, 86vw)` for more breathing room
- **`.login-inner`**: Increase width from `min(380px, 86vw)` to `min(440px, 86vw)` for wider form
- **`.hero-section` margin-left**: Adjust to `clamp(32px, 8vw, 100px)` for better left spacing

### Font Sizes
- **`.hero-section h1`**: Already large at `clamp(3rem, 9vw, 6.4rem)` — keep as-is
- **`.hero-sub`**: Increase from `clamp(1rem, 1.6vw, 1.15rem)` to `clamp(1.15rem, 2vw, 1.4rem)`
- **`.hero-cta`**: Increase font from `0.95rem` to `1.05rem`, padding from `14px 30px` to `18px 38px`
- **`#login-card h2`**: Increase from `2rem` to `2.5rem`
- **`.input-group label`**: Increase from `0.8rem` to `0.95rem`
- **`.input-group input`**: Increase font from `1rem` to `1.15rem`, padding from `10px 2px` to `14px 4px`
- **`#btn-signin`**: Increase padding from `14px` to `18px`, font from `0.95rem` to `1.05rem`
- **`#login-error`**: Increase from `0.85rem` to `0.95rem`

### Spacing
- **`.input-group`**: Increase margin-bottom from `22px` to `32px`
- **`.waveform`**: Increase bottom from `64px` to `80px` for more space below

---

## Changes for `src/index.css` (App Pages)

### Base & Layout
- Add `font-size: 17px` to `body` for slightly larger base
- **`.page-header`**: Increase margin-bottom from `1.5rem` to `2rem`, gap from `0.5rem` to `0.75rem`
- **`.section`**: Increase margin-bottom from `2rem` to `2.5rem`
- **`.section-header`**: Increase margin-bottom from `0.75rem` to `1rem`
- **`.section-header h3`**: Increase font from `1rem` to `1.25rem`
- **`.back-link`**: Increase font from `0.8rem` to `0.9rem`, margin-bottom from `1rem` to `1.25rem`

### Page Containers
- **`.teams-page, .team-page, .project-page, .project-form-page, .review-page`**: Increase padding from `1.5rem` to `2rem`, max-width from `960px` to `1100px`
- **`.project-form-page`**: Increase max-width from `640px` to `720px`
- **`.admin-page`**: Increase padding from `1.5rem` to `2rem`, max-width from `1100px` to `1200px`
- **`.register-page`**: Increase padding from `2rem` to `2.5rem`

### Chrome / Navigation
- **`#chrome`**: Increase padding from `0.5rem 1rem` to `0.75rem 1.5rem`, gap from `0.75rem` to `1rem`
- **`#chrome button, .btn-nav`**: Increase padding from `0.35rem 0.75rem` to `0.5rem 1rem`, font from `0.85rem` to `0.95rem`
- **`#task-meta, #status`**: Increase font from `0.85rem` to `0.95rem`

### Cards
- **`.card-grid, .admin-cards`**: Increase gap from `1rem` to `1.5rem`, minmax from `280px` to `320px`
- **`.card-body`**: Increase padding from `1.25rem` to `1.5rem`
- **`.card-title`**: Increase font from `1rem` to `1.25rem`
- **`.card-subtitle`**: Increase font from `0.85rem` to `0.95rem`
- **`.card-meta, .card-stats`**: Increase font from `0.8rem` to `0.85rem`
- **`.empty-state`**: Increase font from `0.9rem` to `1rem`, padding from `3rem 0` to `4rem 0`

### Stats Grid
- **`.stats-grid`**: Increase gap from `0.75rem` to `1.25rem`, minmax from `140px` to `180px`
- **`.stat-card`**: Increase padding from `1rem` to `1.25rem`
- **`.stat-value`**: Increase font from `1.75rem` to `2.25rem`
- **`.stat-label`**: Increase font from `0.78rem` to `0.9rem`

### Task Table
- **`.task-table`**: Increase font from `0.85rem` to `0.95rem`
- **`.task-table th`**: Increase padding from `0.5rem 0.75rem` to `0.75rem 1rem`, font from `0.75rem` to `0.85rem`
- **`.task-table td`**: Increase padding from `0.5rem 0.75rem` to `0.75rem 1rem`
- **`.cell-mono`**: Increase font from `0.8rem` to `0.9rem`

### Buttons
- **`.btn`**: Increase padding from `0.5rem 1rem` to `0.65rem 1.25rem`, font from `0.85rem` to `0.95rem`
- **`.btn-sm`**: Increase padding from `0.3rem 0.6rem` to `0.4rem 0.8rem`, font from `0.78rem` to `0.85rem`
- **`.btn-lg`**: Increase padding from `0.75rem 1.5rem` to `0.9rem 1.8rem`, font from `1rem` to `1.1rem`

### Forms
- **`.form`**: Increase max-width from `600px` to `680px`
- **`.input-group label`**: Increase font from `0.75rem` to `0.85rem`, margin-bottom from `0.4rem` to `0.5rem`
- **`.input-group input, textarea, select`**: Increase padding from `0.6rem 0.75rem` to `0.75rem 1rem`, font from `0.9rem` to `1rem`
- **`.input-group textarea`**: Increase font from `0.85rem` to `0.95rem`
- **`.form .input-group`**: Increase margin-bottom from `1.25rem` to `1.5rem`
- **`.form-row`**: Increase gap from `1rem` to `1.25rem`

### Modals
- **`.modal`**: Increase padding from `2rem` to `2.5rem`, max-width from `480px` to `560px`
- **`.modal h3`**: Increase font from `1.1rem` to `1.3rem`, margin-bottom from `1.25rem` to `1.5rem`
- **`.modal .input-group`**: Increase margin-bottom from `1rem` to `1.25rem`
- **`.modal-actions`**: Increase margin-top from `1.5rem` to `2rem`, gap from `0.75rem` to `1rem`

### Review Interface
- **`.review-topbar`**: Increase margin-bottom from `1.5rem` to `2rem`, padding-bottom from `0.75rem` to `1rem`
- **`.review-main`**: Increase gap from `1.5rem` to `2rem`
- **`.review-audio-section`**: Increase min-height from `200px` to `280px`
- **`.audio-meta`**: Increase font from `0.78rem` to `0.9rem`, padding from `0.5rem 0` to `0.75rem 0`
- **`.transcript-display`**: Increase padding from `0.75rem` to `1rem`, font from `0.9rem` to `1rem`, min-height from `3em` to `4em`
- **`.transcript-edit`**: Increase padding from `0.75rem` to `1rem`, font from `0.9rem` to `1rem`
- **`.label-grid`**: Increase gap from `0.5rem` to `0.75rem`
- **`.label-btn`**: Increase padding from `0.4rem 0.75rem` to `0.55rem 1.1rem`, font from `0.8rem` to `0.95rem`
- **`.review-actions`**: Increase padding-top from `0.5rem` to `1rem`

### Login/Register Cards
- **`.login-frame`**: Increase max-width from `1100px` to `1200px`, height from `600px` to `680px`
- **`.hero-section`**: Increase padding from `60px` to `72px`
- **`.hero-section h1`**: Increase font from `5rem` to `5.5rem`
- **`#login-card`**: Increase padding from `60px` to `72px`
- **`#login-card .input-group`**: Increase margin-bottom from `40px` to `48px`
- **`#login-card label`**: Increase font from `0.75rem` to `0.85rem`, margin-bottom from `10px` to `12px`
- **`#login-card input`**: Increase padding from `12px 0` to `16px 0`, font from `1rem` to `1.1rem`
- **`#btn-signin, #btn-signup`**: Increase padding from `20px` to `24px`, font from `0.8rem` to `0.95rem`, letter-spacing from `2px` to `1.5px`

### Tab Bar
- **`.tab-btn`**: Increase padding from `0.6rem 1rem` to `0.75rem 1.25rem`, font from `0.8rem` to `0.9rem`
- **`#tab-content`**: Increase padding from `0 1.5rem` to `0 2rem`
- **`.tab-panel`**: Increase padding from `1.5rem 0` to `2rem 0`

### Misc Components
- **`.code-block`**: Increase font from `0.78rem` to `0.9rem`, padding from `0.75rem` to `1rem`
- **`.copy-field input`**: Increase font from `0.8rem` to `0.9rem`, padding from `0.5rem` to `0.6rem`
- **`.badge`**: Increase font from `0.7rem` to `0.8rem`, padding from `0.15rem 0.5rem` to `0.2rem 0.6rem`
- **`.member-row`**: Increase padding from `0.6rem 0.75rem` to `0.75rem 1rem`
- **`.member-id`**: Increase font from `0.85rem` to `0.95rem`
- **`.nda-view`**: Increase padding from `1.25rem` to `1.5rem`
- **`.nda-view pre`**: Increase font from `0.9rem` to `1rem`, line-height from `1.6` to `1.7`
- **`.checkbox-label`**: Increase font from `0.85rem` to `0.95rem`, gap from `0.5rem` to `0.65rem`
- **`.progress-mini`**: Increase height from `3px` to `4px`
- **`.progress-bar`**: Increase height from `4px` to `5px`

### Save Banner
- **`#save-banner`**: Increase bottom/right from `1.25rem` to `1.5rem`, padding from `0.5rem 1rem` to `0.75rem 1.25rem`, font from `0.875rem` to `1rem`

### Mobile (max-width: 768px)
- **`#login-card`**: Increase padding from `40px 20px` to `50px 24px`
- **`.stats-grid`**: Keep `repeat(2, 1fr)` but with larger minmax

---

## Validation
- Test at common breakpoints: 1920px, 1440px, 1024px, 768px, 375px
- Verify no horizontal overflow on mobile
- Ensure touch targets meet 44x44px minimum
- Check visual hierarchy remains clear

---

## Risk Assessment
- **Low risk**: All changes are incremental size increases
- **Medium risk**: Larger containers may affect mobile layout — test thoroughly at 375px and 768px
- **Mitigation**: Mobile media queries already exist; adjust mobile-specific rules proportionally