import { useMemo, useState } from 'react';
import type { PlacedNote } from '../../../src/shared/types';

const PITCH_CLASSES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function noteName(midi: number): string {
  const pitchClass = PITCH_CLASSES[((midi % 12) + 12) % 12] as string;
  const octave = Math.floor(midi / 12) - 1;
  return `${pitchClass}${octave}`;
}

interface Chord {
  start: number;
  notes: PlacedNote[];
}

function groupIntoChords(notes: PlacedNote[]): Chord[] {
  const chords: Chord[] = [];
  for (const note of notes) {
    const current = chords[chords.length - 1];
    if (current && Math.abs(current.start - note.start) < 0.05) current.notes.push(note);
    else chords.push({ start: note.start, notes: [note] });
  }
  return chords;
}

/**
 * A read-only fretboard preview: pick a moment in the tab and see where the
 * fingers go. Useful for sanity-checking the automatic string/fret choices.
 */
export function Fretboard({
  labels,
  notes,
}: {
  labels: string[];
  notes: PlacedNote[];
}): JSX.Element | null {
  const chords = useMemo(() => groupIntoChords(notes), [notes]);
  const [index, setIndex] = useState(0);

  if (chords.length === 0) return null;
  const chord = chords[Math.min(index, chords.length - 1)] as Chord;

  const fretted = chord.notes.map((note) => note.fret).filter((fret) => fret > 0);
  const lowest = fretted.length > 0 ? Math.min(...fretted) : 1;
  const highest = fretted.length > 0 ? Math.max(...fretted) : 5;
  const span = Math.max(5, highest - lowest);
  const startFret = Math.max(0, Math.min(lowest - 1, highest - span));
  const fretCount = span;

  const stringGap = 26;
  const fretWidth = 62;
  const leftPad = 34;
  const topPad = 30;
  const width = leftPad + fretCount * fretWidth + 16;
  const height = topPad + Math.max(1, labels.length - 1) * stringGap + 22;

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Fretboard</h2>
        <div className="panel-actions">
          <span className="hint">
            {index + 1} / {chords.length} · {chord.start.toFixed(2)}s
          </span>
        </div>
      </div>

      <div className="fretboard">
        <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="fretboard positions">
          {Array.from({ length: fretCount + 1 }, (_, i) => (
            <line
              key={`fret-${i}`}
              x1={leftPad + i * fretWidth}
              x2={leftPad + i * fretWidth}
              y1={topPad - 12}
              y2={height - 14}
              className={i === 0 && startFret === 0 ? 'nut' : 'fret'}
            />
          ))}
          {labels.map((label, string) => (
            <g key={`string-${label}-${string}`}>
              <line
                x1={leftPad}
                x2={width - 16}
                y1={topPad + string * stringGap}
                y2={topPad + string * stringGap}
                className="string"
              />
              <text x={6} y={topPad + string * stringGap + 4} className="string-label">
                {label}
              </text>
            </g>
          ))}
          {Array.from({ length: fretCount }, (_, i) => (
            <text key={`num-${i}`} x={leftPad + i * fretWidth + fretWidth / 2} y={topPad - 18} className="fret-num">
              {startFret + i + 1}
            </text>
          ))}
          {chord.notes.map((note, i) => {
            if (note.fret === 0) {
              return (
                <text key={`open-${i}`} x={leftPad - 12} y={topPad + note.string * stringGap + 4} className="open-note">
                  0
                </text>
              );
            }
            const cx = leftPad + (note.fret - startFret - 0.5) * fretWidth;
            const cy = topPad + note.string * stringGap;
            return (
              <g key={`dot-${i}`}>
                <circle cx={cx} cy={cy} r={9} className="dot" />
                <text x={cx} y={cy + 4} className="dot-label">
                  {note.fret}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      <div className="fretboard-foot">
        <input
          type="range"
          min={0}
          max={chords.length - 1}
          value={Math.min(index, chords.length - 1)}
          onChange={(event) => setIndex(Number(event.target.value))}
          aria-label="Position in the tab"
        />
        <span className="hint">
          {chord.notes
            .slice()
            .sort((a, b) => a.midi - b.midi)
            .map((note) => noteName(note.midi))
            .join(' · ')}
        </span>
      </div>
    </section>
  );
}
