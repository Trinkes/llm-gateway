import { AppShell } from "./components/AppShell";
import { BootstrapGate } from "./components/BootstrapGate";
import { ProtectedRoute } from "./components/ProtectedRoute";
import { AnalyticsPage } from "./pages/AnalyticsPage";
import { ApiKeyDetailPage } from "./pages/ApiKeyDetailPage";
import { ApiKeysPage } from "./pages/ApiKeysPage";
import { AuditPage } from "./pages/AuditPage";
import { DashboardPage } from "./pages/DashboardPage";
import { EmailPage } from "./pages/EmailPage";
import { LandingPage } from "./pages/LandingPage";
import { LivePage } from "./pages/LivePage";
import { PlaygroundPage } from "./pages/PlaygroundPage";
import { PowerPage } from "./pages/PowerPage";
import { ProvidersPage } from "./pages/ProvidersPage";
import { QueueDetailPage } from "./pages/QueueDetailPage";
import { QueuesPage } from "./pages/QueuesPage";
import { RequestsPage } from "./pages/RequestsPage";
import { SettingsPage } from "./pages/SettingsPage";
import { TeamPage } from "./pages/TeamPage";
import { AcceptInvitationPage } from "./pages/auth/AcceptInvitationPage";
import { ForgotPasswordPage } from "./pages/auth/ForgotPasswordPage";
import { ResetPasswordPage } from "./pages/auth/ResetPasswordPage";
import { SignInPage, SignUpPage } from "./pages/auth/SignInSignUp";
import { VerifyEmailPage } from "./pages/auth/VerifyEmailPage";
import { Routes, Route, Navigate } from "react-router-dom";

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<LandingPage />} />
      <Route path="/signin" element={<SignInPage />} />
      <Route path="/signup" element={<SignUpPage />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/verify-email" element={<VerifyEmailPage />} />
      <Route path="/accept-invitation" element={<AcceptInvitationPage />} />

      <Route element={<ProtectedRoute />}>
        <Route
          element={
            <BootstrapGate>
              <AppShell />
            </BootstrapGate>
          }
        >
          <Route path="/dashboard" element={<DashboardPage />} />
          <Route path="/providers" element={<ProvidersPage />} />
          <Route path="/api-keys" element={<ApiKeysPage />} />
          <Route path="/api-keys/:id" element={<ApiKeyDetailPage />} />
          <Route path="/playground" element={<PlaygroundPage />} />
          <Route path="/analytics" element={<AnalyticsPage />} />
          <Route path="/live" element={<LivePage />} />
          {/* [fork] W31 */}
          <Route path="/queues" element={<QueuesPage />} />
          <Route path="/queues/:binding/:kind" element={<QueueDetailPage />} />
          <Route path="/power" element={<PowerPage />} />
          <Route path="/requests" element={<RequestsPage />} />
          <Route path="/email" element={<EmailPage />} />
          <Route path="/team" element={<TeamPage />} />
          <Route path="/audit" element={<AuditPage />} />
          <Route path="/settings" element={<SettingsPage />} />
        </Route>
      </Route>

      <Route path="*" element={<Navigate to="/dashboard" replace />} />
    </Routes>
  );
}
