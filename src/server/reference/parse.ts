/**
 * Read a reference tab (the plain text a tab site prints) into notes.
 *
 * A reference tab is not a score. It records *which fret on which string*, in
 * the order printed, and says nothing about tempo — the number of characters
 * between two notes is the only hint of where the beat is, and it is a different
 * grid in every tab. So this parser keeps the two things that are reliable (the
 * printed order and the resulting pitch) and throws the column index in as a
 * tie-breaker within a bar.
 *
 * Three quirks of the format have to be handled or the note list is quietly
 * wrong, and a wrong reference is worse than no reference:
 *
 * - Bars are delimited by `|`, sometimes doubled (`||`) as a repeat marker, and
 *   a line may run long enough to hold six bars or break mid-bar at a page edge.
 *   So bars are counted per *block* of string lines, not per line.
 * - A note is a fret number, but numbers also appear inside `(7)` (ghost note),
 *   `h`/`p`/`/`/`\`/`~` technique marks and `[Page 1/3]` furniture. Only a bare
 *   digit run is a fret.
 * - String lines are labelled `G|`, `D|`, `A|`, `E|` — 5-string tabs add `B|`.
 *   A label the tuning does not have is skipped rather than mapped onto a
 *   neighbouring string.
 */
import { tuningLabels, type Tuning } from '../../shared/tunings';

/** One fret as printed: where it sits, and what it sounds. */
export interface ReferenceNote {
  /** 0-based bar index, counting from the first bar in the text. */
  bar: number;
  /** Character offset of the number inside its bar. Ordering hint only. */
  column: number;
  /** Index into the tuning's strings, 0 = top printed line. */
  string: number;
  fret: number;
  /** Sounding pitch, i.e. open-string MIDI plus fret. */
  midi: number;
  /** Printed in parentheses: played, but barely audible. */
  ghost: boolean;
}

export interface ReferenceSection {
  /** Header text without the brackets, e.g. `Intro`. */
  name: string;
  /** 0-based index of the section's first bar. */
  firstBar: number;
  barCount: number;
  notes: ReferenceNote[];
}

export interface ReferenceTab {
  /** The `# Title` line, when there is one. */
  title: string;
  sections: ReferenceSection[];
  /** Bars in the printed excerpt. Repeated sections are printed once. */
  bars: number;
  notes: ReferenceNote[];
}

/** `G|------` and `  D|--0--`, but not `Guitar only`. */
const STRING_LINE = /^\s*([A-Ga-g])\s*\|(.*)$/;
/** `[Intro]`, `[Solo] up 3 semitones`. */
const SECTION_LINE = /^\s*\[([^\]]+)\]\s*(.*)$/;
/** `[Page 1/3]` is page furniture and must not start a section. */
const PAGE_MARKER = /^(page|tab|part)\b/i;

/**
 * Split a string line's body into bars.
 *
 * `||` is a repeat marker wherever it appears, so it collapses to one bar line;
 * a trailing `|` closes the last bar instead of opening an empty one.
 */
function splitBars(body: string): string[] {
  const tokens = body.replace(/\|{2,}/g, '|').split('|');
  if (body.endsWith('|')) tokens.pop();
  return tokens;
}

interface Tick {
  column: number;
  fret: number;
  ghost: boolean;
}

/** Every fret number in one bar of one string, in printed order. */
function readBar(token: string): Tick[] {
  const ticks: Tick[] = [];
  let i = 0;
  while (i < token.length) {
    const char = token[i] as string;

    if (char === '(') {
      const close = token.indexOf(')', i + 1);
      const inner = close > i ? token.slice(i + 1, close).trim() : '';
      // Only a bare fret number is a ghost note. Repetition and performance
      // annotations such as `(x8)`, `(x16)` or `(An octave lower…)` must not
      // be read as fret 8/16, which used to invent notes and shift the bar.
      if (/^\d+$/.test(inner)) ticks.push({ column: i, fret: Number(inner), ghost: true });
      i = close > i ? close + 1 : i + 1;
      continue;
    }

    if (char >= '0' && char <= '9') {
      // A digit that follows `x`/`X` is a repeat count (`x2`, `x4`, `x8`),
      // not a fret. Frets never use that prefix.
      const previous = i > 0 ? token[i - 1] : '';
      if (previous === 'x' || previous === 'X') {
        i++;
        continue;
      }
      let end = i;
      while (end < token.length) {
        const digit = token[end] as string;
        if (digit < '0' || digit > '9') break;
        end++;
      }
      ticks.push({ column: i, fret: Number(token.slice(i, end)), ghost: false });
      i = end;
      continue;
    }

    i++;
  }
  return ticks;
}


