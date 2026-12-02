import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { toNoteEvents } from '../src/server/tab/simplify';
import type { DetectedNote } from '../src/shared/types';

function note(midi: number, start: number, extra: Partial<DetectedNote> = {}): DetectedNote {
  return { midi, start, duration: 0.2, velocity: 0.8, ...extra };
}

describe('toNoteEvents', () => {
  it('drops quiet and very short detections', () => {
    const result = toNoteEvents([
      note(40, 0),
      note(40, 0.5, { velocity: 0.05 }),
      note(45, 1, { duration: 0.01 }),
    ]);
    assert.equal(result.kept, 1);
    assert.equal(result.detected, 3);
  });

  it('honours the instrument range', () => {
    const result = toNoteEvents([note(20, 0), note(40, 0.5), note(90, 1)], {
      minMidi: 28,
      maxMidi: 60,
    });
    assert.deepEqual(
      result.events.map((event) => event.pitches),
      [[40]],
    );
  });

  it('collapses simultaneous detections into one monophonic bass note', () => {
    // The model reports the octave harmonic alongside the fundamental.
    const result = toNoteEvents([note(40, 0, { velocity: 0.9 }), note(52, 0.01, { velocity: 0.7 })], {
      preferLowest: true,
      maxPolyphony: 1,
    });
    assert.equal(result.events.length, 1);
    assert.deepEqual(result.events[0]?.pitches, [40]);
    assert.equal(result.events[0]?.start, 0);
  });

  it('keeps the loudest few notes as a chord when polyphony is allowed', () => {
    const result = toNoteEvents(
      [note(40, 0, { velocity: 0.9 }), note(47, 0, { velocity: 0.8 }), note(52, 0, { velocity: 0.7 })],
      { maxPolyphony: 2 },
    );
    assert.deepEqual(result.events[0]?.pitches, [40, 47]);
  });

  it('joins a note that was split into fragments', () => {
    const result = toNoteEvents([note(40, 0, { duration: 0.2 }), note(40, 0.24, { duration: 0.2 })], {
      mergeGapSeconds: 0.07,
    });
    assert.equal(result.events.length, 1);
    // The joined note spans from the first onset to the last release.
    assert.ok((result.events[0]?.duration ?? 0) >= 0.4);
  });

  it('does not merge different pitches', () => {
    const result = toNoteEvents([note(40, 0), note(43, 0.24)], { mergeGapSeconds: 0.07 });
    assert.equal(result.events.length, 2);
  });

  it('keeps separate onsets apart', () => {
    const result = toNoteEvents([note(40, 0), note(40, 1), note(40, 2)]);
    assert.equal(result.events.length, 3);
  });

  it('keeps a re-strike that has its own onset', () => {
    // `6 6 6`: three plucks 0.2 s apart, each with a real onset behind it. The
    // third note still sounds when the next one is struck, which is what makes
    // this look like one long note to a merge that only watches the clocks.
    const result = toNoteEvents(
      [
        note(40, 0, { duration: 0.3, onset: 0.9 }),
        note(40, 0.2, { duration: 0.3, onset: 0.8 }),
        note(40, 0.4, { duration: 0.3, onset: 0.85 }),
      ],
      { preferLowest: true, maxPolyphony: 1 },
    );
    assert.deepEqual(
      result.events.map((event) => event.start),
      [0, 0.2, 0.4],
    );
  });

  it('drops a second detection of the same pluck', () => {
    // One pluck, reported twice 0.2 s apart: the second report has no onset of
    // its own, so it is the ringing string, not a new note.
    const result = toNoteEvents(
      [note(40, 0, { duration: 0.5, onset: 0.9 }), note(40, 0.2, { duration: 0.3, onset: 0.05 })],
      { preferLowest: true, maxPolyphony: 1 },
    );
    assert.equal(result.events.length, 1);
    assert.equal(result.events[0]?.start, 0);
  });

  it('treats one pluck reported twice in the same instant as one note', () => {
    const result = toNoteEvents(
      [note(40, 0, { onset: 0.9 }), note(40, 0.1, { onset: 0.95 })],
      { preferLowest: true, maxPolyphony: 1 },
    );
    assert.equal(result.events.length, 1);
  });

  it('handles an empty transcription', () => {
    const result = toNoteEvents([]);
    assert.deepEqual(result.events, []);
    assert.equal(result.kept, 0);
    assert.equal(result.detected, 0);
  });
});
