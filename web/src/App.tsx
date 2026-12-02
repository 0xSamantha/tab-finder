import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { Instrument, Sensitivity, TabResult, VideoInfo } from '../../src/shared/types';
import { api, waitForJob, type JobSnapshot, type TabRequestBody, type TuningSummary } from './api';
import { Fretboard } from './components/Fretboard';
import { TabView } from './components/TabView';

type RunState =
  | { status: 'idle' }
  | { status: 'running'; job: JobSnapshot }
  | { status: 'done'; result: TabResult }
  | { status: 'error'; message: string };

const STAGE_LABELS: Record<string, string> = {
  queued: 'Queued',
  resolving: 'Finding the song',
  downloading: 'Downloading audio',
  decoding: 'Isolating the bass/guitar',
  transcribing: 'Transcribing',
  arranging: 'Writing the tab',
  done: 'Done',
};

function formatDuration(seconds: number | undefined): string {
  if (!seconds || !Number.isFinite(seconds)) return '';
  const mins = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60);
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

/**
 * Identifies the options that only affect the (cheap) fretboard layout. The
 * server caches the transcription separately, so changing these re-lays the tab
 * out in milliseconds instead of transcribing the song again.
 */
function layoutKeyOf(tuningId: string | undefined, maxFret: number | undefined): string {
  return `${tuningId ?? ''}|${maxFret ?? ''}`;
}

