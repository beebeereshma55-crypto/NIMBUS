import {
  Download,
  Menu,
  Sparkles,
  Volume2,
  VolumeX,
  WifiOff,
  X,
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, NavLink } from 'react-router-dom';
import { usePreferences } from '../../hooks/usePreferences';
import { Button } from '../ui/Button';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export interface AppShellProps {
  readonly children: ReactNode;
}

const NAV_ITEMS = [
  { to: '/', label: 'Overview', end: true },
  { to: '/play', label: 'Student Arena', end: false },
  { to: '/admin', label: 'Admin Console', end: false },
  { to: '/projector', label: 'Projector', end: false },
] as const;

export function AppShell({ children }: AppShellProps) {
  const { soundEnabled, toggleSound, reducedMotion, toggleReducedMotion } = usePreferences();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );
  const [isStandalone, setIsStandalone] = useState<boolean>(() =>
    typeof window !== 'undefined'
      ? window.matchMedia?.('(display-mode: standalone)').matches ?? false
      : false,
  );

  useEffect(() => {
    const onInstall = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setInstallPrompt(null);
      setIsStandalone(true);
    };
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);

    window.addEventListener('beforeinstallprompt', onInstall);
    window.addEventListener('appinstalled', onInstalled);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    return () => {
      window.removeEventListener('beforeinstallprompt', onInstall);
      window.removeEventListener('appinstalled', onInstalled);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const installPwa = async () => {
    if (!installPrompt) return;
    await installPrompt.prompt();
    const choice = await installPrompt.userChoice;
    if (choice.outcome === 'accepted') {
      setInstallPrompt(null);
      setIsStandalone(true);
    }
  };

  return (
    <div className="flex min-h-screen flex-col">
      {/* Clean 3-Zone Top Bar: Brand — Single-Line Nav Links — Primary CTA */}
      <header className="sticky top-0 z-40 border-b border-slate-800/80 bg-[#050814]/92 backdrop-blur-xl">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-6 px-4 py-3.5 sm:px-6">
          <Link
            to="/"
            className="flex shrink-0 items-center gap-2.5 whitespace-nowrap transition-opacity hover:opacity-90"
          >
            <span className="grid h-8 w-8 place-items-center rounded-xl bg-gradient-to-br from-cyan-300 via-sky-500 to-indigo-500 font-display text-sm font-black text-slate-950 shadow-[0_0_20px_rgba(34,211,238,0.3)]">
              N
            </span>
            <span className="font-display text-lg font-black tracking-[0.16em] text-white">
              NIMBUS
            </span>
          </Link>

          <nav aria-label="Primary navigation" className="hidden items-center gap-7 lg:flex">
            {NAV_ITEMS.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) =>
                  [
                    'shrink-0 whitespace-nowrap text-sm font-medium transition-colors',
                    isActive
                      ? 'text-cyan-300 underline decoration-cyan-400/75 decoration-2 underline-offset-8'
                      : 'text-slate-300 hover:text-white',
                  ].join(' ')
                }
              >
                {item.label}
              </NavLink>
            ))}
          </nav>

          <div className="flex shrink-0 items-center gap-2.5">
            {installPrompt && !isStandalone && (
              <button
                type="button"
                onClick={() => void installPwa()}
                className="hidden min-h-9 items-center gap-1.5 rounded-xl border border-cyan-400/40 bg-cyan-400/10 px-3 text-xs font-semibold text-cyan-200 transition-colors hover:bg-cyan-400/20 md:inline-flex"
              >
                <Download className="h-3.5 w-3.5" />
                Install App
              </button>
            )}
            <Link to="/play" className="hidden sm:inline-flex">
              <Button size="sm">Join Match</Button>
            </Link>
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              aria-expanded={mobileMenuOpen}
              aria-label="Toggle navigation menu"
              className="grid h-10 w-10 place-items-center rounded-xl border border-slate-700/80 bg-arena-elevated text-slate-200 lg:hidden"
            >
              {mobileMenuOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
            </button>
          </div>
        </div>

        {/* Live Offline Connectivity Notice */}
        {!isOnline && (
          <div
            role="status"
            className="border-t border-amber-400/35 bg-amber-500/12 px-4 py-2 text-center text-xs font-medium text-amber-100"
          >
            <span className="inline-flex items-center gap-2">
              <WifiOff className="h-3.5 w-3.5 shrink-0 text-amber-300" />
              You appear to be offline. Live competition state will automatically resynchronize when
              network connectivity returns.
            </span>
          </div>
        )}

        {mobileMenuOpen && (
          <nav
            aria-label="Mobile navigation"
            className="flex flex-col gap-1 border-t border-slate-800 bg-[#080d1d] px-4 py-3 lg:hidden"
          >
            {NAV_ITEMS.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                onClick={() => setMobileMenuOpen(false)}
                className={({ isActive }) =>
                  [
                    'rounded-xl px-3.5 py-3 text-sm font-semibold',
                    isActive ? 'bg-cyan-400/12 text-cyan-200' : 'text-slate-300 hover:bg-white/5',
                  ].join(' ')
                }
              >
                {item.label}
              </NavLink>
            ))}
            <div className="mt-2 flex flex-wrap gap-2 border-t border-slate-800 pt-3">
              <button
                type="button"
                onClick={toggleSound}
                aria-pressed={soundEnabled}
                className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-slate-700/80 px-3 text-xs font-medium text-slate-200"
              >
                {soundEnabled ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
                {soundEnabled ? 'Sound On' : 'Sound Muted'}
              </button>
              <button
                type="button"
                onClick={toggleReducedMotion}
                aria-pressed={reducedMotion}
                className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-slate-700/80 px-3 text-xs font-medium text-slate-200"
              >
                <Sparkles className="h-3.5 w-3.5" />
                {reducedMotion ? 'Reduced Motion On' : 'Standard Motion'}
              </button>
              {installPrompt && !isStandalone ? (
                <button
                  type="button"
                  onClick={() => void installPwa()}
                  className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-cyan-400/40 bg-cyan-400/10 px-3 text-xs font-semibold text-cyan-200"
                >
                  <Download className="h-3.5 w-3.5" />
                  Install App
                </button>
              ) : null}
            </div>
          </nav>
        )}
      </header>

      <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6 sm:py-9">{children}</main>

      {/* Structured Multi-Column Arena Footer */}
      <footer className="border-t border-slate-800/80 bg-[#050814]/95 px-4 pt-10 pb-8 sm:px-6">
        <div className="mx-auto max-w-7xl">
          <div className="grid gap-8 sm:grid-cols-2 lg:grid-cols-4">
            {/* Column 1: Brand & Platform Identity */}
            <div className="space-y-3">
              <div className="flex items-center gap-2.5">
                <span className="grid h-7 w-7 place-items-center rounded-lg bg-gradient-to-br from-cyan-300 via-sky-500 to-indigo-500 font-display text-xs font-black text-slate-950">
                  N
                </span>
                <span className="font-display text-base font-black tracking-[0.16em] text-white">
                  NIMBUS
                </span>
              </div>
              <p className="text-xs leading-relaxed text-slate-400">
                Real-time campus competition platform for synchronized Live Quiz rounds and
                head-to-head Tug of War team battles with server-authoritative timing and scoring.
              </p>
            </div>

            {/* Column 2: Participant Entry */}
            <div className="space-y-2.5">
              <p className="text-[11px] font-semibold tracking-[0.14em] text-slate-300 uppercase">
                Competition Arena
              </p>
              <ul className="space-y-2 text-xs text-slate-400">
                <li>
                  <Link to="/play?entry=arena" className="transition-colors hover:text-cyan-300">
                    Join Live Quiz
                  </Link>
                </li>
                <li>
                  <Link to="/play?entry=team" className="transition-colors hover:text-amber-300">
                    Join Tug of War Team
                  </Link>
                </li>
                <li>
                  <Link to="/projector" className="transition-colors hover:text-white">
                    Auditorium Projector Display
                  </Link>
                </li>
              </ul>
            </div>

            {/* Column 3: Host & Operations */}
            <div className="space-y-2.5">
              <p className="text-[11px] font-semibold tracking-[0.14em] text-slate-300 uppercase">
                Host Operations
              </p>
              <ul className="space-y-2 text-xs text-slate-400">
                <li>
                  <Link to="/admin" className="transition-colors hover:text-white">
                    Admin Command Center
                  </Link>
                </li>
                <li>
                  <Link to="/admin/questions" className="transition-colors hover:text-white">
                    Question Bank Studio
                  </Link>
                </li>
                <li>
                  <Link to="/admin/login" className="transition-colors hover:text-white">
                    Administrator Sign In
                  </Link>
                </li>
              </ul>
            </div>

            {/* Column 4: Device & Accessibility Controls */}
            <div className="space-y-3">
              <p className="text-[11px] font-semibold tracking-[0.14em] text-slate-300 uppercase">
                Device &amp; Preferences
              </p>
              <div className="flex flex-wrap gap-2">
                {installPrompt && !isStandalone && (
                  <button
                    type="button"
                    onClick={() => void installPwa()}
                    className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-cyan-400/35 bg-cyan-400/10 px-3 text-xs font-semibold text-cyan-200 transition-colors hover:bg-cyan-400/20"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Install App
                  </button>
                )}
                <button
                  type="button"
                  onClick={toggleSound}
                  aria-pressed={soundEnabled}
                  aria-label={soundEnabled ? 'Mute sound effects' : 'Enable sound effects'}
                  className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-800 bg-arena-surface px-3 text-xs font-medium text-slate-300 transition-colors hover:border-slate-700 hover:text-white"
                >
                  {soundEnabled ? (
                    <Volume2 className="h-3.5 w-3.5 text-cyan-300" />
                  ) : (
                    <VolumeX className="h-3.5 w-3.5 text-slate-500" />
                  )}
                  <span>{soundEnabled ? 'Sound On' : 'Muted'}</span>
                </button>
                <button
                  type="button"
                  onClick={toggleReducedMotion}
                  aria-pressed={reducedMotion}
                  aria-label={reducedMotion ? 'Enable standard motion' : 'Enable reduced motion'}
                  className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-800 bg-arena-surface px-3 text-xs font-medium text-slate-300 transition-colors hover:border-slate-700 hover:text-white"
                >
                  <Sparkles
                    className={`h-3.5 w-3.5 ${reducedMotion ? 'text-amber-300' : 'text-slate-400'}`}
                  />
                  <span>{reducedMotion ? 'Reduced Motion' : 'Full Motion'}</span>
                </button>
              </div>
              <p className="text-[11px] text-slate-500">
                {isStandalone
                  ? 'Installed as a Progressive Web App.'
                  : 'Installable PWA — add to your home screen for full-screen arena play.'}
              </p>
            </div>
          </div>

          <div className="mt-8 flex flex-col items-start justify-between gap-2 border-t border-slate-800/80 pt-5 text-[11px] text-slate-500 sm:flex-row sm:items-center">
            <p>© {new Date().getFullYear()} NIMBUS Competition Platform. Built for campus live events.</p>
            <p>Live Quiz · Tug of War · Authoritative Real-Time Engine</p>
          </div>
        </div>
      </footer>
    </div>
  );
}
