import React, { useEffect, useRef } from "react";
import { Toaster } from "@/components/ui/toaster"
import { useToast } from "@/components/ui/use-toast";
import { QueryClientProvider } from '@tanstack/react-query'
import { queryClientInstance } from '@/lib/query-client'
import { BrowserRouter as Router, Route, Routes, Navigate, useLocation } from 'react-router-dom';
import PageNotFound from './lib/PageNotFound';
import { AuthProvider, useAuth } from '@/lib/AuthContext';
import ScrollToTop from './components/ScrollToTop';
import ProtectedRoute from '@/components/ProtectedRoute';
import AppShell from '@/components/layout/AppShell';
import { applyTheme, getAccent, getDesign, getTheme } from '@/lib/theme';
import { ComputerAgentProvider } from '@/components/computer/ComputerAgentContext';
import { api } from '@/api/client';
import { notifyBizTask } from '@/lib/biz-notifications';

// Add page imports here
import Login from '@/pages/Login';
import Register from '@/pages/Register';
import ForgotPassword from '@/pages/ForgotPassword';
import ResetPassword from '@/pages/ResetPassword';
import Mfa from '@/pages/Mfa';
import Chat from '@/pages/Chat';
import History from '@/pages/History';
import Settings from '@/pages/Settings';
import Connections from '@/pages/Connections';
import Approvals from '@/pages/Approvals';
import Skills from '@/pages/Skills';
import Memory from '@/pages/Memory';
import Projects from '@/pages/Projects';
import Automations from '@/pages/Automations';
import Agents from '@/pages/Agents';
import PairComputer from '@/pages/PairComputer';
import GuestChat from '@/pages/GuestChat';
import VerifyEmail from '@/pages/VerifyEmail';
import Advertise from '@/pages/Advertise';
import { About, Privacy, Terms } from '@/pages/Legal';
import ExamPack from '@/pages/ExamPack';

applyTheme(getTheme(), getAccent(), getDesign());

const AuthenticatedApp = () => {
  const { isLoadingAuth, authError, checkAppState, isAuthenticated } = useAuth();
  const { toast } = useToast();
  const notifiedJobIds = useRef(new Set());

  // Duet-style proactivity: once signed in, ensure the Gmail/Calendar
  // watch + morning brief are scheduled (idempotent server-side, user's
  // own timezone). Failure is silent — chat must never block on this.
  useEffect(() => {
    if (!isAuthenticated) return;
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Africa/Lagos';
    void api.proactivity.schedule({ timezone }).catch(() => {});
    void api.proactivity.scheduleMorningBrief({ timezone }).catch(() => {});
  }, [isAuthenticated]);

  useEffect(() => {
    if (!isAuthenticated) {
      notifiedJobIds.current.clear();
      return undefined;
    }

    let active = true;
    let initialized = false;
    const pollNotifications = async () => {
      try {
        const { items = [] } = await api.jobs.recentNotifications();
        if (!active) return;
        if (!initialized) {
          items.forEach((job) => notifiedJobIds.current.add(`${job.id}:${job.status}`));
          initialized = true;
          return;
        }
        for (const job of [...items].reverse()) {
          const notificationId = `${job.id}:${job.status}`;
          if (notifiedJobIds.current.has(notificationId)) continue;
          notifiedJobIds.current.add(notificationId);
          const title = job.status === "waiting_approval"
            ? "Biz needs your approval"
            : job.status === "failed"
            ? "Biz couldn't finish"
            : job.status === "cancelled" ? "Biz task cancelled" : "Biz finished";
          const description = job.status === "waiting_approval"
            ? "Review the pending action in Approvals before it runs."
            : String(job.message || "Your task is complete.").slice(0, 180);
          // Inside Biz (visible + focused) the result is inline; only
          // pop a toast when the user is away from the tab. Push
          // notifications are hidden-only inside notifyBizTask, and
          // notifiedJobIds dedupes so nothing double-fires.
          if (shouldShowForegroundToast()) {
            toast({
              title,
              description,
              ...(["failed", "waiting_approval"].includes(job.status) ? { variant: "destructive" } : {}),
            });
          }
          notifyBizTask({ jobId: job.id, title, body: description });
        }
        if (notifiedJobIds.current.size > 100) {
          notifiedJobIds.current = new Set([...notifiedJobIds.current].slice(-50));
        }
      } catch (error) {
        console.error("Biz task notification polling failed.", error);
      }
    };

    void pollNotifications();
    const timer = window.setInterval(pollNotifications, 15_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [isAuthenticated, toast]);

  // Show loading spinner while checking app public settings or auth
  if (isLoadingAuth) {
    return (
      <div className="fixed inset-0 flex items-center justify-center">
        <div className="w-8 h-8 border-4 border-border border-t-primary rounded-full animate-spin"></div>
      </div>
    );
  }

  // Handle authentication errors
  if (authError) {
    return (
      <div className="fixed inset-0 flex flex-col items-center justify-center gap-4 p-6 text-center">
        <p className="text-sm text-muted-foreground">Biz couldn't connect to its account service.</p>
        <button type="button" onClick={checkAppState} className="rounded-lg bg-primary px-4 py-2 text-sm text-primary-foreground">
          Try again
        </button>
      </div>
    );
  }

  // Render the main app
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<Register />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/reset-password" element={<ResetPassword />} />
      <Route path="/mfa" element={<Mfa />} />
      <Route path="/verify-email" element={<VerifyEmail />} />
      <Route path="/privacy" element={<Privacy />} />
      <Route path="/terms" element={<Terms />} />
      <Route path="/about" element={<About />} />
      <Route path="/advertise" element={<Advertise />} />
      <Route path="/pair/:code" element={<PairComputer />} />

      <Route
        element={
          <ProtectedRoute unauthenticatedElement={<Navigate to="/login" replace />} />
        }
      >
        <Route element={<AppShell />}>
          <Route path="/" element={<Chat />} />
          <Route path="/c/:conversationId" element={<Chat />} />
          <Route path="/history" element={<History />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/connections" element={<Connections />} />
          <Route path="/approvals" element={<Approvals />} />
          <Route path="/skills" element={<Skills />} />
          <Route path="/memory" element={<Memory />} />
          <Route path="/projects" element={<Projects />} />
          <Route path="/automations" element={<Automations />} />
          <Route path="/agents" element={<Agents />} />
          <Route path="/exam-pack" element={<ExamPack />} />
        </Route>
      </Route>

      <Route path="*" element={<PageNotFound />} />
    </Routes>
  );
};

function AppRouteSwitch() {
  const location = useLocation();
  if (location.pathname === '/try-biz') return <GuestChat />;
  return (
    <AuthProvider>
      <ComputerAgentProvider>
        <AuthenticatedApp />
      </ComputerAgentProvider>
    </AuthProvider>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClientInstance}>
      <Router>
        <ScrollToTop />
        <AppRouteSwitch />
      </Router>
      <Toaster />
    </QueryClientProvider>
  )
}

export default App