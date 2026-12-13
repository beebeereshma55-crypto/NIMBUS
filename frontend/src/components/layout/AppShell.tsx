import { Download, Menu, Sparkles, Volume2, VolumeX, X } from 'lucide-react';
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

  useEffect(() => {
    const onInstall = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    window.addEventListener('beforeinstallprompt', onInstall);
    return () => window.removeEventListener('beforeinstallprompt', onInstall);
  }, []);

  const installPwa = async () => {
    if (!installPrompt) return;
    await installPrompt.prompt();
    const choice = await installPrompt.userChoice;
    if (choice.outcome === 'accepted') setInstallPrompt(null);
  };

  return (
    <div className="flex min-h-screen flex-col">
      {/* Clean 3-Zone Top Bar Contract: Brand — Single-Line Nav Links — 1 Primary Action */}
      <header className="sticky top-0 z-40 border-b border-slate-800/80 bg-[#050814]/90 backdrop-blur-xl">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-8 px-4 py-3.5 sm:px-6">
          <Link
            to="/"
            className="font-display text-lg font-black tracking-[0.16em] text-white whitespace-nowrap shrink-0 transition-colors hover:text-cyan-200"
          >
            NIMBUS
          </Link>

          <nav aria-label="Primary navigation" className="hidden items-center gap-7 lg:flex">
            {NAV_ITEMS.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) =>
                  [
                    'whitespace-nowrap shrink-0 text-sm font-medium transition-colors',
                    isActive
                      ? 'text-cyan-300 underline decoration-cyan-400/70 decoration-2 underline-offset-8'
                      : 'text-slate-300 hover:text-white',
                  ].join(' ')
                }
              >
                {item.label}
              </NavLink>
            ))}
          </nav>

          <div className="flex items-center gap-3 shrink-0">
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
              {installPrompt ? (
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

      <footer className="border-t border-slate-800/80 bg-[#050814]/85 px-4 py-5 sm:px-6">
        <div className="mx-auto flex max-w-7xl flex-col items-start justify-between gap-4 sm:flex-row sm:items-center">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
            <span className="font-semibold text-slate-300">NIMBUS</span>
            <span aria-hidden="true">·</span>
            <span>RGUKT Ongole Buildathon 2.0</span>
            <span aria-hidden="true">·</span>
            <span>Live Quiz &amp; Tug of War</span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {installPrompt ? (
              <button
                type="button"
                onClick={() => void installPwa()}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-cyan-400/35 bg-cyan-400/10 px-3 text-xs font-semibold text-cyan-200 transition-colors hover:bg-cyan-400/20"
              >
                <Download className="h-3.5 w-3.5" />
                Install App
              </button>
            ) : null}
            <button
              type="button"
              onClick={toggleSound}
              aria-pressed={soundEnabled}
              aria-label={soundEnabled ? 'Mute sound effects' : 'Enable sound effects'}
              className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-800 bg-arena-surface px-3 text-xs font-medium text-slate-300 transition-colors hover:border-slate-700 hover:text-white"
            >
              {soundEnabled ? <Volume2 className="h-3.5 w-3.5 text-cyan-300" /> : <VolumeX className="h-3.5 w-3.5 text-slate-500" />}
              <span>{soundEnabled ? 'Sound On' : 'Muted'}</span>
            </button>
            <button
              type="button"
              onClick={toggleReducedMotion}
              aria-pressed={reducedMotion}
              aria-label={reducedMotion ? 'Enable standard motion' : 'Enable reduced motion'}
              className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-800 bg-arena-surface px-3 text-xs font-medium text-slate-300 transition-colors hover:border-slate-700 hover:text-white"
            >
              <Sparkles className={`h-3.5 w-3.5 ${reducedMotion ? 'text-amber-300' : 'text-slate-400'}`} />
              <span>{reducedMotion ? 'Reduced Motion' : 'Full Motion'}</span>
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
