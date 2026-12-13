import { ArrowLeft } from 'lucide-react';
import { Link } from 'react-router-dom';
import { QuestionBankWorkspace } from '../components/admin/QuestionBankWorkspace';
import { AppShell } from '../components/layout/AppShell';

export function QuestionPacksPage() {
  return (
    <AppShell>
      <div className="mx-auto max-w-7xl">
        <Link
          to="/admin"
          className="mb-5 inline-flex items-center gap-2 text-xs font-medium text-slate-400 transition-colors hover:text-cyan-200"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Admin Console
        </Link>

        <div className="mb-7">
          <p className="text-xs font-semibold text-cyan-300">Content Studio</p>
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
