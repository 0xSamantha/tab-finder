/**
 * Command line front-end: print a tab straight to the terminal.
 *
 *   npx tsx scripts/cli.ts "seven nation army" --instrument bass --to 60
 *   npx tsx scripts/cli.ts https://youtu.be/... --instrument guitar --tuning guitar-drop-d
 *
 * Progress goes to stderr so `--json` output can be piped.
 */
import { generateTab, type GenerateOptions } from '../src/server/pipeline/generate';
import { TUNINGS } from '../src/shared/tunings';

function usage(): never {
  console.error(`Usage: tsx scripts/cli.ts <song title | youtube url> [options]

Options:
  --instrument <bass|guitar>   Instrument to transcribe (default: bass)
  --tuning <id>                Tuning id (see --list-tunings)
  --max-fret <n>               Highest fret allowed
  --sensitivity <low|balanced|high>
                               How much quiet material to keep (default: balanced)
  --from <seconds>             Start of the time window
  --to <seconds>               End of the time window
  --no-isolate                 Do not band-pass filter the audio first
  --json                       Print the full result as JSON
  --list-tunings               List available tuning ids
`);
  process.exit(1);
}

function main(): void {
  const argv = process.argv.slice(2);
  if (argv.length === 0) usage();
  if (argv.includes('--list-tunings')) {
    for (const tuning of TUNINGS) console.log(`${tuning.id.padEnd(16)} ${tuning.label}`);
    return;
  }

  const words: string[] = [];
  let options: GenerateOptions = { query: '', instrument: 'bass' };
  let asJson = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    const next = (): string => {
      const value = argv[i + 1];
      if (value === undefined) usage();
      i++;
      return value;
    };
    switch (arg) {
      case '--instrument':
        options.instrument = next() === 'guitar' ? 'guitar' : 'bass';
        break;
      case '--tuning':
        options.tuningId = next();
        break;
      case '--max-fret':
        options.maxFret = Number(next());
        break;
      case '--sensitivity': {
        const value = next();
        if (value !== 'low' && value !== 'balanced' && value !== 'high') usage();
        options.sensitivity = value;
        break;
      }
      case '--from':
        options.fromSeconds = Number(next());
        break;
      case '--to':
        options.toSeconds = Number(next());
        break;
      case '--no-isolate':
        options.isolate = false;
        break;
      case '--json':
        asJson = true;
        break;
      default:
        if (arg.startsWith('--')) usage();
        words.push(arg);
    }
  }

  options = { ...options, query: words.join(' ').trim() };
  if (options.query.length < 2) usage();

  process.stderr.write(`Transcribing "${options.query}" (${options.instrument})…\n`);
  void generateTab(options, (update) => {
    process.stderr.write(`  [${String(Math.round(update.progress * 100)).padStart(3)}%] ${update.message}\n`);
  })
    .then((result) => {
      if (asJson) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      console.log('');
      console.log(`${result.video.title} — ${result.video.channel}`);
      console.log(`${result.sheet.tuningLabel}, ${result.sheet.rows.length} strings`);
      console.log('');
      result.sheet.blocks.forEach((block) => {
        for (const line of block) console.log(line);
        console.log('');
      });
      console.log('');
      if (result.warnings.length > 0) {
        for (const warning of result.warnings) console.log(`note: ${warning}`);
      }
      if (result.suggestion) {
        console.log(
          `hint: --tuning ${result.suggestion.tuningId} keeps the skipped notes (${result.suggestion.tuningLabel})`,
        );
      }
      const { stats } = result;
      console.log(
        `stats: ${stats.notesKept}/${stats.notesDetected} notes kept, ${stats.columns} columns, ` +
          `${stats.audioSeconds}s of audio, ${(stats.transcriptionMs / 1000).toFixed(1)}s transcribe, ` +
          `${Math.round(stats.layoutMs)} ms layout, ${(stats.totalMs / 1000).toFixed(1)}s total`,
      );
    })
    .catch((error) => {
      console.error(`\nFailed: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    });
}

main();
