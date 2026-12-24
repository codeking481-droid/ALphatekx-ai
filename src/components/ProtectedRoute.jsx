import { useEffect } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '@/lib/AuthContext';

const DefaultFallback = () => (
  <div className="fixed inset-0 flex items-center justify-center">
    <div className="w-8 h-8 border-4 border-border border-t-primary rounded-full animate-spin"></div>
  </div>
);

export default function ProtectedRoute({ fallback = <DefaultFallback />, unauthenticatedElement }) {
  const { isAuthenticated, isLoadingAuth, authChecked, checkUserAuth, verificationRequired, accountStatus, logout } = useAuth();
  const location = useLocation();

  useEffect(() => {
    if (!authChecked && !isLoadingAuth) {
      checkUserAuth();
    }
  }, [authChecked, isLoadingAuth, checkUserAuth]);

  if (isLoadingAuth || !authChecked) {
    return fallback;
  }

  if (!isAuthenticated) {
    return unauthenticatedElement;
  }
  if (accountStatus?.banned) {
    return (
      <div className="fixed inset-0 flex items-center justify-center bg-background p-6 text-foreground">
        <div className="max-w-md rounded-2xl border border-border p-6 text-center">
          <h1 className="text-xl font-semibold">Your account has been disabled.</h1>
          {accountStatus.banReason && <p className="mt-3 text-sm text-muted-foreground">{accountStatus.banReason}</p>}
          <button type="button" onClick={() => logout()} className="mt-5 rounded-lg border border-border px-4 py-2 text-sm hover:bg-accent">Sign out</button>
        </div>
      </div>
    );
  }
  if (verificationRequired) {
    return <Navigate to="/login?verify=google" replace state={{ from: location.pathname }} />;
  }

  return <Outlet />;
}
