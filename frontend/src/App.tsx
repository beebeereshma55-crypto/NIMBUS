import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { PreferencesProvider } from './hooks/usePreferences';
import { LandingPage } from './pages/LandingPage';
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
          <Route path="/questions" element={<Navigate to="/admin" replace />} />
          <Route path="/projector" element={<Navigate to="/admin" replace />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </PreferencesProvider>
  );
}
export default App;
