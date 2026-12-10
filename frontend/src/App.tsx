import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { PreferencesProvider } from './hooks/usePreferences';
import { LandingPage } from './pages/LandingPage';
import { ModulePlaceholderPage } from './pages/ModulePlaceholderPage';
import { StudentArenaPage } from './pages/StudentArenaPage';
import { AdminAccessPage } from './pages/AdminAccessPage';

export function App() {
  return (
    <PreferencesProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route path="/play" element={<StudentArenaPage />} />
          <Route path="/admin" element={<AdminAccessPage />} />
          <Route path="/questions" element={<ModulePlaceholderPage title="Question Pack Manager" description="Schema-validated question pack authoring, topic organization, JSON import/export and validation." plannedStep="Question pack workflow in progress" />} />
          <Route path="/projector" element={<ModulePlaceholderPage title="Projector Stage Display" description="High-contrast hall projection for live quiz standings and Tug of War rope telemetry." plannedStep="Projector display in progress" />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </PreferencesProvider>
  );
}
export default App;
