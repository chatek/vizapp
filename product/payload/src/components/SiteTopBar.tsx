import { useEffect, useState } from 'react';
import { applyTheme, persistTheme, type UiTheme } from '../lib/ui-theme';
import { loadPortalUser, portalSignOut, type PortalAuthUser } from '../lib/portal-auth';

interface SiteTopBarProps {
  theme: UiTheme;
  onToggleTheme: () => void;
}

export default function SiteTopBar({ theme, onToggleTheme }: SiteTopBarProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [user, setUser] = useState<PortalAuthUser | null | undefined>(undefined);
  const [signingOut, setSigningOut] = useState(false);
  const nextTheme = theme === 'dark' ? 'light' : 'dark';
  const signedIn = user !== undefined && user !== null;
  const isCurator = user?.groups.includes('vcc.curators') || user?.groups.includes('vcc-registry-admin') || false;

  useEffect(() => {
    let alive = true;
    const refresh = () => {
      if (alive) setUser(loadPortalUser());
    };
    refresh();
    window.addEventListener('storage', refresh);
    return () => {
      alive = false;
      window.removeEventListener('storage', refresh);
    };
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [menuOpen]);

  const primary = [
    { label: 'Gallery', href: '/' },
    { label: 'Play', href: '/play/', active: true },
    { label: 'Dashboard', href: '/app' },
    { label: 'Create', href: '/app/submit' },
    ...(signedIn && isCurator
      ? [{ label: 'Curator queue', href: '/app/admin/queue' }]
      : []),
  ];

  const handleSignOut = async () => {
    setSigningOut(true);
    setMenuOpen(false);
    try {
      await portalSignOut();
    } finally {
      setUser(null);
      setSigningOut(false);
    }
  };

  const authControl = user === undefined ? (
    <span className="topbar-link" aria-live="polite">
      Checking sign-in…
    </span>
  ) : signedIn ? (
    <>
      <span className="topbar-link topbar-userchip" title={user.sub}>
        {user.name}
      </span>
      <button
        type="button"
        className="topbar-link topbar-signout"
        onClick={() => void handleSignOut()}
        disabled={signingOut}
      >
        {signingOut ? 'Signing out…' : 'Sign out'}
      </button>
    </>
  ) : (
    <a className="topbar-link" href="/app">
      Sign in
    </a>
  );

  return (
    <nav className={`topbar${menuOpen ? ' topbar-open' : ''}`} aria-label="Product">
      <a className="topbar-brand" href="/">
        VizMaster
      </a>

      <div className="topbar-nav" id="site-nav-links">
        {primary.map((link) => (
          <a
            key={link.href}
            className={link.active ? 'topbar-link topbar-link-active' : 'topbar-link'}
            href={link.href}
            aria-current={link.active ? 'page' : undefined}
          >
            {link.label}
          </a>
        ))}
        <a className="topbar-link" href="/app/access-request">
          Request Invite-code
        </a>
        {authControl}
      </div>

      <div className="topbar-actions">
        <button
          type="button"
          className="topbar-toggle"
          aria-expanded={menuOpen}
          aria-controls="site-nav-links"
          aria-label={menuOpen ? 'Close menu' : 'Open menu'}
          onClick={() => setMenuOpen((open) => !open)}
        >
          {menuOpen ? '✕' : '☰'}
        </button>
        <button
          type="button"
          className="topbar-theme"
          onClick={() => {
            const next: UiTheme = theme === 'dark' ? 'light' : 'dark';
            applyTheme(next);
            persistTheme(next);
            onToggleTheme();
          }}
          aria-label={`Switch to ${nextTheme} mode`}
          title={`Switch to ${nextTheme} mode`}
        >
          {theme === 'dark' ? '☀' : '☾'}
        </button>
      </div>
    </nav>
  );
}
