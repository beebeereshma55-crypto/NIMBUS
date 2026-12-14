import { Suspense, lazy } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { RequireAdmin } from './components/auth/RequireAdmin';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
import { LoadingIndicator } from './components/ui/LoadingIndicator';
import { PreferencesProvider } from './hooks/usePreferences';
import { LandingPage } from './pages/LandingPage';
import { StudentArenaPage } from './pages/StudentArenaPage';

const AdminAccessPage = lazy(() => import('./pages/AdminAccessPage'));
const QuestionPacksPage = lazy(() => import('./pages/QuestionPacksPage'));
const ProjectorPage = lazy(() => import('./pages/ProjectorPage'));

function RouteLoader() {
  return (
    <div className="arena-shell-bg flex min-h-screen items-center justify-center p-6">
      <LoadingIndicator size="lg" label="Loading NIMBUS module…" />
    </div>
  );
}

export function App() {
  return (
    <ErrorBoundary>
      <PreferencesProvider>
        <BrowserRouter>
          <Suspense fallback={<RouteLoader />}>
            <Routes>
              <Route path="/" element={<LandingPage />} />
              <Route path="/play" element={<StudentArenaPage />} />
              <Route path="/admin/login" element={<AdminAccessPage />} />
              <Route path="/admin" element={<AdminAccessPage />} />
              <Route
                path="/questions"
                element={
                  <RequireAdmin>
                    <QuestionPacksPage />
                  </RequireAdmin>
                }
              />
              <Route
                path="/projector"
                element={
                  <RequireAdmin>
                    <ProjectorPage />
                  </RequireAdmin>
                }
              />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Suspense>
        </BrowserRouter>
      </PreferencesProvider>
    </ErrorBoundary>
  );
}

export default App;
