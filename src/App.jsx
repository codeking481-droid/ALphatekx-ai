import React, { Suspense, lazy, useEffect, useRef } from "react";
import { Toaster } from "@/components/ui/toaster"
import { useToast } from "@/components/ui/use-toast";
import { QueryClientProvider } from '@tanstack/react-query'
import { queryClientInstance } from '@/lib/query-client'
import { BrowserRouter as Router, Route, Routes, Navigate, useLocation } from 'react-router-dom';
import PageNotFound from './lib/PageNotFound';
import { AuthProvider, useAuth } from '@/lib/AuthContext';
import ScrollToTop from './components/ScrollToTop';
import ErrorBoundary from '@/components/ErrorBoundary';
import BizCharacter from '@/components/chat/BizCharacter';
import ProtectedRoute from '@/components/ProtectedRoute';
import AppShell from '@/components/layout/AppShell';
import { applyTheme, getAccent, getDesign, getTheme } from '@/lib/theme';
import { ComputerAgentProvider } from '@/components/computer/ComputerAgentContext';
import { api } from '@/api/client';
import { notifyBizTask } from '@/lib/biz-notifications';
import ConnectionStatus from '@/components/ConnectionStatus';
import { clearChunkReloadGuard, loadWithRetry } from '@/lib/resilience';

// Every page chunk retries before it can fail: a deploy retiring an
// old chunk must never strand a signed-in tester on a dead page.
const lazyPage = (importer) => lazy(() => loadWithRetry(importer));

// Chat is the home surface and loads immediately; every other page is
// code-split so first load stays light and clean.
import Chat from '@/pages/Chat';
const Login = lazyPage(() => import('@/pages/Login'));
const Register = lazyPage(() => import('@/pages/Register'));
const ForgotPassword = lazyPage(() => import('@/pages/ForgotPassword'));
const ResetPassword = lazyPage(() => import('@/pages/ResetPassword'));
const Mfa = lazyPage(() => import('@/pages/Mfa'));
const History = lazyPage(() => import('@/pages/History'));
const Settings = lazyPage(() => import('@/pages/Settings'));
const Connections = lazyPage(() => import('@/pages/Connections'));
const Approvals = lazyPage(() => import('@/pages/Approvals'));
const Skills = lazyPage(() => import('@/pages/Skills'));
const Memory = lazyPage(() => import('@/pages/Memory'));
const Projects = lazyPage(() => import('@/pages/Projects'));
const Automations = lazyPage(() => import('@/pages/Automations'));
const Agents = lazyPage(() => import('@/pages/Agents'));
const PairComputer = lazyPage(() => import('@/pages/PairComputer'));
const GuestChat = lazyPage(() => import('@/pages/GuestChat'));
const VerifyEmail = lazyPage(() => import('@/pages/VerifyEmail'));
const Advertise = lazyPage(() => import('@/pages/Advertise'));
const Privacy = lazyPage(() => import('@/pages/Legal').then((m) => ({ default: m.Privacy })));
const Terms = lazyPage(() => import('@/pages/Legal').then((m) => ({ default: m.Terms })));
const About = lazyPage(() => import('@/pages/Legal').then((m) => ({ default: m.About })));
const ExamPack = lazyPage(() => import('@/pages/ExamPack'));

const PageFallback = () => (
  <div className="flex min-h-[40dvh] flex-col items-center justify-center gap-2" role="status" aria-label="Loading Biz">
    <BizCharacter state="loading" variant="hero" className="h-24 w-24" />
    <span className="text-sm text-muted-foreground">Biz is getting ready…</span>
  </div>
);

applyTheme(getTheme(), getAccent(), getDesign());

const AuthenticatedApp = () => {
  const { isLoadingAuth, authError, checkAppState, isAuthenticated } = useAuth();
  const location = useLocation();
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
      <div className="fixed inset-0 flex flex-col items-center justify-center gap-2 bg-background" role="status" aria-label="Loading Biz">
        <BizCharacter state="loading" variant="hero" className="h-28 w-28" />
        <span className="text-sm text-muted-foreground">Biz is getting ready…</span>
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
    <ErrorBoundary resetKey={location.pathname}>
    <Suspense fallback={<PageFallback />}>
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
    </Suspense>
    </ErrorBoundary>
  );
};

function AppRouteSwitch() {
  useEffect(() => { const t = window.setTimeout(clearChunkReloadGuard, 30_000); return () => window.clearTimeout(t); }, []);
  const location = useLocation();
  if (location.pathname === '/try-biz') return <ErrorBoundary resetKey={location.pathname}><Suspense fallback={<PageFallback />}><GuestChat /></Suspense></ErrorBoundary>;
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
        <ConnectionStatus />
      </Router>
      <Toaster />
    </QueryClientProvider>
  )
}

export default App