export function parseReferenceTab(raw: string, tuning: Tuning): ReferenceTab {
  const labels = tuningLabels(tuning);
  const notes: ReferenceNote[] = [];
  const sections: ReferenceSection[] = [];
  const lines = raw.split('\n');

  let title = '';
  let bar = 0;
  let open: { name: string; firstBar: number } | null = null;

  const closeSection = (): void => {
    if (!open) return;
    const { name, firstBar } = open;
    open = null;
    sections.push({
      name,
      firstBar,
      barCount: bar - firstBar,
      notes: notes.filter((note) => note.bar >= firstBar && note.bar < bar),
    });
  };

  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] as string).replace(/\r$/, '');

    if (!title && /^\s*#\s*\S/.test(line)) {
      title = line.replace(/^\s*#\s*/, '').trim();
      continue;
    }

    const section = SECTION_LINE.exec(line);
    if (section) {
      const name = (section[1] as string).trim();
      if (!PAGE_MARKER.test(name)) {
        closeSection();
        open = { name, firstBar: bar };
      }
      continue;
    }

    const first = STRING_LINE.exec(line);
    if (!first) continue;

    // A *system* is one labelled line per string. Consecutive string lines are
    // not necessarily one system: a tab may print the next system immediately
    // below the last, with no blank line between them, and merging the two
    // silently puts both systems' notes into the same bars. So a run is split
    // whenever every line the tuning expects has already been used. Matching a
    // label to a free string index (rather than `indexOf`) also puts a guitar's
    // two `E` lines on the high and low strings instead of both on the high one.
    let used = new Set<number>();
    const systems: Array<Array<{ string: number; bars: string[] }>> = [];
    let system: Array<{ string: number; bars: string[] }> = [];

    const findString = (label: string): number => {
      for (let index = 0; index < labels.length; index++) {
        if (labels[index] === label && !used.has(index)) return index;
      }
      return -1;
    };

    const startSystem = (): void => {
      if (system.length > 0) systems.push(system);
      system = [];
      used = new Set<number>();
    };

    let j = i;
    while (j < lines.length) {
      const match = STRING_LINE.exec((lines[j] as string).replace(/\r$/, ''));
      if (!match) break;
      const label = (match[1] as string).toUpperCase();
      if (labels.includes(label)) {
        let index = findString(label);
        if (index < 0) {
          startSystem();
          index = findString(label);
        }
        if (index >= 0) {
          used.add(index);
          system.push({ string: index, bars: splitBars(match[2] ?? '') });
        }
      }
      j++;
    }
    startSystem();
    i = j - 1;

    for (const staff of systems) {
      let width = 0;
      for (const entry of staff) width = Math.max(width, entry.bars.length);

      for (const entry of staff) {
        const openString = tuning.openStrings[entry.string] as number;
        for (let b = 0; b < entry.bars.length; b++) {
          for (const tick of readBar(entry.bars[b] as string)) {
            notes.push({
              bar: bar + b,
              column: tick.column,
              string: entry.string,
              fret: tick.fret,
              midi: openString + tick.fret,
              ghost: tick.ghost,
            });
          }
        }
      }
      bar += width;
    }
  }

  closeSection();

  return { title, sections, bars: bar, notes };
}

/**
 * The section whose name matches, case- and punctuation-insensitively.
 *
 * `[Verse] same as Intro except…` is a pointer to another section rather than a
 * transcription of one, so an empty section is only returned when it is the
 * only match — otherwise the caller would score against zero notes and learn
 * nothing.
 */
export function findSection(tab: ReferenceTab, name: string): ReferenceSection | undefined {
  const key = normalise(name);
  const matches = tab.sections.filter((section) => normalise(section.name).includes(key));
  if (matches.length === 0) return undefined;
  return matches.find((section) => section.notes.length > 0) ?? matches[0];
}

function normalise(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}
