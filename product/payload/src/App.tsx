import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ComponentType } from 'react';

import ShareButton from './components/ShareButton';
import SiteTopBar from './components/SiteTopBar';
import TutorialRail, { type RailEntry } from './components/TutorialRail';
import { applyTheme, persistTheme, type UiTheme } from './lib/ui-theme';
import { validateVizParams } from './lib/viz-share';
import { isTutorialModule } from './lib/tutorial';
import type { TutorialInitial, TutorialKind, TutorialMeta, TutorialModule } from './lib/tutorial';

/**
 * The shell owns navigation only. Tutorials are discovered from the file
 * system, so `npm run dev` picks up a tutorial the moment one is written into
 * `src/tutorials/` — including files produced by the OMP tools in
 * `src/tools/math-renderer.ts`.
 */
const discovered = import.meta.glob<unknown>(['./tutorials/*.tsx', './lessons/*.tsx'], { eager: true });

interface CatalogEntry {
  path: string;
  meta: TutorialMeta;
  Component: ComponentType<{ initial?: TutorialInitial }>;
}

const KIND_LABEL: Record<TutorialKind, string> = {
  elucim: 'Elucim 2D',
  vectorplay: 'VectorPlay 3D',
  three: 'Three.js 3D',
};

const catalog: CatalogEntry[] = Object.entries(discovered)
  .filter((entry): entry is [string, TutorialModule] => isTutorialModule(entry[1]))
  .map(([path, mod]) => ({ path, meta: mod.tutorial, Component: mod.default }))
  .sort((a, b) => (a.meta.order ?? 50) - (b.meta.order ?? 50) || a.meta.title.localeCompare(b.meta.title));