export default function App(): JSX.Element {
  const [query, setQuery] = useState('');
  const [instrument, setInstrument] = useState<Instrument>('bass');
  const [tuningId, setTuningId] = useState('');
  const [sensitivity, setSensitivity] = useState<Sensitivity>('balanced');
  const [isolate, setIsolate] = useState(true);
  const [maxFret, setMaxFret] = useState('');
  const [fromSeconds, setFromSeconds] = useState('');
  const [toSeconds, setToSeconds] = useState('');
  const [advanced, setAdvanced] = useState(false);

  const [tunings, setTunings] = useState<TuningSummary[]>([]);
  const [backend, setBackend] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<VideoInfo[]>([]);
  const [searching, setSearching] = useState(false);
  const [run, setRun] = useState<RunState>({ status: 'idle' });
  const [refreshing, setRefreshing] = useState(false);
  const requestToken = useRef(0);
  const searchToken = useRef(0);
  /** The request and video that produced the tab on screen, so it can be re-laid out. */
  const lastRequest = useRef<{ body: TabRequestBody; videoUrl: string } | null>(null);
  /** Layout options already applied, to avoid re-running the same layout. */
  const appliedLayout = useRef('');

  useEffect(() => {
    void api.tunings().then(setTunings).catch(() => setTunings([]));
    void api
      .health()
      .then((health) => setBackend(health.backend))
      .catch(() => setBackend(null));
  }, []);

  // Search suggestions, debounced.
  useEffect(() => {
    const text = query.trim();
    if (text.length < 3 || /^https?:\/\//.test(text)) {
      setSuggestions([]);
      return;
    }
    const token = ++searchToken.current;
    setSearching(true);
    const timer = setTimeout(() => {
      api
        .search(text)
        .then((results) => {
          if (token === searchToken.current) setSuggestions(results);
        })
        .catch(() => {
          if (token === searchToken.current) setSuggestions([]);
        })
        .finally(() => {
          if (token === searchToken.current) setSearching(false);
        });
    }, 450);
    return () => {
      clearTimeout(timer);
      setSearching(false);
    };
  }, [query]);

  const instrumentTunings = tunings.filter((tuning) => tuning.instrument === instrument);
  const busy = run.status === 'running' || refreshing;

  const startRun = async (body: TabRequestBody, mode: 'fresh' | 'refresh'): Promise<void> => {
    const token = ++requestToken.current;
    if (mode === 'fresh') {
      setRun({
        status: 'running',
        job: { id: '', status: 'queued', stage: 'queued', progress: 0, message: 'Starting…' },
      });
    } else {
      setRefreshing(true);
    }
    try {
      const { jobId } = await api.startTab(body);
      const result = await waitForJob(jobId, (job) => {
        if (mode === 'fresh' && token === requestToken.current) setRun({ status: 'running', job });
      });
      if (token !== requestToken.current) return;
      setRun({ status: 'done', result });
      lastRequest.current = { body, videoUrl: result.video.url };
      appliedLayout.current = layoutKeyOf(body.tuningId, body.maxFret);
    } catch (error) {
      if (token !== requestToken.current) return;
      lastRequest.current = null;
      setRun({ status: 'error', message: error instanceof Error ? error.message : String(error) });
    } finally {
      if (token === requestToken.current) setRefreshing(false);
    }
  };

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const text = query.trim();
    if (text.length < 2) return;

    setSuggestions([]);
    lastRequest.current = null;
    void startRun(
      {
        query: text,
        instrument,
        tuningId: tuningId || undefined,
        sensitivity,
        isolate,
        maxFret: maxFret ? Number(maxFret) : undefined,
        fromSeconds: fromSeconds ? Number(fromSeconds) : undefined,
        toSeconds: toSeconds ? Number(toSeconds) : undefined,
      },
      'fresh',
    );
  };

  // Changing the tuning or fret limit does not need a new transcription: the
  // server keeps the notes and only re-runs the layout, so refresh in place and
  // keep the current tab on screen while it happens. The video URL is resent
  // instead of the search text so the server does not search YouTube again.
  // `startRun` only touches refs and setters, which is why it can stay out of
  // the dependency list.
  useEffect(() => {
    const last = lastRequest.current;
    if (!last || last.body.instrument !== instrument) return;
    const next = layoutKeyOf(tuningId || undefined, maxFret ? Number(maxFret) : undefined);
    if (next === appliedLayout.current) return;

    const timer = setTimeout(() => {
      void startRun(
        {
          ...last.body,
          query: last.videoUrl,
          tuningId: tuningId || undefined,
          maxFret: maxFret ? Number(maxFret) : undefined,
        },
        'refresh',
      );
    }, 400);
    return () => clearTimeout(timer);
  }, [instrument, tuningId, maxFret]);

  return (
    <div className="app">
      <header className="masthead">
        <div>
          <h1>
            tab<span>-</span>finder
          </h1>
          <p>Bass and guitar tablature, transcribed from the actual audio.</p>
        </div>
        <span className="badge" title="TensorFlow.js backend used for transcription">
          {backend ? `tfjs ${backend}` : 'offline model'}
        </span>
      </header>

      <form className="search" onSubmit={submit}>
        <div className="search-row">
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Song title, or paste a YouTube link"
            autoFocus
            spellCheck={false}
            aria-label="Song title or YouTube link"
          />
          <button type="submit" disabled={busy || query.trim().length < 2}>
            {busy ? 'Working…' : 'Transcribe'}
          </button>
        </div>

        {(suggestions.length > 0 || searching) && (
          <ul className="suggestions">
            {searching && suggestions.length === 0 && <li className="muted">Searching YouTube…</li>}
            {suggestions.map((video) => (
              <li key={video.id}>
                <button
                  type="button"
                  onClick={() => {
                    setQuery(video.url);
                    setSuggestions([]);
                  }}
                >
                  <span className="suggestion-title">{video.title}</span>
                  <span className="muted">
                    {video.channel}
                    {video.durationSeconds ? ` · ${formatDuration(video.durationSeconds)}` : ''}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="controls">
          <div className="segmented" role="group" aria-label="Instrument">
            {(['bass', 'guitar'] as Instrument[]).map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={instrument === option}
                onClick={() => {
                  setInstrument(option);
                  setTuningId('');
                }}
              >
                {option === 'bass' ? 'Bass' : 'Guitar'}
              </button>
            ))}
          </div>
          <button type="button" className="ghost" onClick={() => setAdvanced((value) => !value)}>
            {advanced ? 'Hide options' : 'Options'}
          </button>
        </div>

        {advanced && (
          <div className="advanced">
            <label>
              <span>Tuning</span>
              <select value={tuningId} onChange={(event) => setTuningId(event.target.value)}>
                <option value="">Default</option>
                {instrumentTunings.map((tuning) => (
                  <option key={tuning.id} value={tuning.id}>
                    {tuning.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>Cleanliness</span>
              <select
                value={sensitivity}
                onChange={(event) => setSensitivity(event.target.value as Sensitivity)}
              >
                <option value="low">Low — keep everything</option>
                <option value="balanced">Balanced</option>
                <option value="high">High — only clear notes</option>
              </select>
            </label>
            <label>
              <span>Max fret</span>
              <input
                type="number"
                min={5}
                max={30}
                placeholder="auto"
                value={maxFret}
                onChange={(event) => setMaxFret(event.target.value)}
              />
            </label>
            <label>
              <span>From (s)</span>
              <input
                type="number"
                min={0}
                placeholder="0"
                value={fromSeconds}
                onChange={(event) => setFromSeconds(event.target.value)}
              />
            </label>
            <label>
              <span>To (s)</span>
              <input
                type="number"
                min={1}
                placeholder="end"
                value={toSeconds}
                onChange={(event) => setToSeconds(event.target.value)}
              />
            </label>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={isolate}
                onChange={(event) => setIsolate(event.target.checked)}
              />
              <span>Filter audio to the instrument range first</span>
            </label>
          </div>
        )}
      </form>

      {run.status === 'running' && (
        <section className="panel progress-panel" aria-live="polite">
          <div className="progress-head">
            <strong>{STAGE_LABELS[run.job.stage] ?? run.job.stage}</strong>
            <span className="muted">{run.job.message}</span>
          </div>
          <div className="progress">
            <div style={{ width: `${Math.round(run.job.progress * 100)}%` }} />
          </div>
        </section>
      )}

      {refreshing && (
        <section className="panel progress-panel" aria-live="polite">
          <div className="progress-head">
            <strong>Re-laying out</strong>
            <span className="muted">Reusing the cached transcription…</span>
          </div>
        </section>
      )}

      {run.status === 'error' && (
        <section className="panel error-panel" role="alert">
          <strong>That did not work</strong>
          <p>{run.message}</p>
        </section>
      )}

      {run.status === 'done' && <Result result={run.result} onUseTuning={setTuningId} />}

      <footer className="foot">
        <span>
          Transcribed locally with Spotify&apos;s Basic Pitch model. Tablature is a best guess — check it by
          ear before playing it on stage.
        </span>
      </footer>
    </div>
  );
}

function Result({
  result,
  onUseTuning,
}: {
  result: TabResult;
  onUseTuning: (tuningId: string) => void;
}): JSX.Element {
  return (
    <>
      <section className="panel song">
        <img src={result.video.thumbnail} alt="" className="thumb" />
        <div className="song-meta">
          <h2>{result.video.title}</h2>
          <p className="muted">
            {result.video.channel} ·{' '}
            <a href={result.video.url} target="_blank" rel="noreferrer">
              open on YouTube
            </a>
            {result.cached ? ' · reusing the cached transcription' : ''}
          </p>
          <ul className="stats">
            <li>{result.sheet.tuningLabel}</li>
            <li>
              {result.stats.notesKept}/{result.stats.notesDetected} notes kept
            </li>
            <li>{formatDuration(result.stats.audioSeconds)} analysed</li>
            <li>{(result.stats.transcriptionMs / 1000).toFixed(1)}s to transcribe</li>
            <li>{Math.round(result.stats.layoutMs ?? 0)} ms to lay out</li>
          </ul>
        </div>
      </section>

      {result.warnings.length > 0 && (
        <section className="panel warnings">
          {result.warnings.map((warning) => (
            <p key={warning}>{warning}</p>
          ))}
          {result.suggestion && (
            <button
              type="button"
              className="ghost fix"
              onClick={() => onUseTuning(result.suggestion?.tuningId ?? '')}
            >
              Use {result.suggestion.tuningLabel}
            </button>
          )}
        </section>
      )}

      <TabView result={result} />
      <Fretboard labels={result.sheet.labels} notes={result.notes} />
    </>
  );
}
