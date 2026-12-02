# tab-finder

Turn a song title or a YouTube link into bass/guitar tablature. The audio is
downloaded, band-pass filtered, transcribed with Basic Pitch on TF.js (WASM
backend) and laid out as tab by a fingering search.

## Quick start

```sh
npm install
npm run dev            # server on :8787 + Vite on :5173 (proxies /api)
```

Production:

```sh
npm run build          # typecheck, then bundle the client into dist/web
npm start              # Express serves the API *and* dist/web
```

If port 8787 is already taken (an older `npm run dev` still running, usually),
`npm start` says so instead of dumping a stack trace: stop the other process or
start with `PORT=8788`. Note that the Vite dev proxy follows `PORT` too, so both
halves have to agree: `PORT=8788 npm run dev`.

## Sharing with someone else (Live Share, LAN, tunnels)

**Simplest and most reliable: share the single production port.**

```sh
npm run build && npm start
```

Then start Live Share and share **port 8787**. Open the forwarded URL Live Share
gives your guest (it appears under *Shared Servers*), **not** `localhost` — that
address only resolves on your machine. The built client has no dev-server
dependencies, so there is nothing else to forward.

**Dev mode with hot reload** needs both ports forwarded: **5173** (Vite) and
**8787** (API). The Vite proxy runs on your machine, so the guest only ever talks
to 5173. Two caveats:

- Vite's HMR websocket cannot reach a guest through the relay, so the guest's
  console shows `[vite] failed to connect to websocket`; the page still works,
  they just need to refresh after edits. Use the production port for demos.
- `server.allowedHosts` is set to `true` in `web/vite.config.ts`, because Vite
  otherwise rejects relay hostnames with *"Blocked request. This host is not
  allowed."* Only run dev mode with that setting on a network you trust.

On the same Wi-Fi, `npm start` also prints a `http://192.168.x.x:8787` URL that a
phone or another laptop can open directly. Power users can set `HOST=127.0.0.1`
to make the server private again (Live Share still works, LAN access stops).

If the guest sees a **404 / blank page**, the server was started without a build:
check the startup log — it prints either `serving the built client from dist/web`
or an explicit warning that `dist/web` is missing.

## Scripts

| Script | What it does |
| --- | --- |
| `npm run dev` | Server and Vite dev server together (`dev:server` / `dev:web` separately) |
| `npm run build` | `tsc --noEmit` then `vite build` into `dist/web` |
| `npm start` | API + built client from `dist/web` on `PORT` (default 8787) |
| `npm test` | Unit tests (`node --test` via tsx) |
| `npm run typecheck` | Typecheck only |
| `npm run cli -- "<song>"` | Print a tab to the terminal |
| `npx tsx scripts/print.ts` | Print a cached transcription on a bar grid, with the numbers used to judge it |
| `npx tsx scripts/compare.ts --song <song>` | Score a transcription against the reference tab in `tab-training-dataset.jsonl` (`--list` to browse it) |
| `npm run ingest -- --file <tab>` | Store a user tab under `data/tabs/` and append a path-based dataset row |
| `npm run audit` | Audit `data/user-provided-tabs-metadata.*` into `data/datasets/*.audit.csv` |
| `npm run align` | Write normalized note-event training rows from cleared references and cached transcriptions |
| `npm run model-check` | Smoke-test the Basic Pitch model |

## CLI

```sh
npm run cli -- "seven nation army" --instrument bass --to 40
npm run cli -- https://youtu.be/... --instrument guitar --tuning guitar-drop-d
npm run cli -- --list-tunings
```

Options: `--instrument`, `--tuning`, `--max-fret`, `--sensitivity`,
`--from`, `--to`, `--no-isolate`, `--json`. Progress goes to stderr, so
`--json` output can be piped.

For checking a transcription against printed tab, `scripts/print.ts` dumps the
cached notes on a bar grid at a given tempo, numbered the way a tab book numbers
bars, and then prints the four numbers described under *Note density* below:

```sh
npx tsx scripts/print.ts --bpm 110 --from 30 --to 52
npx tsx scripts/print.ts --offset 1.4     # shift the grid to line up with the book
```

