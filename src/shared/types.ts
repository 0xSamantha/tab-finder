/**
 * Shared types used by both the server pipeline and the web client.
 */

export type Instrument = 'bass' | 'guitar';

/**
 * One pitch detected in the audio, in absolute time (seconds).
 */
export interface DetectedNote {
  /** MIDI note number, 69 = A4 = 440 Hz. */
  midi: number;
  /** Onset in seconds from the start of the audio. */
  start: number;
  /** Duration in seconds. */
  duration: number;
  /** 0..1 confidence / amplitude as reported by the transcription model. */
  velocity: number;
  /**
   * 0..1 strength of the model's *onset* head at this note's first frame.
   *
   * The frame head says a pitch is sounding; only the onset head says something
   * was *plucked*. The two disagree in exactly the cases that ruin a tab: a
   * note detected twice from one pluck (the second time without an onset) and a
   * sustain the model re-starts by itself. Optional because not every caller has
   * the onset tensor to hand.
   */
  onset?: number;
  /** 0..1 model frame activation at this note's pitch, near its onset. */
  frame?: number;
  /**
   * Model evidence one octave below the reported pitch, near the same onset.
   *
   * A bass note's second partial is often strong enough that the model reports
   * the octave, and the spectrum alone cannot tell that apart from a real high
   * note. The model's frame head is extra evidence: when the lower octave is
   * genuinely sounding it may keep some activation there even if it never
   * crosses the note threshold. The spectrum pass cannot separate that from a
   * real high note, but after cleanup this evidence can move the harmonic
   * reports down without changing which notes survive (see `octave-evidence`).
   */
  octaveBelow?: { frame: number; onset: number };
  /** Model evidence one octave above, for symmetric comparison. */
  octaveAbove?: { frame: number; onset: number };
}

/** A note that has been placed on the fretboard. */
export interface PlacedNote {
  midi: number;
  /** Index into the tuning's `openStrings`, 0 = highest-pitched (top) line. */
  string: number;
  fret: number;
  start: number;
  duration: number;
}

/** One or more simultaneous notes (a chord) that share a tab column. */
export interface TabColumn {
  start: number;
  duration: number;
  notes: PlacedNote[];
}

/**
 * One fret number in the printed sheet, with the time it sounds.
 *
 * The sheet itself is a character grid, so this is the bridge between the
 * player's clock and a position in the text: it says which system, string and
 * character columns hold the number that is sounding right now.
 */
export interface TabNoteMark {
  /** Index into `blocks` — the system the number is printed in. */
  block: number;
  /** Index into `labels` — the string line the number sits on. */
  string: number;
  /** Character offset of the number within the block's line, label and `|` included. */
  column: number;
  /** How many characters the number occupies (1 for 0-9, 2 for 10+). */
  length: number;
  /** Onset in seconds from the start of the tab. */
  start: number;
  /** Duration in seconds. */
  duration: number;
}

export interface TabSheet {
  instrument: Instrument;
  tuningId: string;
  tuningLabel: string;
  /**
   * One line of tab per string, top line first, padded to `width`, with no
   * string label and no `|` delimiters (e.g. `"--0--3--"`).
   */
  rows: string[];
  /**
   * Ready-to-print blocks. Each block holds one already-labelled line per
   * string (e.g. `"E|--0--3--|"`), so long tabs can be read top to bottom.
   */
  blocks: string[][];
  /**
   * Seconds into the song where each block starts, aligned with `blocks`. Used
   * as the system's header marker, the way printed tab numbers its bars.
   */
  blockTimes: number[];
  /**
   * Every fret number in the sheet, with its position and time. Sorted by
   * onset, so the player can turn a playback position into a highlighted
   * column without re-deriving the layout.
   */
  marks: TabNoteMark[];
  /** Row labels, top line first (e.g. "G", "D", "A", "E"). */
  labels: string[];
  /** Seconds per tab "step" (estimated tactus). */
  stepSeconds: number;
  /** Total width in characters before wrapping. */
  width: number;
}

export interface VideoInfo {
  id: string;
  url: string;
  title: string;
  channel: string;
  thumbnail: string;
  durationSeconds?: number;
}

export interface TabStats {
  audioSeconds: number;
  notesDetected: number;
  notesKept: number;
  columns: number;
  transcriptionMs: number;
  /** Time spent placing the notes on the fretboard (milliseconds). */
  layoutMs: number;
  totalMs: number;
}

/**
 * The song audio the tab was written from, streamed back from the server so the
 * client can play it and follow along. The element's `currentTime` is the
 * playback clock the tab cursor reads.
 */
export interface TabAudio {
  /** URL that accepts HTTP range requests, so the browser can seek. */
  url: string;
  /**
   * Seconds into the file where tab time 0 sits. Only non-zero for a tab
   * transcribed from a time window: the notes were placed relative to the crop.
   */
  offsetSeconds: number;
  /** Length of the transcribed part, in seconds (tab time runs to this). */
  durationSeconds: number;
}

export interface TabResult {
  video: VideoInfo;
  instrument: Instrument;
  sheet: TabSheet;
  /** Flat list of placed notes, ordered by time (used by the fretboard preview). */
  notes: PlacedNote[];
  stats: TabStats;
  warnings: string[];
  /** True when the notes came from the on-disk transcription cache. */
  cached: boolean;
  /** Present when the downloaded audio is still cached, so the tab can be played. */
  audio?: TabAudio;
  /**
   * A tuning that keeps notes the current one had to skip. Re-laying out is
   * instant, so the client can offer a one-click switch.
   */
  suggestion?: { tuningId: string; tuningLabel: string };
}

export type Sensitivity = 'low' | 'balanced' | 'high';

export interface TabRequestOptions {
  instrument: Instrument;
  tuningId?: string;
  maxFret?: number;
  sensitivity?: Sensitivity;
  /** Downmix the audio to isolate the instrument of interest before transcribing. */
  isolate?: boolean;
  /** Crop to a time window, in seconds, before transcribing. */
  fromSeconds?: number;
  toSeconds?: number;
}

export interface TabRequest extends TabRequestOptions {
  /** A YouTube URL, video id, or free-text song query. */
  query: string;
}
