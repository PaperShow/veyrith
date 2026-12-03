import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { AppShell } from "./components/AppShell";
import { AuthProvider, useAuth } from "./lib/auth";
import { MarketDataProvider } from "./lib/overview";
import { supabase } from "./lib/supabase";
import { AnalyzePage, AnalyzeRedirect } from "./pages/AnalyzePage";
import { LoginPage } from "./pages/LoginPage";
import { MarketsPage } from "./pages/MarketsPage";
import { ScreenerPage } from "./pages/ScreenerPage";
import { StrategyLabPage } from "./pages/StrategyLabPage";

function Gate() {
  const { session, ready } = useAuth();
  if (!ready) return null;
  if (supabase && !session) return <LoginPage />;
  return (
    <MarketDataProvider>
      <AppShell>
        <Routes>
          <Route path="/" element={<Navigate to="/markets" replace />} />
          <Route path="/markets" element={<MarketsPage />} />
          <Route path="/analyze" element={<AnalyzeRedirect />} />
          <Route path="/analyze/:symbol" element={<AnalyzePage />} />
          <Route path="/screener" element={<ScreenerPage />} />
          <Route path="/strategy-lab" element={<StrategyLabPage />} />
          <Route path="*" element={<Navigate to="/markets" replace />} />
        </Routes>
      </AppShell>
    </MarketDataProvider>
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
