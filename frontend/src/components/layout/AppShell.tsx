import {
  Activity,
  Download,
  Layers,
  Menu,
  MonitorPlay,
  ShieldCheck,
  Sparkles,
  Swords,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, NavLink } from 'react-router-dom';
import { usePreferences } from '../../hooks/usePreferences';
import { Button } from '../ui/Button';
import { ConnectionStatus, type ConnectionHealthState } from '../ui/ConnectionStatus';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export interface AppShellProps {
  readonly connectionState?: ConnectionHealthState;
  readonly connectionDetail?: string;
  readonly children: ReactNode;
}

const NAV_ITEMS = [
  { to: '/', label: 'Overview', icon: Activity, end: true },
  { to: '/play', label: 'Player Arena', icon: Swords, end: false },
  { to: '/admin', label: 'Admin Console', icon: ShieldCheck, end: false },
  { to: '/questions', label: 'Question Packs', icon: Layers, end: false },
  { to: '/projector', label: 'Projector', icon: MonitorPlay, end: false },
] as const;

export function AppShell({
  connectionState,
  connectionDetail,
  children,
}: AppShellProps) {
  const { soundEnabled, toggleSound, reducedMotion, toggleReducedMotion } = usePreferences();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [browserOnline, setBrowserOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);

  useEffect(() => {
    const onOnline = () => setBrowserOnline(true);
    const onOffline = () => setBrowserOnline(false);
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
    };
  }, []);

  const effectiveConnectionState: ConnectionHealthState =
    connectionState ?? (browserOnline ? 'READY' : 'OFFLINE');

  const handleInstallClick = async () => {
    if (!installPrompt) return;
    await installPrompt.prompt();
    const result = await installPrompt.userChoice;
    if (result.outcome === 'accepted') {
      setInstallPrompt(null);
    }
  };

  return (
    <div className="min-h-screen flex flex-col">
      <header className="sticky top-0 z-40 border-b border-slate-800/80 bg-arena-bg/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-6">
            <Link to="/" className="flex items-center gap-2.5 group">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-cyan-400/20 to-amber-400/20 border border-cyan-400/40 text-sm font-black tracking-tighter text-cyan-300 shadow-[0_0_20px_-6px_rgba(34,211,238,0.6)]">
                N
              </span>
              <div className="leading-none">
                <span className="block text-sm font-bold tracking-wider text-white">NIMBUS</span>
                <span className="block text-[10px] font-medium uppercase tracking-widest text-slate-400">
                  Buildathon 2.0
                </span>
              </div>
            </Link>

            <nav aria-label="Primary navigation" className="hidden lg:flex items-center gap-1">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                return (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.end}
                    className={({ isActive }) =>
                      [
                        'inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium transition-colors',
                        isActive
                          ? 'bg-cyan-400/12 text-cyan-200 border border-cyan-400/30'
                          : 'text-slate-300 hover:text-white hover:bg-white/5 border border-transparent',
                      ].join(' ')
                    }
                  >
                    <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{item.label}</span>
                  </NavLink>
                );
              })}
            </nav>
          </div>

          <div className="flex items-center gap-2">
            <div className="hidden sm:block">
              <ConnectionStatus state={effectiveConnectionState} detail={connectionDetail} />
            </div>

            {installPrompt ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void handleInstallClick()}
                leftIcon={<Download className="h-3.5 w-3.5 text-cyan-300" />}
                aria-label="Install NIMBUS app"
              >
                <span className="hidden sm:inline">Install</span>
              </Button>
            ) : null}

            <button
              type="button"
              onClick={toggleSound}
              aria-pressed={soundEnabled}
              aria-label={soundEnabled ? 'Mute sound effects' : 'Enable sound effects'}
              title={soundEnabled ? 'Sound: On' : 'Sound: Off'}
              className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-lg border border-slate-700/80 bg-arena-surface px-2.5 text-slate-300 hover:border-slate-600 hover:text-white transition-colors cursor-pointer"
            >
              {soundEnabled ? (
                <Volume2 className="h-4 w-4 text-cyan-300" aria-hidden="true" />
              ) : (
                <VolumeX className="h-4 w-4 text-slate-500" aria-hidden="true" />
              )}
            </button>

            <button
              type="button"
              onClick={toggleReducedMotion}
              aria-pressed={reducedMotion}
              aria-label={reducedMotion ? 'Disable reduced motion' : 'Enable reduced motion'}
              title={reducedMotion ? 'Reduced motion: On' : 'Reduced motion: Off'}
              className={[
                'inline-flex min-h-9 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors cursor-pointer',
                reducedMotion
                  ? 'border-amber-500/40 bg-amber-500/15 text-amber-200'
                  : 'border-slate-700/80 bg-arena-surface text-slate-300 hover:border-slate-600 hover:text-white',
              ].join(' ')}
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden md:inline">{reducedMotion ? 'Low Motion' : 'Motion'}</span>
            </button>

            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              aria-expanded={mobileMenuOpen}
              aria-label="Toggle navigation menu"
              className="inline-flex lg:hidden min-h-9 min-w-9 items-center justify-center rounded-lg border border-slate-700/80 bg-arena-surface text-slate-200 hover:bg-slate-800 cursor-pointer"
            >
              {mobileMenuOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
            </button>
          </div>
        </div>

        {mobileMenuOpen ? (
          <nav
            aria-label="Mobile navigation"
            className="lg:hidden border-t border-slate-800/80 bg-arena-surface/95 px-4 py-3 flex flex-col gap-1.5"
          >
            <div className="mb-1 sm:hidden">
              <ConnectionStatus state={effectiveConnectionState} detail={connectionDetail} />
            </div>
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.end}
                  onClick={() => setMobileMenuOpen(false)}
                  className={({ isActive }) =>
                    [
                      'flex items-center gap-2.5 rounded-xl px-3.5 py-2.5 text-sm font-medium',
                      isActive
                        ? 'bg-cyan-400/15 text-cyan-200 border border-cyan-400/30'
                        : 'text-slate-300 hover:bg-white/5',
                    ].join(' ')
                  }
                >
                  <Icon className="h-4 w-4" aria-hidden="true" />
                  <span>{item.label}</span>
                </NavLink>
              );
            })}
          </nav>
        ) : null}
      </header>

      <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6 sm:py-8">
        {children}
      </main>

      <footer className="border-t border-slate-800/70 bg-arena-bg/70 py-4 px-4 sm:px-6">
        <div className="mx-auto flex max-w-7xl flex-col sm:flex-row items-center justify-between gap-2 text-xs text-slate-500">
          <span>NIMBUS Competition Platform • RGUKT Ongole Buildathon 2.0</span>
          <span className="font-mono">WS Protocol v1.0 • Static Shell PWA</span>
        </div>
      </footer>
    </div>
  );
}