`scripts/compare.ts` is the other half: it judges a transcription against the
ground-truth tabs in `tab-training-dataset.jsonl`. The reference fixes the notes
but not the tempo, so the section is cut on a bar grid (`--bpm`) and slid over
the cached transcription to find where it is played (`--offset` pins it instead
of searching). The score is the longest common subsequence of pitch classes,
which forgives tempo, bar lines and fingering; `recall` (share of the reference
found) and `harmony` (share of our notes that belong) gate the exit code, so it
can fail a change like the tests do. The report also names the cached recording
(id, title, channel, URL), warns that the dataset reference is unverified and
untimed, flags when more than one passage scores equally, and buckets the
remaining errors into unmatched notes, octave errors and fingering differences.
The pass/fail score still ignores octave and fingering; those are reported
separately so a pitch-accuracy fix is not confused with a placement fix. `--list`
shows the songs, sections and bar ranges:

```sh
npx tsx scripts/compare.ts --list
npx tsx scripts/compare.ts --song skiptracing --section Intro --bpm 110
```

## Reference data and training rows

Reference tabs are offline assets; the API never reads them. A record can carry
its tab inline (`raw_reference_tab`) or point at a file with
`raw_reference_tab_path`, which keeps a tab body out of the JSONL when rights
are uncertain. Only `record_type: "reference_tab_target"` rows are scoring
targets; metadata-only rows are skipped by the loader.

This repo ships only path-based rows and metadata. The tab bodies live in
`data/tabs/` (gitignored), so a fresh clone skips those records until the files
are restored locally; `compare` and `align` then have no targets. That is
deliberate: the tab bodies are user-provided and their redistribution rights are
unconfirmed. Audio, cached transcriptions and generated normalized rows are
gitignored for the same reason.

The committed metadata is aggregate: author names and engagement counts are
omitted, and the raw Ultimate Guitar metadata scrape lives in the gitignored
`data/private/` directory rather than the public tree.

New tabs go through ingest, which requires a rights confirmation and writes the
body to `data/tabs/<id>.txt`:

```sh
npx tsx scripts/ingest.ts --file incoming/song.txt \
  --id user_bass_song_artist --title "Song" --artist "Artist" \
  --instrument bass --tuning "E A D G" \
  --license user_provided_collection_rights_require_confirmation \
  --provenance tabs.ultimate-guitar.com --confirm-rights
```

The ingest report lists parsed bars, sections, notes and any repeat markers
(`(x8)`, `x4`) or annotations that were ignored rather than read as frets.
`scripts/dataset-audit.ts` reads both
`data/user-provided-tabs-metadata.jsonl` and its CSV twin and marks each row as
training-safe, an alignment candidate, or blocked (usually on rights).
`scripts/dataset-align.ts` then turns cleared references into normalized
note-event rows with their aligned audio window:

```sh
npm run audit
npm run align
npm run align -- --song "one of these nights" --bpm 110
```

Rows land in `data/datasets/tab-training-dataset.normalized.jsonl` and contain
the reference notes (bar, column, string, fret, MIDI) plus the best audio window,
cached transcription, and rights/provenance flags. They are training targets, not
audio features; a trainer still has to decode the audio and pair it with these
rows.

## API

- `GET /api/health` — backend, sample rate, length limit
- `GET /api/tunings` — available tunings
- `GET /api/search?q=` — YouTube search
- `POST /api/tabs` — start a job, returns `{ jobId, job }`
- `GET /api/jobs/:id` — poll a job (`status`, `progress`, `message`, `result`)
- `GET /api/audio/:videoId` — the cached source audio, with HTTP range support
  (404 once the 14-day audio cache has pruned it)

## Downloads

`yt-dlp` is used when it is installed (it tracks YouTube far better than the JS
libraries), with `@distube/ytdl-core` as the fallback. Both are best-effort:
YouTube breaks extractors regularly, so a yt-dlp failure is logged to the server
console and the built-in downloader takes over without nagging you. The reason
only reaches the UI when *both* downloaders fail, which is when it is useful.

yt-dlp runs with `PYTHONWARNINGS=ignore`, because a pip-installed copy on macOS
prints a urllib3/OpenSSL warning on every run — noise, not a failure — and it
used to bury the real `ERROR:` line.

## Layout notes

`TabSheet.blocks` holds the finished tab: one block per system of `strings`
lines, each labelled and interleaved (` G|...|`). `TabSheet.rows` is the raw,
unlabelled, padded line set used for export and width maths, so renderers only
ever consume `blocks`. `TabSheet.blockTimes` carries the start of each system in
seconds, which the web UI prints above it.

