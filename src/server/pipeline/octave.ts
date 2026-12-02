import type { DetectedNote } from '../../shared/types';

/**
 * Octave-error correction.
 *
 * Basic Pitch was trained on piano, where every note has a strong, tidy
 * harmonic series. On a band-passed bass the partial left in the mix is often
 * as loud as the fundamental, so the model reports the octave — a written `7`
 * comes back as `19`. Two things go wrong on the way to the page, and both are
 * visible in the reference song:
 *
 *   1. The same note comes back twice, 50–100 ms apart, once per partial. Two
 *      columns for one beat read as an octave jump the player never made.
 *   2. A note comes back only as its harmonic, so the tab sits an octave high.
 *
 * Both are decided from the audio, not from a hunch: how loud is the candidate
 * fundamental next to the partial the model reported? For (1) the two reports
 * are known to be one note, so the lower reading wins unless its fundamental is
 * far weaker (a bass drum or synth an octave under a real note). For (2), a
 * lone note only moves down when the octave below is at least as loud, and
 * never below the instrument's lowest string.
 *
 * A second pass after cleanup (`octave-evidence.ts`) uses the model's own
 * frame/onset activation one octave below for the cases the spectrum cannot
 * settle. It runs once the note set is fixed, so a pitch move cannot change
 * which notes survive — only how they are written.
 */

/** Analysis frame length. 4096 at 22.05 kHz is 5.4 Hz per bin: enough to
 * separate the partials of a low B (31 Hz) without smearing transients. */
const FRAME = 4096;

/** Bins on either side of a target frequency that count as "that pitch". */
const BIN_TOLERANCE = 2;

const WINDOW = Float64Array.from({ length: FRAME }, (_, i) =>
  0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FRAME),
);
const WINDOW_SUM = WINDOW.reduce((sum, value) => sum + value, 0);

/** Twiddles for the largest stage; smaller stages stride through this table. */
const TWIDDLE_COS = new Float64Array(FRAME / 2);
const TWIDDLE_SIN = new Float64Array(FRAME / 2);
for (let i = 0; i < FRAME / 2; i++) {
  TWIDDLE_COS[i] = Math.cos((-2 * Math.PI * i) / FRAME);
  TWIDDLE_SIN[i] = Math.sin((-2 * Math.PI * i) / FRAME);
}

/** In-place iterative radix-2 FFT. */
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i] as number;
      re[i] = re[j] as number;
      re[j] = tr;
      const ti = im[i] as number;
      im[i] = im[j] as number;
      im[j] = ti;
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const stride = n / len;
    for (let start = 0; start < n; start += len) {
      for (let k = 0; k < half; k++) {
        const wr = TWIDDLE_COS[k * stride] as number;
        const wi = TWIDDLE_SIN[k * stride] as number;
        const a = start + k;
        const b = a + half;
        const xr = re[b] as number;
        const xi = im[b] as number;
        const tr = xr * wr - xi * wi;
        const ti = xr * wi + xi * wr;
        re[b] = (re[a] as number) - tr;
        im[b] = (im[a] as number) - ti;
        re[a] = (re[a] as number) + tr;
        im[a] = (im[a] as number) + ti;
      }
    }
  }
}
/**
 * Amplitude spectrum lookup for one audio file.
 *
 * Only the frame around the last queried time is kept, and notes arrive in
 * order, so a whole song costs roughly one FFT per distinct frame.
 */
export class SpectrumReader {
  private readonly samples: Float32Array;
  private readonly sampleRate: number;
  private magnitudes = new Float64Array(FRAME / 2 + 1);
  private frameStart = -1;

  constructor(samples: Float32Array, sampleRate: number) {
    this.samples = samples;
    this.sampleRate = sampleRate;
  }

  private load(seconds: number): void {
    const centre = Math.round(seconds * this.sampleRate) - FRAME / 2;
    const start = Math.max(0, Math.min(centre, this.samples.length - FRAME));
    if (start === this.frameStart) return;
    this.frameStart = start;

    const re = new Float64Array(FRAME);
    const im = new Float64Array(FRAME);
    for (let i = 0; i < FRAME; i++) {
      const sample = this.samples[start + i] ?? 0;
      re[i] = sample * (WINDOW[i] as number);
    }
    fft(re, im);
    for (let k = 0; k <= FRAME / 2; k++) {
      this.magnitudes[k] = (2 * Math.hypot(re[k] as number, im[k] as number)) / WINDOW_SUM;
    }
  }

  /** Peak amplitude (0..1-ish) around `hz` at `seconds`. */
  amplitude(seconds: number, hz: number): number {
    this.load(seconds);
    const bin = (hz * FRAME) / this.sampleRate;
    const from = Math.max(1, Math.floor(bin) - BIN_TOLERANCE);
    const to = Math.min(FRAME / 2, Math.ceil(bin) + BIN_TOLERANCE);
    let peak = 0;
    for (let k = from; k <= to; k++) peak = Math.max(peak, this.magnitudes[k] as number);
    return peak;
  }
}

