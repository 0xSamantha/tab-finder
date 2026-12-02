import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { droppedWarning, layoutTab, suggestTuning } from '../src/server/tab/layout';
import type { NoteEvent } from '../src/server/tab/place';
import { getTuning } from '../src/shared/tunings';

function note(midi: number, start = 0, duration = 0.3): NoteEvent {
  return { pitches: [midi], start, duration, velocity: 0.8 };
}

/** E2, G2, A2, B2 — all reachable on a 4-string bass. */
const riff: NoteEvent[] = [40, 43, 45, 47].map((midi, index) => note(midi, index * 0.25));

describe('layoutTab', () => {
  it('lays the notes out on the requested tuning', () => {
    const layout = layoutTab(riff, { instrument: 'bass' });

    assert.equal(layout.tuningId, 'bass-4');
    assert.equal(layout.maxFret, 21);
    assert.equal(layout.columns.length, riff.length);
    assert.equal(layout.dropped, 0);
    assert.equal(layout.sheet.rows.length, 4);
    assert.equal(layout.sheet.tuningLabel, 'Bass · 4-string (E A D G)');
    assert.equal(layout.notes.length, riff.length);
  });

  it('is pure: the same notes and options never change the tab', () => {
    const a = layoutTab(riff, { instrument: 'bass', tuningId: 'bass-4', maxFret: 12 });
    const b = layoutTab(riff, { instrument: 'bass', tuningId: 'bass-4', maxFret: 12 });
    assert.deepEqual(a.sheet, b.sheet);
    assert.deepEqual(a.notes, b.notes);
  });

  it('moves the same notes onto a five-string bass instead of dropping them', () => {
    // B0 is below the low E of a four-string, so it cannot be played there...
    const four = layoutTab([note(23)], { instrument: 'bass' });
    assert.equal(four.dropped, 1);
    assert.equal(four.notes.length, 0);
    assert.deepEqual(four.unreachable, [23]);

    // ...but it is the open bottom string of a five-string.
    const five = layoutTab([note(23)], { instrument: 'bass', tuningId: 'bass-5' });
    assert.equal(five.dropped, 0);
    assert.equal(five.sheet.rows.length, 5);
    assert.deepEqual(
      five.notes.map((placed) => [placed.string, placed.fret, placed.midi]),
      [[4, 0, 23]],
    );
  });

  it('suggests a half-step-down tuning for a part written below E1', () => {
    // A line in Eb puts D#1 (27) a semitone under the lowest string of a
    // four-string in E standard: the tuning, not the notes, is the problem.
    const riffInEb = [27, 32, 34, 39].map((midi, index) => note(midi, index * 0.3));
    const standard = layoutTab(riffInEb, { instrument: 'bass' });
    assert.equal(standard.dropped, 1); // only D#1 is out of reach
    assert.deepEqual(standard.unreachable, [27]);
    assert.equal(standard.suggestion?.tuningId, 'bass-4-eb');

    // Switching to the suggested tuning keeps every note.
    const eb = layoutTab(riffInEb, { instrument: 'bass', tuningId: standard.suggestion?.tuningId });
    assert.equal(eb.dropped, 0);
    assert.equal(eb.notes.length, riffInEb.length);
    assert.equal(eb.suggestion, null);
  });

  it('does not suggest a tuning when everything already fits', () => {
    assert.equal(layoutTab(riff, { instrument: 'bass' }).suggestion, null);
    assert.equal(suggestTuning(riff, 'bass', getTuning('bass-4', 'bass'), 21), null);
    // A row of notes the neck limit alone rules out has no tuning to blame.
    const tooHigh = layoutTab([note(52)], { instrument: 'bass', maxFret: 5 });
    assert.equal(tooHigh.dropped, 1);
    assert.equal(tooHigh.suggestion, null);
  });

  it('honours a tighter fret limit', () => {
    // F2 needs fret 3 on the D string, so a two-fret limit has nowhere to put it.
    const tight = layoutTab([note(41)], { instrument: 'bass', maxFret: 2 });
    assert.equal(tight.maxFret, 2);
    assert.equal(tight.dropped, 1);
    assert.equal(tight.notes.length, 0);

    const relaxed = layoutTab([note(41)], { instrument: 'bass', maxFret: 3 });
    assert.equal(relaxed.dropped, 0);
    assert.equal(relaxed.notes.length, 1);
    assert.ok((relaxed.notes[0] as { fret: number }).fret <= 3);
  });

  it('renders one row per string for the chosen instrument', () => {
    const guitar = layoutTab([note(45)], { instrument: 'guitar' });
    assert.equal(guitar.tuningId, 'guitar-6');
    assert.equal(guitar.sheet.rows.length, 6);
    // The width of the tab is shared by every row.
    assert.ok(guitar.sheet.rows.every((row) => row.length === guitar.sheet.width));
  });

  it('keeps the placed notes in time order', () => {
    const shuffled = [note(47, 0.5), note(40, 0.1), note(43, 0.3)];
    const { notes } = layoutTab(shuffled, { instrument: 'bass' });
    assert.deepEqual(
      notes.map((placed) => placed.start),
      [0.1, 0.3, 0.5],
    );
  });
});

describe('droppedWarning', () => {
  const bass = getTuning('bass-4', 'bass');
  const summary = {
    instrument: 'bass' as const,
    tuning: bass,
    maxFret: 21,
    unreachable: [] as number[],
    suggestion: null,
  };

  it('stays quiet when everything fit', () => {
    assert.equal(droppedWarning({ ...summary, dropped: 0 }), null);
  });

  it('explains how many notes were skipped and why', () => {
    assert.equal(
      droppedWarning({ ...summary, dropped: 1, maxFret: 12 }),
      '1 detected note did not fit on this tuning within 12 frets and was skipped.',
    );
    assert.equal(
      droppedWarning({ ...summary, dropped: 3, maxFret: 5 }),
      '3 detected notes did not fit on this tuning within 5 frets and were skipped.',
    );
  });

  it('names the unreachable pitches', () => {
    assert.equal(
      droppedWarning({ ...summary, dropped: 19, unreachable: [27] }),
      '19 detected notes (D#1) fall outside Bass · 4-string (E A D G), so they were skipped. No other bass tuning in the list reaches them.',
    );
    assert.match(
      droppedWarning({ ...summary, dropped: 2, unreachable: [27, 28, 29, 30] }) ?? '',
      /\(D#1, E1, F1…\)/,
    );
  });

  it('points at the tuning that keeps the notes', () => {
    const warning = droppedWarning({
      ...summary,
      dropped: 19,
      unreachable: [27],
      suggestion: {
        tuningId: 'bass-4-eb',
        tuningLabel: 'Bass · 4-string Eb standard (½ step down)',
        dropped: 0,
      },
    });
    assert.equal(
      warning,
      '19 detected notes (D#1) fall outside Bass · 4-string (E A D G), so they were skipped. They fit on "Bass · 4-string Eb standard (½ step down)" — switch the tuning to keep them.',
    );
  });
});
