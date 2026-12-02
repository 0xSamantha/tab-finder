import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { applyOctaveEvidence } from '../src/server/pipeline/octave-evidence';
import type { NoteEvent } from '../src/server/tab/place';
import type { DetectedNote } from '../src/shared/types';

const OPTIONS = { minMidi: 28, frameRatio: 0.3, onsetRatio: 0.4 };

function event(pitch: number, start = 1): NoteEvent {
  return { pitches: [pitch], start, duration: 0.5, velocity: 0.6 };
}

function source(overrides: Partial<DetectedNote> = {}): DetectedNote {
  return {
    midi: 52,
    start: 1,
    duration: 0.5,
    velocity: 0.6,
    onset: 0.7,
    frame: 0.6,
    octaveBelow: { frame: 0.2, onset: 0.35 },
    ...overrides,
  };
}

describe('applyOctaveEvidence', () => {
  it('moves a note down when the model kept activation an octave below', () => {
    const result = applyOctaveEvidence([event(52)], [source()], OPTIONS);
    assert.deepEqual(result.events[0]?.pitches, [40]);
    assert.equal(result.shifted, 1);
  });

  it('leaves the note alone when the lower frame is too weak', () => {
    const result = applyOctaveEvidence(
      [event(52)],
      [source({ octaveBelow: { frame: 0.1, onset: 0.35 } })],
      OPTIONS,
    );
    assert.deepEqual(result.events[0]?.pitches, [52]);
    assert.equal(result.shifted, 0);
  });

  it('leaves the note alone when the lower onset is too weak', () => {
    const result = applyOctaveEvidence(
      [event(52)],
      [source({ octaveBelow: { frame: 0.5, onset: 0.1 } })],
      OPTIONS,
    );
    assert.deepEqual(result.events[0]?.pitches, [52]);
  });

  it('never moves a note below the playable floor', () => {
    const result = applyOctaveEvidence([event(28)], [source({ midi: 28 })], OPTIONS);
    assert.deepEqual(result.events[0]?.pitches, [28]);
  });

  it('skips chords, which have no single source note', () => {
    const chord: NoteEvent = { pitches: [52, 55], start: 1, duration: 0.5, velocity: 0.6 };
    const result = applyOctaveEvidence([chord], [source()], OPTIONS);
    assert.deepEqual(result.events[0]?.pitches, [52, 55]);
  });

  it('requires both frame and onset evidence', () => {
    assert.deepEqual(
      applyOctaveEvidence([event(52)], [source({ frame: undefined })], OPTIONS).events[0]?.pitches,
      [52],
    );
    assert.deepEqual(
      applyOctaveEvidence(
        [event(52)],
        [source({ octaveBelow: undefined })],
        OPTIONS,
      ).events[0]?.pitches,
      [52],
    );
  });

  it('matches evidence to the note at the same time, not just pitch', () => {
    const result = applyOctaveEvidence([event(52, 1.5)], [source({ start: 1 })], OPTIONS);
    assert.deepEqual(result.events[0]?.pitches, [52]);
  });

  it('keeps the rest of the event and leaves the input untouched', () => {
    const original = event(52);
    const result = applyOctaveEvidence([original], [source()], OPTIONS);
    assert.equal(original.pitches[0], 52);
    assert.equal(result.events[0]?.start, 1);
    assert.equal(result.events[0]?.duration, 0.5);
    assert.equal(result.events[0]?.velocity, 0.6);
  });
});