export interface OctaveOptions {
  /**
   * Notes are never moved below this frequency (Hz) — the lowest note the
   * instrument can actually play. Without it, rumble under 40 Hz pulls notes
   * down into pitches no bass has.
   */
  minHz: number;
  /** Two reports of one note this close together are the same note. */
  pairWindowSeconds?: number;
  /**
   * For such a pair, keep the octave below unless its fundamental is this much
   * weaker than the upper report.
   *
   * Both partials belong to one note — a 94 Hz bass note puts almost as much
   * energy into its 186 Hz harmonic as into its fundamental — so the lower
   * reading wins as soon as it is anywhere near as strong. When the low report
   * is far weaker (a kick drum or synth sitting an octave under a real note),
   * the upper reading is the note.
   */
  pairRatio?: number;
  /**
   * A note reported on its own only moves down when the octave below is at
   * least this strong, e.g. 1 = it must be as loud as the reported partial.
   */
  soloRatio?: number;
  /** Amplitude below which a partial counts as silence. */
  floor?: number;
}

const DEFAULTS = {
  /**
   * Wide enough to catch the model's duplicate onset peaks (measured: every
   * octave pair within 120 ms is one pluck), and wide enough for a harmonic
   * reported a beat later — the octave-up reading of a bass note often turns up
   * 200–300 ms after the fundamental. A real octave leap survives it: the lower
   * note has decayed below the ratio by the time the upper one is struck, so
   * the ratio test, not the window, is what protects it.
   */
  pairWindowSeconds: 0.3,
  pairRatio: 0.5,
  soloRatio: 1,
  floor: 0.01,
};

const midiToHz = (midi: number): number => 440 * Math.pow(2, (midi - 69) / 12);

/** Listen a little after the onset, where the attack has given way to sustain. */
const probeTime = (note: DetectedNote): number =>
  note.start + Math.min(0.04, Math.max(0.015, note.duration * 0.25));

/** Replace metadata fields with the evidence for another report of the note. */
function adoptEvidence(target: DetectedNote, source: DetectedNote): void {
  if (source.frame !== undefined) target.frame = source.frame;
  else delete target.frame;
  if (source.octaveBelow) target.octaveBelow = source.octaveBelow;
  else delete target.octaveBelow;
  if (source.octaveAbove) target.octaveAbove = source.octaveAbove;
  else delete target.octaveAbove;
}

/**
 * Rewrite notes whose pitch is a harmonic of a lower one.
 *
 * Returns the notes in order, with octave doubles collapsed into one column.
 */
export function correctOctaves(
  notes: DetectedNote[],
  samples: Float32Array,
  sampleRate: number,
  options: OctaveOptions,
): { notes: DetectedNote[]; corrected: number; collapsed: number } {
  const pairWindow = options.pairWindowSeconds ?? DEFAULTS.pairWindowSeconds;
  const pairRatio = options.pairRatio ?? DEFAULTS.pairRatio;
  const soloRatio = options.soloRatio ?? DEFAULTS.soloRatio;
  const floor = options.floor ?? DEFAULTS.floor;

  const reader = new SpectrumReader(samples, sampleRate);
  const out: DetectedNote[] = [];
  const consumed = new Set<number>();
  let corrected = 0;
  let collapsed = 0;

  const strength = (at: number, midi: number): number =>
    midiToHz(midi) < options.minHz ? 0 : reader.amplitude(at, midiToHz(midi));

  for (let i = 0; i < notes.length; i++) {
    if (consumed.has(i)) continue;
    const note = notes[i] as DetectedNote;

    // Did the model report this same note an octave away, too?
    let twinIndex = -1;
    for (let j = i + 1; j < notes.length; j++) {
      if (consumed.has(j)) continue;
      const other = notes[j] as DetectedNote;
      if (other.start - note.start > pairWindow) break;
      if (Math.abs(other.midi - note.midi) === 12) {
        twinIndex = j;
        break;
      }
    }

    if (twinIndex >= 0) {
      const twin = notes[twinIndex] as DetectedNote;
      const high = note.midi > twin.midi ? note : twin;
      const low = high === note ? twin : note;
      const at = probeTime(high);
      const keepLow = strength(at, low.midi) >= strength(at, high.midi) * pairRatio;
      const kept = keepLow ? low : high;

      consumed.add(twinIndex);
      collapsed++;
      if (kept.midi !== note.midi) corrected++;
      const merged: DetectedNote = {
        ...note,
        midi: kept.midi,
        start: Math.min(note.start, twin.start),
        duration: Math.max(note.start + note.duration, twin.start + twin.duration) -
          Math.min(note.start, twin.start),
        velocity: Math.max(note.velocity, twin.velocity),
      };
      // The pitch may come from `kept`, so its model evidence is the valid one;
      // `onset` stays with the earliest report because cleanup uses it to spot
      // duplicate attacks. This is metadata only and does not change the note.
      adoptEvidence(merged, kept);
      out.push(merged);
      continue;
    }

    const down = note.midi - 12;
    const at = probeTime(note);
    const below = strength(at, down);
    if (below >= floor && below >= strength(at, note.midi) * soloRatio) {
      corrected++;
      const moved: DetectedNote = { ...note, midi: down };
      // The old octave-below is now this note's own pitch, and we have no
      // evidence for the new octave below; keep `onset` for attack cleanup.
      if (note.octaveBelow) {
        moved.frame = note.octaveBelow.frame;
        moved.octaveAbove = { frame: note.frame ?? 0, onset: note.onset ?? 0 };
        delete moved.octaveBelow;
      }
      out.push(moved);
      continue;
    }
    out.push({ ...note });
  }

  return { notes: out, corrected, collapsed };
}

