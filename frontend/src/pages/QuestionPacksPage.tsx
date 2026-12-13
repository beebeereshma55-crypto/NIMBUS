import { ArrowLeft, LogOut, ShieldCheck } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { QuestionBankWorkspace } from '../components/admin/QuestionBankWorkspace';
import { AppShell } from '../components/layout/AppShell';
import { Button } from '../components/ui/Button';
import { StatusBadge } from '../components/ui/StatusBadge';
import {
  clearAdminToken,
  getAdminPrincipal,
  getAdminToken,
} from '../lib/admin-session';
import { NimbusApiClient } from '../lib/api-client';

export function QuestionPacksPage() {
  const navigate = useNavigate();
  const principal = getAdminPrincipal();

  async function handleSignOut(): Promise<void> {
    const api = new NimbusApiClient({ getAccessToken: () => getAdminToken() });
    await api.adminLogout().catch(() => {});
    clearAdminToken();
    navigate('/admin/login', { replace: true });
  }

  return (
    <AppShell>
      <div className="mx-auto max-w-7xl">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <Link
            to="/admin"
            className="inline-flex items-center gap-2 text-xs font-medium text-slate-400 transition-colors hover:text-cyan-200"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to Admin Console
          </Link>

          <div className="flex flex-wrap items-center gap-2.5">
            {principal && (
              <StatusBadge
                label={`${principal.adminId} · ${principal.role}`}
                tone="emerald"
              />
            )}
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void handleSignOut()}
              leftIcon={<LogOut className="h-3.5 w-3.5" />}
            >
              Sign Out
            </Button>
          </div>
        </div>

        <div className="mb-7">
          <p className="flex items-center gap-1.5 text-xs font-semibold text-cyan-300">
            <ShieldCheck className="h-3.5 w-3.5" />
            Content Studio
          </p>
          <h1 className="mt-1.5 font-display text-3xl font-extrabold tracking-tight text-white sm:text-4xl">
            Question Bank
          </h1>
          <p className="mt-2 max-w-2xl text-sm text-slate-400">
            Author, search, preview, validate, and exchange JSON, CSV, and Excel question sets for
            NIMBUS Live Quiz and Tug of War competitions.
          </p>
        </div>

        <QuestionBankWorkspace />
      </div>
    </AppShell>
  );
}

export default QuestionPacksPage;
