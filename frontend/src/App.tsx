import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { PreferencesProvider } from './hooks/usePreferences';
import { LandingPage } from './pages/LandingPage';
import { ModulePlaceholderPage } from './pages/ModulePlaceholderPage';

export function App() {
  return (
    <PreferencesProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route
            path="/play"
            element={
              <ModulePlaceholderPage
                title="Student Competition Arena"
                description="Student join (7-digit Student ID + Team A/B selection), waiting room, Live Quiz play surface, and Tug of War gameplay will be connected to the WebSocket client in Steps 2–3."
                plannedStep="Next: Steps 2–3"
              />
            }
          />
          <Route
            path="/admin"
            element={
              <ModulePlaceholderPage
                title="Admin & Host Console"
                description="Admin Bearer authentication, match builder (Official Competition vs isolated Custom Mode), live host commands, session revocation, and DynamoDB archive status monitor will be implemented in Step 5."
                plannedStep="Planned: Step 5"
              />
            }
          />
          <Route
            path="/questions"
            element={
              <ModulePlaceholderPage
                title="Question Pack Manager"
                description="Schema-validated Question Pack creation, editing, topic organization, and JSON import/export feeding POST /api/matches will be implemented in Step 4."
                plannedStep="Planned: Step 4"
              />
            }
          />
          <Route
            path="/projector"
            element={
              <ModulePlaceholderPage
                title="Projector Stage Display"
                description="Large high-contrast competition display for hall projection (Live Quiz standings and Tug of War rope telemetry) will be implemented in Step 5."
                plannedStep="Planned: Step 5"
              />
            }
          />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </PreferencesProvider>
  );
}

export default App;
