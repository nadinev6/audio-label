# Audio Transcription & Labeling Guidelines

* **Core Principle:** Re-read these guidelines and language-specific rules regularly rather than relying on memory alone. Most quality audit deductions stem from overlooked formatting rules: bracket spacing, mandatory spellings, forbidden colons/semicolons, number/date normalization, and loanword bracketing.

---

## I. Task Overview & Segment Parameters

This workflow produces verbatim, ground-truth transcriptions of audio clips to evaluate and train automated speech recognition (ASR) systems across multiple languages, supporting 2-channel audio (**User** and **Assistant** streams).

### Segment Parameters & Ratings
* **Temporal Boundaries:** Set accurate segment start and end timestamps.
* **Barge-In / Audio Overlap Timing:** When the user starts speaking while assistant audio is still playing, set segment boundaries strictly around the user's voice within the combined track. Ignore overlapping assistant speech boundaries—treat assistant audio inside that window as background interference, do not transcribe it, and do not assign it a speaker tag.
* **Language Locale:** Select the *specific regional variant* spoken in the segment rather than a generic fallback (e.g., `American`, `British`, `Indian`, or `Australian` for English; `Mexican`, `Argentinian`, or `Colombian` for Spanish). Tag what you hear in each segment rather than defaulting to your assigned queue locale.
* **Code-Switching / Multi-Language Rule:** When a speaker uses two or more languages within a single segment (e.g., mixing Spanish and English, or Hindi and English), select **all spoken languages** present in that segment from the language dropdown.
* **Segment Flags (Yes/No):**
  * `background noise?`: Set to **Yes** if any audible non-speech environmental sound is present (e.g., HVAC, traffic, wind, hum, kitchen noises). Default is **No**.
  * `other person?`: Set to **Yes** if the user speaks or responds directly to another person in the room rather than the assistant. Default is **No**.
  * `side-speech?`: Set to **Yes** if non-user, non-assistant background speech is audible (e.g., TV, radio, distant chatter). Can be marked **Yes** alongside `other person?`. Default is **No**.
  * `cut off?`: Set to **Yes** if the speaker's utterance ends mid-word or is abruptly interrupted. Default is **No**.
* **Nativeness Score (User Only):** Rate vocal delivery on a **1 to 5** scale (`1` = non-native, `5` = native) based on smooth pacing, natural pauses, realistic breathing, fluid intonation, and organic delivery (penalizing robotic cadence, monotone delivery, or "read line by line" speech).
* **Audio Quality Score:** Rate physical stream clarity on a **1 to 5** scale (`1` = bad/noisy/distorted, `5` = good/clean).

### Mandatory Transcript Revision
* The auto-generated draft text in the transcription box is a starting point, **not** a finished transcript. Adjusting speaker tags, timestamps, or dropdowns without revising the text itself is an incomplete submission.
* Read every word of the draft against the waveform at reduced speed where needed, fix wrong/missing/inserted words or misheard proper nouns, and apply all formatting and language-specific rules.

---

## II. Core Speaker Tagging Rules

* **Active Speaker Tagging:** Insert speaker tags directly into the transcription string (e.g., `(Speaker 1)`).
* **New Line on Speaker Change:** Start a new text line every time the active speaker changes.
* **Anti-Bunching Rule:** Isolate distinct speaker turns into separate segments. Do not bundle back-and-forth dialogue into a single block.
* **Every Audible Speaker Must Be Transcribed:** Transcribe all human speakers audible in the room—including conversations between people in the room or side remarks not directed at the assistant.
* **User Track Is for User Speech Only (Model Echo):**
  * If a segment contains **only** assistant echo, silence, or non-speech noise with no user speech, **delete the segment**.
  * If assistant echo overlaps with user speech (barge-in), set tight boundaries around the user's voice, transcribe **only** the user's words, and never add the assistant as a speaker (`+ Add speaker` is for additional human voices only).
* **Flags Do Not Replace Transcription:** Setting `other person?`, `background noise?`, or `side-speech?` to **Yes** describes the audio context; it does not replace transcribing audible speech.