A system is four whole bars, and every bar is closed with a `|`, so the sheet
reads like printed tab rather than like a text dump with numbers in it. Bars are
laid out from the first note, which is the only honest anchor without beat
tracking. The tempo comes from `estimateBeat`: the busiest gap between onsets up
to half a second is the finest pulse the part actually articulates, and that
pulse is doubled until it lands in a tempo a person would tap (0.4–0.85 s per
beat). Doubling a 16th gives the 8th, then the quarter. The pulse is then
re-measured on the gaps themselves rather than on the 10 ms bin it won, because
a 4 % error on a 16th becomes a 16 % error on the quarter, and that drifts half a
bar over a song. `TabSheet.stepSeconds` is the beat, so the BPM the player shows
is `60 / stepSeconds`. It is no longer the median inter-onset interval, which for
a busy part is a 16th and read the reference song as 136 BPM; for that song it
now reads 99 BPM, which is what the recording actually plays.

Fret assignment is a shortest path over the whole part (`placeNotes` in
`src/server/tab/place.ts`), not a per-note choice: a state is the fingering
picked for the previous column, so the cost of a hand move is paid by the line
as a whole. The static cost of a fingering — low frets are cheap, a span wider
than four frets is not — is charged on **every** column. Charging it only on the
first one (which is what the DP used to do) makes the cheapest path "stay up at
frets 12–18 where the hand never moves", and the sheet reads like a different
song than the one being played around fret 5.

Each system is sized for a laptop window (`wrapWidth` 136 characters, which
leaves four bars of 32 characters), and every system holds whole bars so the
staff lines up from row to row. Inside a bar a number keeps its metrical
position; it never crosses the bar line, and if the bar is crowded it is nudged
left instead, because a bar line is a musical anchor and a split number is
unreadable (and unhighlightable). The web client dims the dashes and brightens
the numbers, and that contrast is what makes the sheet scannable.

## Playback

The tab can be played along with the song. `TabSheet.marks` is what makes that
possible: one entry per printed fret number, with its system, string, character
columns and onset. The sheet stays a plain character grid, so the marks are the
only link between the music and the text — nothing has to be re-derived on the
client, and clicking/nudging a number later can reuse the same coordinates.
`TabResult.audio` carries the stream URL plus `offsetSeconds`, which is non-zero
only for a tab transcribed from a time window: the notes were placed relative to
the crop, so tab time 0 sits that far into the file.

**One clock.** Pressing Play schedules three ticks on the `AudioContext` clock
and hands off to the audio element once, at the end of the count-in. After that
the cursor reads `audio.currentTime` on every frame — it is never advanced by a
timer, so a slow frame cannot make the tab drift away from the music. The beat
used for the ticks is the sheet's `stepSeconds`, which the renderer has already
folded into a tappable tempo; `beatSecondsFor` folds it again only as a safety
net (a part read at double or half speed). Slowing playback (`½×`, `¾×`)
stretches the beat, so the count-in and the song stay in the same tempo — the tab
itself never has to be re-timed, because `currentTime` is a media position, not
a wall-clock delay.

The cursor highlights the most recent column and drops the previous one when its
note stops sounding; systems are memoised on a small highlight key, so only the
lines that changed re-render. The page scrolls only when the current system is
about to leave the viewport.

Results used to be cached whole; now only the transcription is. `generateTab`
splits into two halves:

1. **Transcription** (`transcribeSource`): download → isolate → model → cleanup,
   cached in `data/cache/transcriptions` keyed by video, instrument,
   sensitivity, isolation and time window — but *not* by tuning.
2. **Layout** (`layoutTab` in `src/server/tab/layout.ts`): fret assignment and
   rendering, re-run on every request. It takes milliseconds.

That means changing the tuning or the fret limit never re-transcribes: the
notes come from disk and only the (pure) layout pass runs again, which is what
the web UI does automatically when you touch those controls. `TRANSCRIPTION_VERSION`
in `src/server/pipeline/transcription-cache.ts` is part of the key, so bump it
whenever the shape or meaning of the cached note events changes.

### Octave errors

Basic Pitch is a piano model, and after a tight low-pass a bass note's second
harmonic is often as loud as its fundamental. Two symptoms follow, both of which
made the reference song unreadable — a line of `9`, `19`, `13`, `16` where the
record plays `7`, `9`, `6`, `4`:

- the same note comes back twice, 50–100 ms apart, once per partial, so one beat
  prints as two columns and looks like an octave jump;
- a note comes back only as its harmonic, so the sheet sits an octave high.

