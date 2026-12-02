import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { placeNotes, placementsFor, topCandidates, type NoteEvent } from '../src/server/tab/place';
import { getTuning, midiToName } from '../src/shared/tunings';

const bass = getTuning('bass-4', 'bass'); // G2 D2 A1 E1, top line first

function event(pitches: number[], start = 0): NoteEvent {
  return { pitches, start, duration: 0.3, velocity: 0.8 };
}

describe('placementsFor', () => {
  it('offers open strings and higher frets within the limit', () => {
    // E2 (40): D string 2, A string 7, E string 12.
    const options = placementsFor(40, bass, 12).map((p) => `${p.string}:${p.fret}`);
    assert.deepEqual(options, ['1:2', '2:7', '3:12']);
  });

  it('never returns a negative fret', () => {
    // G2 (43): open G, then 5th, 10th and 15th frets on the lower strings.
    assert.deepEqual(
      placementsFor(43, bass, 21).map((p) => [p.string, p.fret]),
      [
        [0, 0],
        [1, 5],
        [2, 10],
        [3, 15],
      ],
    );
  });

  it('drops notes outside the instrument range', () => {
    assert.deepEqual(placementsFor(20, bass, 21), []); // below E1
    assert.deepEqual(placementsFor(80, bass, 21), []); // way above the neck
    assert.deepEqual(placementsFor(40, bass, 1), []); // needs more frets than allowed
  });
});

describe('topCandidates', () => {
  it('keeps chords on descending strings', () => {
    // E2 + G2: the low note must sit below the high note on the fretboard.
    const [first] = topCandidates([40, 43], bass, 12);
    const placements = [...(first ?? [])].sort((a, b) => a.midi - b.midi);
    assert.equal(placements.length, 2);
    assert.ok((placements[0] as { string: number }).string > (placements[1] as { string: number }).string);
  });

  it('prefers low frets for a single note', () => {
    // E2 (40) is available at frets 2, 7 and 12; the lowest one wins.
    const [best] = topCandidates([40], bass, 21);
    assert.deepEqual(
      (best ?? []).map((p) => [p.string, p.fret]),
      [[1, 2]],
    );
  });

  it('drops a pitch that the neck limit puts out of reach', () => {
    // E3 (52) needs at least fret 9, so a 5-fret cap leaves nothing playable.
    assert.deepEqual(topCandidates([52], bass, 8), []);
    assert.equal(topCandidates([52], bass, 9).length, 1);
  });
});

describe('placeNotes', () => {
  it('places a monophonic riff and reports dropped notes', () => {
    const events = [event([31], 0), event([33], 0.5), event([28], 1), event([100], 1.5)];
    const { columns, dropped } = placeNotes(events, bass, 12);

    assert.equal(columns.length, 3);
    assert.equal(dropped, 1);

    const played = columns.map((c) => midiToName((c.notes[0] as { midi: number }).midi));
    assert.deepEqual(played, ['G1', 'A1', 'E1']);
    // Whatever the fingering, every number must sound the detected pitch.
    for (const column of columns) {
      for (const note of column.notes) {
        const open = bass.openStrings[note.string] as number;
        assert.equal(note.midi, open + note.fret);
        assert.ok(note.fret >= 0 && note.fret <= 12);
      }
    }
  });

  it('keeps a repeated note on the same string instead of jumping octaves', () => {
    const events = [event([40], 0), event([40], 0.5), event([40], 1), event([40], 1.5)];
    const { columns } = placeNotes(events, bass, 21);
    const strings = new Set(columns.map((c) => (c.notes[0] as { string: number }).string));
    assert.equal(strings.size, 1);
  });

  it('keeps a line in the low neck when every note fits there', () => {
    // F#2 B2 A2 G#2 all sit at frets 4–9 on the D and G strings. Deeper down the
    // neck the hand has to move less, but a tab that reads 12–18 is not what a
    // player sees on the record.
    const riff = [42, 47, 45, 44, 42, 47, 45, 44];
    const events = riff.map((pitch, i) => event([pitch], i * 0.5));
    const { columns } = placeNotes(events, bass, 17);
    const frets = columns.flatMap((c) => c.notes.map((n) => (n as { fret: number }).fret));
    assert.equal(frets.length, riff.length);
    assert.ok(Math.max(...frets) <= 9, `expected frets <= 9, got ${frets.join(',')}`);
  });

  it('tracks the hand across a run instead of hopping strings', () => {
    // A2 G2 A2 fragment: on one string these are consecutive frets.
    const events = [event([45], 0), event([43], 0.5), event([45], 1)];
    const { columns } = placeNotes(events, bass, 12);
    const strings = columns.map((c) => (c.notes[0] as { string: number }).string);
    assert.equal(new Set(strings).size, 1);
  });

  it('returns nothing for an empty input', () => {
    const { columns, dropped } = placeNotes([], bass, 21);
    assert.deepEqual(columns, []);
    assert.equal(dropped, 0);
  });
});