---

## III. System Bracket & Tag Standards

Keep spoken words distinct from structural tokens. Always place a **single space on both sides** of every tag, and use **one tag per event**.

| Syntax | Category | Rules & Usage | Examples |
| :--- | :--- | :--- | :--- |
| `[ ]` | **Non-Lexical Fillers** | Use strictly for non-word vocalizations: thinking (`[uh]`, `[uhm]`, `[um]`, `[hmm]`), reactions (`[ugh]`, `[oh]`, `[aw]`, `[ah]`, `[ooh]`, `[pftt]`), agreement (`[mm-hmm]`, `[uh-huh]`, `[yep]`, `[yup]`), and signals (`[shh]`, `[psst]`). Do **not** bracket spoken words like *"like"*, *"you know"*, or *"I mean"*. | `I [uh] think we should move [hmm].` |
| `< >` | **Non-Verbal Events & Artifacts** | Use for body sounds (`<cry>`, `<gag>`, `<throatclear>`, `<gasp>`, `<cough>`, `<swallow>`), breathing (`<breath>`), background music without transcribing lyrics (`<music>`), and environmental disruptions (`<noise>`).<br>• **Laughter (`<laugh>`):** Use for isolated laughs; if speaking while laughing, transcribe words normally without inserting `<laugh>` mid-phrase.<br>• **Long Pauses (`<pause>`):** Use for distinct hesitations lasting **longer than 1 second** outside normal punctuation.<br>• **Inaudible (`<inaudible>`):** Last resort only after headphone, quiet-room, and slow-speed review. | `I <swallow> think we should <pause> go.` |
| `(( ))` | **Acoustic Guessing** | Wrap words when not 100% confident of the phonetic phrase. If uncertain of a foreign/loanword, nest inside `{ }`: `{(guessed_word)}`. | `Please clear the ((invoice)) immediately.` |
| `{ }` | **Loanwords & Code-Switching** | Wrap standalone foreign words or adopted loanwords when switching languages. Do **not** wrap proper nouns, brand names, or fictional places unless completely foreign and unrecognized in the target locale, and do **not** wrap hybrid words carrying native affixes. | `I love eating {sushi}.`<br>`Das ist sehr {cool}.` |

---

## IV. Universal Text Normalization Matrix

Convert spoken forms into standardized written forms:

* **Massive Quantities:** `"two point five million"` -> `2.5 million`
* **Addresses:** `"one hundred twenty-three Main Street"` -> `123 Main St.`
* **Measurements:** `"fifty miles per hour"` -> `50 mph`
* **Corporate Branding:** `"AT and T"` -> `AT&T`
* **Temporal Notation:** `"three o'clock in the afternoon"` -> `3:00pm` (or local language convention)
* **Spelled Words:** Use uppercase letters separated by single spaces when letters are spelled out sequentially (e.g., `"D O G"` -> `D O G`).
* **Loanwords / Foreign Phrases & Code-Switching:** Wrap standalone foreign/loanwords in `{ }` (or `{(guessed_word)}` if uncertain) and select all spoken languages in the segment language dropdown.

---

## V. Casual Speech & Disfluency Mechanics

* **Elongated Spellings:** Normalize stretched vocalizations (e.g., `"Perrrrrfect"`) to standard spelling (`perfect`).
* **Contractions:** Preserve exact spoken contractions or full forms (`do not` vs. `don't`, plus casual forms like `gonna`, `kinda`, `gotta`, `ain't`).
* **Dropped Endings:** Normalize clipped endings to standard dictionary spelling (e.g., `"chillin"` -> `chilling`; do not use `chillin'`).
* **Pronunciation vs. Word Choice:** Keep the speaker's chosen words and grammar without "correcting" phrasing, while normalizing phonetic reductions/pronunciations to standard dictionary spelling (e.g., `"pero qué calo"` -> `pero qué calor`).
* **False Starts & Syllable Repetitions:** Attach a standard hyphen (`-`) to incomplete word fragments (e.g., `I went to the sto- store.`).
* **Interrupted Speech / Audio Cut-Off:** Place an em-dash (`—`) at the end of an incomplete utterance and set the cut-off flag to **Yes** (e.g., `I am looking forward to attending the—`).
* **Forbidden Punctuation:** Do **not** use colons (`:`) or semicolons (`;`) anywhere in transcript text; use commas or periods instead.
* **Mandatory Spellings:**
  * `OK` *(never `Okay`, `O.K.`, or `ok`)*
  * `'cause` *(never `Cuz`, `cos`, or `cause`)*
  * `All right` *(never `alright`)*
  * `Whoa` *(never `woah`)*

