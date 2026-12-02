import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { peakActivation } from '../src/server/pipeline/activation';

/** 88 pitch bins (A0 = MIDI 21), a few frames tall. */
function matrix(frames: number): number[][] {
  return Array.from({ length: frames }, () => Array.from({ length: 88 }, () => 0));
}

const bin = (midi: number): number => midi - 21;

describe('peakActivation', () => {
  it('takes the peak across the onset window for the reported pitch', () => {
    const frames = matrix(6);
    frames[2]![bin(60)] = 0.2;
    frames[3]![bin(60)] = 0.7;
    frames[4]![bin(60)] = 0.4;

    assert.equal(peakActivation(frames, 3, 60), 0.7);
  });

  it('reads one octave below and above the reported pitch', () => {
    const frames = matrix(4);
    frames[1]![bin(48)] = 0.5;
    frames[1]![bin(72)] = 0.3;

    assert.equal(peakActivation(frames, 1, 60 - 12), 0.5);
    assert.equal(peakActivation(frames, 1, 60 + 12), 0.3);
  });

  it('clamps the window at the start of the song', () => {
    const frames = matrix(4);
    frames[0]![bin(40)] = 0.6;

    assert.equal(peakActivation(frames, 0, 40), 0.6);
  });

  it('returns zero for pitches outside the model range', () => {
    const frames = matrix(4);
    for (const row of frames) row.fill(1);

    assert.equal(peakActivation(frames, 1, 20), 0);
    assert.equal(peakActivation(frames, 1, 109), 0);
  });

  it('treats missing frames and bins as silence', () => {
    const frames = matrix(2);
    frames[0]![bin(52)] = 0.9;

    assert.equal(peakActivation(frames, 10, 52), 0);
    assert.equal(peakActivation([], 0, 52), 0);
  });
});