`correctOctaves` (`src/server/pipeline/octave.ts`) re-reads the audio next to
each detection: it measures the amplitude of the reported pitch and of the
octave below at the same instant. Two reports of one note are collapsed into one
column, keeping the lower octave unless its fundamental is far weaker (a kick
drum or synth an octave under a real note). The pair window is 300 ms, because
the octave-up reading of a note routinely turns up a beat after the fundamental —
the ratio test, not the window, is what protects a real octave leap, since the
lower note has decayed by the time the upper one is struck. A note reported on
its own only moves down when the octave below is at least as loud, and never
below `LOWEST_PLAYABLE_HZ` — E1 for bass, E2 for guitar — because rumble under
40 Hz otherwise invents pitches no bass can play. Guitar keeps the raw model
output: a guitar note really can sit an octave above a bass playing the same
pitch class. `test/octave.test.ts` covers each of those cases on synthetic tones.

### Re-strikes and double detections

A tab has to distinguish "one note held for a bar" from "the same note plucked
four times", and the model gives both as a run of frames. Two things had to change
(`src/server/tab/simplify.ts`, `src/server/pipeline/transcribe.ts`):

- **A re-strike is not a gap.** Fragments of one note were joined when the gap
  between them was small — but a re-struck note has no gap at all, its onset
  arrives while the previous note is still sounding. Joining "no silence between
  them" therefore glued every `6 6 6` into one whole-bar `6`, and the longest run
  of one pitch in the reference song was 2. Now only *gapped* fragments merge, and
  a second attack keeps its own column however much the two overlap.
- **Only the onset head proves a pluck.** `outputToNotesPoly` starts a note
  wherever the frame activation merely rises, so one pluck can be reported twice a
  few frames apart. The onset tensor — which was being computed and thrown
  away — is the evidence that separates them, so `DetectedNote.onset` now carries
  the onset activation at the note's first frame. Inside the attack window
  (130 ms) two detections are one note regardless; out to 300 ms a detection only
  joins the attack when it has no onset of its own (below 0.4). Measured on the
  reference song, ~80 % of those later detections have no onset behind them,
  while every real repeat trips the head.
- **A monophonic part gets one column per attack.** For bass, the polyphonic
  energy-harvesting pass (`melodiaTrick` in `outputToNotesPoly`) is switched off:
  it earns its keep on chords, and on a bass line it invents a column for every
  harmonic the model already accounted for. That alone took raw detections from
  1535 to 1291.

The numbers these were tuned against are the ones `scripts/print.ts` prints:
notes per second, the longest run of one pitch, octave doubles within 300 ms, and
onsets closer than 120 ms. On the reference song the first 22 s went from 2.45 to
1.86 notes a second, from a longest run of 2 to 3, from 9 octave doubles to 1, and
from 16 sub-120 ms pairs to 1.

### Note density

The model cannot tell instruments apart, so whatever survives the band-pass is
fair to report. That made the bass sheet too busy: a 40 s stretch produced 144
columns where the record has about two notes a bar, and the extra ones were the
keys and the guitar's lower register. Neither amplitude nor duration separates
them — a bleed column starts at a median of 1.0× the amplitude of the note still
ringing, against 1.5× for a genuine new pluck, and the two distributions overlap
almost completely — so no post-filter can drop them without dropping real notes
too.

The filter is the lever instead. Dropping the bass low-pass from 420 Hz to
200 Hz — which still passes the fundamental of every note on a 4-string up to
G3, 196 Hz — and capping the model's pitch range at C4 takes the same 40 s from
144 to 127 columns, moves the median note from B2 to F#2 (the key of the song),
and leaves the opening line, `B2 F#2 G#2 A2 G#2 F#2 B2`, intact. With the
re-strike and double-detection fixes above, the whole reference song now yields
about 3 columns a second — a dense 8th-note part, where the printed tab it was
checked against asks for about 1.5 — and the residue is the kick and the keys
inside the same band. Above that, the model is hearing something that is
genuinely sounding, and only a source-separation model (or a stricter
`sensitivity`) would thin it further. That is why the page is judged by the four
numbers above rather than by counting notes: `--sensitivity high` is the honest
dial for a sparser reading.

When a note sits below the lowest string, `layoutTab` also works out which tuning
of the same instrument would keep it (`TabResult.suggestion`). The list carries
the usual retunes — drop D, Eb standard, D standard, drop C, five- and six-string
basses — and the web client turns the suggestion into a one-click switch, which
is just another layout pass over the cached transcription. A bare "19 notes were
skipped" was useless: in practice it almost always means the song is a semitone
or a whole step down.
