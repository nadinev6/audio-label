import React from 'react';
import { createRoot } from 'react-dom/client';
import { HashRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { TeamProvider } from './contexts/TeamContext';
import AppLayout from './components/AppLayout';
import TeamsPage from './pages/TeamsPage';
import TeamPage from './pages/TeamPage';
import ProjectPage from './pages/ProjectPage';
import CreateProjectPage from './pages/CreateProjectPage';
import ReviewPage from './pages/ReviewPage';
import RegisterPage from './pages/RegisterPage';
import AdminPage from './pages/AdminPage';
import LabelStudioPage from './pages/LabelStudioPage';
import LoginPage from './components/LoginPage';
import './styles.css';

function RequireAuth({ children }: { children: JSX.Element }) {
  const { user, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return <div className="loading-spinner" />;
  }

  if (!user) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  return children;
}

function AppRoutes() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/register" element={<RegisterPage />} />
      <Route path="/" element={<RequireAuth><AppLayout /></RequireAuth>} />
      <Route index element={<RequireAuth><Navigate to="/teams" replace /></RequireAuth>} />
      <Route path="/teams" element={<RequireAuth><TeamsPage /></RequireAuth>} />
      <Route path="/teams/:teamId" element={<RequireAuth><TeamPage /></RequireAuth>} />
      <Route path="/teams/:teamId/projects/new" element={<RequireAuth><CreateProjectPage /></RequireAuth>} />
      <Route path="/projects/:projectId" element={<RequireAuth><ProjectPage /></RequireAuth>} />
      <Route path="/projects/:projectId/review" element={<RequireAuth><ReviewPage /></RequireAuth>} />
      <Route path="/projects/:projectId/tasks/:taskId" element={<RequireAuth><ReviewPage /></RequireAuth>} />
      <Route path="/label-studio" element={<RequireAuth><LabelStudioPage /></RequireAuth>} />
      <Route path="/admin" element={<RequireAuth><AdminPage /></RequireAuth>} />
    </Routes>
  );
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <AuthProvider>
      <TeamProvider>
        <HashRouter>
          <AppRoutes />
        </HashRouter>
      </TeamProvider>
    </AuthProvider>
  </React.StrictMode>
);
