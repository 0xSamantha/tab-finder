import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { TabNoteMark } from '../src/shared/types';
import {
  activeMarkIndices,
  beatSecondsFor,
  blockAt,
  countInSeconds,
  COUNT_IN_BEATS,
  formatClock,
  markKey,
  tempoBpm,
} from '../web/src/playback/timeline';

function mark(start: number, extra: Partial<TabNoteMark> = {}): TabNoteMark {
  return { block: 0, string: 0, column: 3, length: 1, start, duration: 0.4, ...extra };
}

describe('playback tempo', () => {
  it('uses the sheet step as the beat when it is already a beat', () => {
    assert.equal(beatSecondsFor(0.5), 0.5);
    assert.equal(beatSecondsFor(0.4), 0.4);
  });

  it('folds a fast step by octaves up to a tappable tempo', () => {
    // 0.163s per onset is a sixteenth note in a busy part, not a beat.
    assert.equal(tempoBpm(0.163), 92);
    assert.ok(Math.abs(beatSecondsFor(0.163) - 0.652) < 1e-9);
    // …and a very slow step folds the other way, into the same window.
    assert.equal(tempoBpm(2), 120);
  });

  it('keeps the beat itself when playback speed changes', () => {
    // The tempo is a property of the song: half speed plays the same beat slower.
    assert.equal(beatSecondsFor(0.5, 0.5), 1);
    assert.equal(tempoBpm(0.5), 120);
    assert.equal(tempoBpm(0.5, 0.5), 60);
  });

  it('falls back to sane values for nonsense inputs', () => {
    assert.equal(beatSecondsFor(0), 0.5);
    assert.equal(beatSecondsFor(0.5, 0), 0.5);
    assert.equal(beatSecondsFor(Number.NaN, 1), 0.5);
  });

  it('counts in for three beats, or not at all', () => {
    assert.equal(COUNT_IN_BEATS, 3);
    assert.equal(countInSeconds(0.5, { countIn: true }), 1.5);
    assert.equal(countInSeconds(0.5, { countIn: false }), 0);
    // Slower playback means a slower count-in, so the ticks still match the song.
    assert.equal(countInSeconds(0.5, { countIn: true, rate: 0.5 }), 3);
  });
});

describe('activeMarkIndices', () => {
  const marks = [mark(1, { column: 3 }), mark(2, { column: 6 }), mark(2, { column: 9, string: 1 })];

  it('lights nothing before the first note', () => {
    assert.deepEqual(activeMarkIndices(marks, 0), []);
    assert.deepEqual(activeMarkIndices([], 5), []);
  });

  it('lights the chord that shares the current onset', () => {
    assert.deepEqual(activeMarkIndices(marks, 2), [1, 2]);
    assert.deepEqual(activeMarkIndices(marks, 2.3), [1, 2]);
  });

  it('keeps the previous column lit while it still sounds', () => {
    assert.deepEqual(activeMarkIndices(marks, 1.1), [0]);
  });

  it('goes dark once the note has stopped sounding', () => {
    assert.deepEqual(activeMarkIndices(marks, 1.5), []);
  });

  it('reads a note in the moment it starts', () => {
    assert.deepEqual(activeMarkIndices(marks, 2.0), [1, 2]);
  });

  it('ignores a nonsense clock', () => {
    assert.deepEqual(activeMarkIndices(marks, Number.NaN), []);
  });
});

describe('blockAt', () => {
  const times = [0.05, 7.44, 14.83];

  it('stays on the first system before the second one starts', () => {
    assert.equal(blockAt(times, 0), 0);
    assert.equal(blockAt(times, 7.1), 0);
  });

  it('moves at the boundary', () => {
    assert.equal(blockAt(times, 7.44), 1);
    assert.equal(blockAt(times, 14.9), 2);
    assert.equal(blockAt(times, 999), 2);
  });

  it('handles an empty sheet', () => {
    assert.equal(blockAt([], 3), 0);
  });
});

describe('markKey', () => {
  const marks = [
    mark(1, { block: 0, column: 3 }),
    mark(1, { block: 1, column: 5, string: 2, length: 2 }),
  ];

  it('only includes the marks in that system', () => {
    assert.equal(markKey(marks, [0, 1], 0), '0:3:1');
    assert.equal(markKey(marks, [0, 1], 1), '2:5:2');
  });

  it('is empty when nothing is sounding', () => {
    assert.equal(markKey(marks, [], 0), '');
  });
});

describe('formatClock', () => {
  it('prints minutes and padded seconds', () => {
    assert.equal(formatClock(0), '0:00');
    assert.equal(formatClock(65.4), '1:05');
    assert.equal(formatClock(-3), '0:00');
    assert.equal(formatClock(Number.NaN), '0:00');
  });
});
