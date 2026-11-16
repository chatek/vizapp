import type { ReactNode } from 'react';
import type { TutorialKind } from '../lib/tutorial';

export interface RailEntry {
  id: string;
  title: string;
  blurb: string;
  kind: TutorialKind;
  kindLabel: string;
  active: boolean;
}

interface TutorialRailProps {
  id: string;
  entries: RailEntry[];
  open: boolean;
  onNavigate: (id: string) => void;
  children?: ReactNode;
}

/**
 * Contextual tutorial library for the /play surface. Always visible on wide
 * viewports; collapses behind the rail toggle on narrow ones (the parent owns
 * the open state and the toggle's aria-expanded/aria-controls).
 */
export default function TutorialRail({ id, entries, open, onNavigate, children }: TutorialRailProps) {
  return (
    <nav id={id} className={`rail${open ? ' rail-open' : ''}`} aria-label="Tutorial library">
      <ul className="nav-list">
        {entries.map((entry) => (
          <li key={entry.id}>
            <a
              className={entry.active ? 'nav-item nav-item-active' : 'nav-item'}
              href={`#/${entry.id}`}
              aria-current={entry.active ? 'page' : undefined}
              onClick={(event) => {
                event.preventDefault();
                onNavigate(entry.id);
              }}
            >
              <span className="nav-title">{entry.title}</span>
              <span className="nav-blurb">{entry.blurb}</span>
              <span className={`badge badge-${entry.kind}`}>{entry.kindLabel}</span>
            </a>
          </li>
        ))}
      </ul>
      {children}
    </nav>
  );
}
