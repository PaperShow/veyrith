import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { AppShell } from "./components/AppShell";
import { AuthProvider, useAuth } from "./lib/auth";
import { MarketDataProvider } from "./lib/overview";
import { isDemo, supabase } from "./lib/supabase";
import { AnalyzePage, AnalyzeRedirect } from "./pages/AnalyzePage";
import { LandingPage } from "./pages/LandingPage";
import { LoginPage } from "./pages/LoginPage";
import { MarketsPage } from "./pages/MarketsPage";
import { PortfolioPage } from "./pages/PortfolioPage";
import { ScreenerPage } from "./pages/ScreenerPage";
import { StrategyLabPage } from "./pages/StrategyLabPage";

function Workspace() {
  return (
    <MarketDataProvider>
      <AppShell>
        <Routes>
          <Route path="/markets" element={<MarketsPage />} />
          <Route path="/analyze" element={<AnalyzeRedirect />} />
          <Route path="/analyze/:symbol" element={<AnalyzePage />} />
          <Route path="/screener" element={<ScreenerPage />} />
          <Route path="/strategy-lab" element={<StrategyLabPage />} />
          <Route path="/portfolio" element={<PortfolioPage />} />
          <Route path="*" element={<Navigate to="/markets" replace />} />
        </Routes>
      </AppShell>
    </MarketDataProvider>
  );
}

function Gate() {
  const { session, ready } = useAuth();
  if (!ready) return null;
  // Signed out: the landing page, and the sign-in form at /login.
  if (supabase && !session) {
    return (
      <Routes>
        <Route path="/" element={<LandingPage />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    );
  }
  return (
    <Routes>
      {/* Local-data mode has no sign-in, so "/" shows the landing page; signed in, it goes to Markets. */}
      <Route path="/" element={isDemo ? <LandingPage /> : <Navigate to="/markets" replace />} />
      <Route path="/login" element={<Navigate to="/markets" replace />} />
      <Route path="*" element={<Workspace />} />
    </Routes>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Gate />
      </BrowserRouter>
    </AuthProvider>
  );
}