/** Reads `#/<id>[?preview-query]` and keeps React in sync with the address bar. */
function useHashRoute(fallbackId: string): [string, (id: string) => void, URLSearchParams] {
  const read = useCallback((): { id: string; query: URLSearchParams } => {
    const raw = window.location.hash.replace(/^#\/?/, '');
    const [encodedPath = '', encodedQuery = ''] = raw.split('?');
    const id = decodeURIComponent(encodedPath);
    return {
      id: id.length > 0 ? id : fallbackId,
      query: new URLSearchParams(encodedQuery),
    };
  }, [fallbackId]);

  const [state, setState] = useState(read);

  useEffect(() => {
    const onHashChange = () => setState(read());
    window.addEventListener('hashchange', onHashChange);
    // Normalize the URL on first paint so a reload lands on the same tutorial.
    if (window.location.hash.replace(/^#\/?/, '') === '' && fallbackId !== '') {
      window.history.replaceState(null, '', `#/${fallbackId}`);
    }
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [read, fallbackId]);

  const navigate = useCallback((id: string) => {
    window.location.hash = `#/${id}`;
  }, []);

  return [state.id, navigate, state.query];
}

type Theme = UiTheme;

/**
 * The pre-paint script in index.html has already put the resolved theme on
 * <html data-theme>, so the first render agrees with what the browser painted.
 * Other tabs stay in sync through the `storage` event on vm-theme.
 */
function useTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>(() =>
    document.documentElement.dataset.theme === 'light' ? 'light' : 'dark',
  );

  useEffect(() => {
    applyTheme(theme);
    persistTheme(theme);
  }, [theme]);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === 'vm-theme' && (event.newValue === 'light' || event.newValue === 'dark')) {
        setTheme(event.newValue);
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  return [theme, () => setTheme((current) => (current === 'dark' ? 'light' : 'dark'))];
}

/** Reads only renderer inputs from a preview query; never submission metadata. */
function parseTutorialInitial(tutorialId: string, query: URLSearchParams): TutorialInitial | undefined {
  if (query.get('preview') !== '1') return undefined;
  const rawParams = query.get('p');
  if (rawParams === null) return undefined;

  let params: unknown;
  try {
    params = JSON.parse(rawParams);
  } catch {
    return undefined;
  }
  if (typeof params !== 'object' || params === null || Array.isArray(params)) return undefined;

  const rawFrame = query.get('f');
  const frame = rawFrame === null ? undefined : Number(rawFrame);
  if (frame !== undefined && (!Number.isSafeInteger(frame) || frame < 0)) return undefined;

  const initial: TutorialInitial = {
    params: params as Record<string, string | number | boolean>,
    ...(frame === undefined ? {} : { frame }),
  };
  return validateVizParams(tutorialId, initial.params).ok ? initial : undefined;
}

export default function App() {
  const ids = useMemo(() => catalog.map((entry) => entry.meta.id), []);
  const [route, navigate, query] = useHashRoute(ids[0] ?? '');
  const [theme, toggleTheme] = useTheme();
  const [railOpen, setRailOpen] = useState(false);

  const active = catalog.find((entry) => entry.meta.id === route) ?? catalog[0];
  const preview = query.get('preview') === '1';
  const initial = useMemo(
    () => (active ? parseTutorialInitial(active.meta.id, query) : undefined),
    [active, query],
  );

  const railEntries: RailEntry[] = catalog.map((entry) => ({
    id: entry.meta.id,
    title: entry.meta.title,
    blurb: entry.meta.blurb,
    kind: entry.meta.kind,
    kindLabel: KIND_LABEL[entry.meta.kind],
    active: entry.meta.id === active?.meta.id,
  }));

  if (!catalog.length) {
    return (
      <>
        <SiteTopBar theme={theme} onToggleTheme={toggleTheme} />
        <main className="main">
          <p className="empty">No tutorials found in <code>src/tutorials/</code>.</p>
        </main>
      </>
    );
  }

  if (!active) {
    return (
      <>
        <SiteTopBar theme={theme} onToggleTheme={toggleTheme} />
        <main className="main">
          <p className="empty">
            No tutorial matches <code>#{route}</code>.{' '}
            <button type="button" className="link" onClick={() => navigate(catalog[0]!.meta.id)}>
              Open {catalog[0]!.meta.title}
            </button>
          </p>
        </main>
      </>
    );
  }

  return (
    <div className="app">
      <SiteTopBar theme={theme} onToggleTheme={toggleTheme} />
      <div className="play-subhead">
        <button
          type="button"
          className="rail-toggle"
          aria-expanded={railOpen}
          aria-controls="tutorial-rail"
          onClick={() => setRailOpen((open) => !open)}
        >
          Tutorial library {railOpen ? '▴' : '▾'}
        </button>
        <span className="crumb" aria-current="page">
          {active.meta.title}
        </span>
      </div>
      <div className="play-shell">
        <TutorialRail id="tutorial-rail" entries={railEntries} open={railOpen} onNavigate={navigate}>
          <footer className="sidebar-foot">
            <p>
              Frames advance with the <strong>Player</strong> controls. Press <kbd>Space</kbd> to play or pause,{' '}
              <kbd>←</kbd>/<kbd>→</kbd> to step a frame, <kbd>Shift</kbd>+<kbd>←</kbd>/<kbd>→</kbd> for ten, and{' '}
              <kbd>Home</kbd>/<kbd>End</kbd> to jump.
            </p>
            <p className="ecosystem">
              Part of <a href="https://vclawhub.com/#join">VClaw Networks</a>
            </p>
          </footer>
        </TutorialRail>
        <main className="main">
          <TutorialHost key={active.meta.id} entry={active} initial={initial} preview={preview} />
        </main>
      </div>
    </div>
  );
}

/** Header plus the tutorial itself, remounted per tutorial id. */
function TutorialHost({
  entry,
  initial,
  preview,
}: {
  entry: CatalogEntry;
  initial?: TutorialInitial;
  preview?: boolean;
}) {
  const { Component, meta } = entry;
  return (
    <>
      <header className="tutorial-head">
        <h2>{meta.title}</h2>
        <span className={`badge badge-${meta.kind}`}>{KIND_LABEL[meta.kind]}</span>
        {meta.generatedBy !== undefined && <span className="badge badge-generated">generated by {meta.generatedBy}</span>}
        {!preview && (
          <ShareButton
            vizId={meta.id}
            kind={meta.kind}
            generatedBy={meta.generatedBy}
            suggestedTitle={meta.title}
            suggestedBlurb={meta.blurb}
          />
        )}
        <p>{meta.blurb}</p>
      </header>
      {/* capturePoster looks this element up by id; it must wrap only the scene. */}
      <div id="viz-scene-host" className="viz-scene-host">
        <Component initial={initial} />
      </div>
    </>
  );
}
