import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { correctOctaves } from '../src/server/pipeline/octave';
import type { DetectedNote } from '../src/shared/types';

const SAMPLE_RATE = 22050;
const hz = (midi: number): number => 440 * Math.pow(2, (midi - 69) / 12);

/** A second of steady tone built from the given partials. */
function tone(
  partials: { midi: number; gain: number; from?: number; to?: number }[],
  seconds = 1,
): Float32Array {
  const out = new Float32Array(Math.floor(SAMPLE_RATE * seconds));
  for (let i = 0; i < out.length; i++) {
    const t = i / SAMPLE_RATE;
    let value = 0;
    for (const partial of partials) {
      if (t < (partial.from ?? 0) || t >= (partial.to ?? seconds)) continue;
      value += partial.gain * Math.sin((2 * Math.PI * hz(partial.midi) * i) / SAMPLE_RATE);
    }
    out[i] = value / Math.max(1, partials.length);
  }
  return out;
}

function note(midi: number, start = 0, duration = 0.5): DetectedNote {
  return { midi, start, duration, velocity: 0.6 };
}

const BASS_FLOOR = 41; // E1

describe('correctOctaves', () => {
  it('collapses a note reported in two octaves onto its fundamental', () => {
    // F#2 with its second harmonic: the model reports both. The fundamental is
    // as strong as the harmonic, so F#2 is the note.
    const samples = tone([
      { midi: 42, gain: 0.3 },
      { midi: 54, gain: 0.32 },
    ]);
    const result = correctOctaves([note(42), note(54, 0.06)], samples, SAMPLE_RATE, { minHz: BASS_FLOOR });
    assert.equal(result.notes.length, 1);
    assert.equal(result.notes[0]?.midi, 42);
    assert.equal(result.collapsed, 1);
  });

  it('keeps the upper octave when the low report is only bleed', () => {
    // B2 in the bass, with a weak 62 Hz rumble an octave below: B2 is the note,
    // not B1.
    const samples = tone([
      { midi: 47, gain: 0.45 },
      { midi: 35, gain: 0.05 },
    ]);
    const result = correctOctaves([note(35), note(47, 0.09)], samples, SAMPLE_RATE, { minHz: BASS_FLOOR });
    assert.equal(result.notes.length, 1);
    assert.equal(result.notes[0]?.midi, 47);
  });

  it('moves a lone high report down when the octave below is louder', () => {
    const samples = tone([
      { midi: 42, gain: 0.4 },
      { midi: 54, gain: 0.1 },
    ]);
    const result = correctOctaves([note(54)], samples, SAMPLE_RATE, { minHz: BASS_FLOOR });
    assert.equal(result.notes[0]?.midi, 42);
    assert.equal(result.corrected, 1);
  });

  it('leaves a genuine high note alone', () => {
    const samples = tone([{ midi: 54, gain: 0.4 }]);
    const result = correctOctaves([note(54)], samples, SAMPLE_RATE, { minHz: BASS_FLOOR });
    assert.equal(result.notes[0]?.midi, 54);
    assert.equal(result.corrected, 0);
  });

  it('never invents a note below the instrument range', () => {
    // C2 over a strong C1 rumble: C1 is below the lowest string, so C2 stays.
    const samples = tone([
      { midi: 36, gain: 0.1 },
      { midi: 24, gain: 0.5 },
    ]);
    const result = correctOctaves([note(36)], samples, SAMPLE_RATE, { minHz: BASS_FLOOR });
    assert.equal(result.notes[0]?.midi, 36);
  });

  it('keeps both notes of a real octave jump', () => {
    // Half a second apart is a played interval, not one note heard twice.
    const samples = tone([
      { midi: 42, gain: 0.3, to: 0.45 },
      { midi: 54, gain: 0.3, from: 0.45 },
    ]);
    const result = correctOctaves([note(42, 0), note(54, 0.5)], samples, SAMPLE_RATE, { minHz: BASS_FLOOR });
    assert.deepEqual(result.notes.map((n) => n.midi), [42, 54]);
    assert.equal(result.collapsed, 0);
  });

  it('moves the model evidence down with a corrected note', () => {
    const samples = tone([
      { midi: 42, gain: 0.4 },
      { midi: 54, gain: 0.1 },
    ]);
    const detected: DetectedNote = {
      ...note(54),
      onset: 0.7,
      frame: 0.3,
      octaveBelow: { frame: 0.5, onset: 0.6 },
      octaveAbove: { frame: 0.1, onset: 0.2 },
    };
    const result = correctOctaves([detected], samples, SAMPLE_RATE, { minHz: BASS_FLOOR });
    const moved = result.notes[0] as DetectedNote;
    assert.equal(moved.midi, 42);
    assert.equal(moved.frame, 0.5);
    assert.equal(moved.octaveBelow, undefined);
    assert.equal(moved.octaveAbove?.frame, 0.3);
    assert.equal(moved.onset, 0.7);
  });

  it('takes collapse evidence from the report whose pitch it keeps', () => {
    const samples = tone([
      { midi: 42, gain: 0.3 },
      { midi: 54, gain: 0.3 },
    ]);
    const high: DetectedNote = {
      ...note(54, 0),
      onset: 0.5,
      frame: 0.2,
      octaveBelow: { frame: 0.1, onset: 0.1 },
    };
    const low: DetectedNote = {
      ...note(42, 0.06),
      onset: 0.4,
      frame: 0.6,
      octaveBelow: { frame: 0.2, onset: 0.3 },
    };
    const result = correctOctaves([high, low], samples, SAMPLE_RATE, { minHz: BASS_FLOOR });
    const merged = result.notes[0] as DetectedNote;
    assert.equal(merged.midi, 42);
    assert.equal(merged.frame, 0.6);
    assert.deepEqual(merged.octaveBelow, { frame: 0.2, onset: 0.3 });
    assert.equal(merged.onset, 0.5);
  });

  it('keeps the earliest onset and longest duration of a collapsed pair', () => {
    const samples = tone([
      { midi: 42, gain: 0.3 },
      { midi: 54, gain: 0.3 },
    ]);
    const result = correctOctaves(
      [note(54, 0, 0.2), note(42, 0.05, 0.6)],
      samples,
      SAMPLE_RATE,
      { minHz: BASS_FLOOR },
    );
    assert.equal(result.notes.length, 1);
    assert.equal(result.notes[0]?.start, 0);
    assert.equal(result.notes[0]?.duration, 0.65);
  });
});
