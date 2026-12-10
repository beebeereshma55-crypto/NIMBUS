import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

const SOUND_STORAGE_KEY = 'nimbus.pref.soundEnabled';
const REDUCED_MOTION_STORAGE_KEY = 'nimbus.pref.reducedMotion';

export interface UserPreferencesValue {
  readonly soundEnabled: boolean;
  readonly setSoundEnabled: (enabled: boolean) => void;
  readonly toggleSound: () => void;
  readonly reducedMotion: boolean;
  readonly setReducedMotion: (reduced: boolean) => void;
  readonly toggleReducedMotion: () => void;
}

const PreferencesContext = createContext<UserPreferencesValue | null>(null);

function readInitialBoolean(key: string, fallback: boolean): boolean {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === 'true') return true;
    if (raw === 'false') return false;
  } catch {
    // Ignore storage unavailability in restricted contexts.
  }
  return fallback;
}

function getSystemReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function PreferencesProvider({ children }: { readonly children: ReactNode }) {
  const [soundEnabled, setSoundEnabledState] = useState<boolean>(() =>
    readInitialBoolean(SOUND_STORAGE_KEY, true),
  );
  const [reducedMotion, setReducedMotionState] = useState<boolean>(() =>
    readInitialBoolean(REDUCED_MOTION_STORAGE_KEY, getSystemReducedMotion()),
  );

  useEffect(() => {
    document.documentElement.classList.toggle('reduced-motion', reducedMotion);
  }, [reducedMotion]);

  const setSoundEnabled = (enabled: boolean): void => {
    setSoundEnabledState(enabled);
    try {
      window.localStorage.setItem(SOUND_STORAGE_KEY, String(enabled));
    } catch {
      // Ignore storage errors.
    }
  };

  const setReducedMotion = (reduced: boolean): void => {
    setReducedMotionState(reduced);
    try {
      window.localStorage.setItem(REDUCED_MOTION_STORAGE_KEY, String(reduced));
    } catch {
      // Ignore storage errors.
    }
  };

  const value = useMemo<UserPreferencesValue>(
    () => ({
      soundEnabled,
      setSoundEnabled,
      toggleSound: () => setSoundEnabled(!soundEnabled),
      reducedMotion,
      setReducedMotion,
      toggleReducedMotion: () => setReducedMotion(!reducedMotion),
    }),
    [soundEnabled, reducedMotion],
  );

  return <PreferencesContext.Provider value={value}>{children}</PreferencesContext.Provider>;
}

export function usePreferences(): UserPreferencesValue {
  const ctx = useContext(PreferencesContext);
  if (!ctx) {
    throw new Error('usePreferences must be used within PreferencesProvider');
  }
  return ctx;
}
