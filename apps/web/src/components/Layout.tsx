import { useState, type ReactNode } from 'react';
import { Link, NavLink } from 'react-router-dom';
import { APP_NAME, CONTACT_EMAIL } from '../config.js';

function BrandMark() {
  return (
    <svg width="20" height="20" viewBox="0 0 32 32" aria-hidden="true">
      <rect
        x="3"
        y="3"
        width="26"
        height="26"
        rx="3"
        fill="none"
        stroke="#0B6E5F"
        strokeWidth="2.5"
      />
      <path
        d="M11 12H20C21.6569 12 23 13.3431 23 15V17C23 18.6569 21.6569 20 20 20H11"
        fill="none"
        stroke="#0B6E5F"
        strokeWidth="2.5"
      />
      <path d="M14 16.5L10.2 20L14 23.5" fill="none" stroke="#0B6E5F" strokeWidth="2.5" />
    </svg>
  );
}

export function PublicLayout({ children }: { children: ReactNode }) {
  return (
    <div className="public-shell">
      <header className="public-header">
        <Link to="/" className="brand-link">
          <BrandMark />
          <span>{APP_NAME}</span>
        </Link>
        <nav className="nav-links" aria-label="Public navigation">
          <Link to="/docs">Docs</Link>
          <Link to="/login">Log in</Link>
          <Link to="/signup" className="btn btn-primary btn-sm">
            Create account
          </Link>
        </nav>
      </header>
      <main>{children}</main>
      <footer className="public-footer">
        <Link to="/docs">Docs</Link>
        <Link to="/privacy">Privacy</Link>
        <Link to="/terms">Terms</Link>
        <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>
      </footer>
    </div>
  );
}

export function AppLayout({
  appId,
  appName,
  children,
}: {
  appId?: string;
  appName?: string;
  children: ReactNode;
}) {
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <div>
      <div className="mobile-menu-bar">
        <Link to="/app" className="brand-link">
          <BrandMark />
          <span>{APP_NAME}</span>
        </Link>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => setMenuOpen((v) => !v)}
          aria-expanded={menuOpen}
        >
          {menuOpen ? 'Close menu' : 'Menu'}
        </button>
      </div>

      <div className="app-shell">
        <aside className={`app-sidebar ${menuOpen ? 'open' : ''}`}>
          <div>
            <Link to="/app" className="brand-link">
              <BrandMark />
              <span>{APP_NAME}</span>
            </Link>
            {appName && (
              <div style={{ marginTop: '12px', fontSize: '14px', fontWeight: 600 }}>{appName}</div>
            )}
          </div>

          {appId ? (
            <nav className="app-nav" aria-label="Application navigation">
              <NavLink to={`/app/${appId}`} end onClick={() => setMenuOpen(false)}>
                Overview
              </NavLink>
              <NavLink to={`/app/${appId}/endpoints`} onClick={() => setMenuOpen(false)}>
                Endpoints
              </NavLink>
              <NavLink to={`/app/${appId}/events`} onClick={() => setMenuOpen(false)}>
                Events
              </NavLink>
              <NavLink to={`/app/${appId}/deliveries`} onClick={() => setMenuOpen(false)}>
                Deliveries
              </NavLink>
              <NavLink to={`/app/${appId}/keys`} onClick={() => setMenuOpen(false)}>
                API keys
              </NavLink>
              <NavLink to={`/app/${appId}/settings`} onClick={() => setMenuOpen(false)}>
                Settings
              </NavLink>
            </nav>
          ) : (
            <nav className="app-nav" aria-label="Workspace navigation">
              <NavLink to="/app" end onClick={() => setMenuOpen(false)}>
                Applications
              </NavLink>
            </nav>
          )}

          <nav className="app-nav" style={{ marginTop: 'auto' }} aria-label="Account navigation">
            <NavLink to="/app" end onClick={() => setMenuOpen(false)}>
              All applications
            </NavLink>
            <NavLink to="/docs" onClick={() => setMenuOpen(false)}>
              Docs
            </NavLink>
            <NavLink to="/account" onClick={() => setMenuOpen(false)}>
              Account
            </NavLink>
          </nav>
        </aside>

        <main className="app-main">{children}</main>
      </div>
    </div>
  );
}
