import { useEffect, useState, type ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { NimbusApiClient } from '../../lib/api-client';
import {
  clearAdminToken,
  getAdminPrincipal,
  getAdminToken,
  saveAdminPrincipal,
  verifyAdminSessionOnce,
} from '../../lib/admin-session';

export function RequireAdmin({ children }: { children: ReactNode }) {
  const cachedPrincipal = getAdminPrincipal();
  const [status, setStatus] = useState<'checking' | 'allowed' | 'denied'>(() =>
    cachedPrincipal ? 'allowed' : 'checking',
  );
  const location = useLocation();

  useEffect(() => {
    let cancelled = false;
    const api = new NimbusApiClient({ getAccessToken: () => getAdminToken() });
    void verifyAdminSessionOnce(() => api.adminMe().then((res) => res.admin))
      .then((principal) => {
        if (!cancelled) {
          saveAdminPrincipal(principal);
          setStatus('allowed');
        }
      })
      .catch(() => {
        clearAdminToken();
        if (!cancelled) setStatus('denied');
      });

    return () => {
      cancelled = true;
    };
  }, [location.pathname]);

  if (status === 'checking') {
    return (
      <div className="min-h-screen bg-[#070b16] p-8 text-center text-sm text-slate-400">
        Verifying administrator access…
      </div>
    );
  }
  if (status === 'denied') {
    return <Navigate to="/admin/login" replace state={{ from: location }} />;
  }
  return <>{children}</>;
}