---

## VI. Minimum Listening Conditions & "Can't Transcribe" Protocol

### Minimum Listening Conditions
* Use **wired headphones** (avoid speakers and Bluetooth compression).
* Work in a **quiet environment** and raise volume before judging speech unrecoverable.
* Step down playback speed to **0.75x** and **0.5x** and loop unclear sections before using `<inaudible>` or routing as unintelligible; prefer `(( ))` when a plausible reading is audible.

### "Can't Transcribe" Routing Reasons
* **Wrong Language:** Speech is in a language locale you do not understand.
* **Audio is Corrupted or Won't Load:** Waveform fails to play, has pure digital distortion, or triggers a hard server error.
* **Completely Unintelligible:** No coherent words can be made out after slow-speed repeated review.
* **No Speech / Silence Only:** Pure dead air, ambient tracking, or baseline noise with no speech.

---

## VII. Interface Control Hotkeys & Pre-Submission Checklist

| Hotkey | Action | Operational Use |
| :--- | :--- | :--- |
| `F5` | Play / Pause | Toggle audio playback during transcription loops |
| `Ctrl` + `Shift` + `Left Arrow` | Seek Backward 5s | Rewind to check unclear or missing word fragments |
| `Ctrl` + `Shift` + `Right Arrow` | Seek Forward 5s | Skip past clear, verified sections |
| `Ctrl` + `Shift` + `R` | Restart from Beginning | Run a full pass-through before submitting |
| `Ctrl` + `Enter` | Submit Transcription | Finalize the row after all checks pass |

### Pre-Submission Checklist
* Revised the transcript text itself against the audio (not just speakers, timestamps, and dropdowns).
* Transcribed every audible human speaker and excluded/deleted assistant echo on the user track.
* Listened on wired headphones in a quiet space, checking difficult spots at `0.75x` / `0.5x` and re-checking every `<inaudible>`.
* Verified single spaces around `[ ]`, `< >`, and `{ }` tags, applied normalization and mandatory spellings, and confirmed zero colons (`:`) or semicolons (`;`).

---

## VIII. Language-Specific Refresher Rules

* **Hindi (`hi-IN`):** Put each foreign word in its own `{ }` tag (e.g., `{फिल्मी} {स्टाइल}`), convert foreign words into Devanagari script inside `{ }` (e.g., `{वीडियो}`), use Devanagari purna viram `।` for declarative sentences and `?` for questions, and use only approved tags (`<inaudible>`, `<laugh>`, `<cough>`, `<breath>`, `<pause>`, and `[ ]` fillers).
* **Bengali (`bn-IN`):** Render foreign/English words in Bengali script first (with Romanized form in parentheses inside `{ }` if needed, e.g., `{এটি অ্যান্ড টি-তে (AT&T)}`), select all spoken languages in the dropdown when code-switching, use a hyphen `-` for false starts (e.g., `নেটফ্লি- নেট- নেট-ফ্লিক্স`), and place non-verbal tags inside the sentence flow or directly with the speech event before sentence-ending punctuation.
* **Tagalog / Filipino (`fil-PH`):** Do **not** wrap Tagalog-affixed hybrid words in `{ }` (write `nagpopromote`, `naka-gloves`, `ini-experiment` as unified/hyphenated words); use `{ }` only for standalone foreign words/switches (e.g., `{mañana}`). Always verify pre-filled text word-by-word and delete noise/echo-only user segments.