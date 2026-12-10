import { useEffect, useState, type ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { NimbusApiClient } from '../../lib/api-client';
import { clearAdminToken, getAdminToken } from '../../lib/admin-session';

export function RequireAdmin({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<'checking' | 'allowed' | 'denied'>('checking');
  const location = useLocation();

  useEffect(() => {
    let cancelled = false;
    const token = getAdminToken();
    if (!token) {
      setStatus('denied');
      return () => { cancelled = true; };
    }

    const api = new NimbusApiClient({ getAccessToken: () => token });
    void api.listMatches().then(() => {
      if (!cancelled) setStatus('allowed');
    }).catch(() => {
      clearAdminToken();
      if (!cancelled) setStatus('denied');
    });

    return () => { cancelled = true; };
  }, []);

  if (status === 'checking') {
    return <div className="min-h-screen bg-[#070b16] p-8 text-center text-sm text-slate-400">Verifying administrator access…</div>;
  }
  if (status === 'denied') return <Navigate to="/admin" replace state={{ from: location }} />;
  return <>{children}</>;
}
