import React, { useState } from "react";
import { Link, Navigate } from "react-router-dom";
import { Loader2, LogIn, UserPlus } from "lucide-react";
import { api } from "@/api/client";
import { useAuth } from "@/lib/AuthContext";
import { Button } from "@/components/ui/button";
import AuthLayout from "@/components/AuthLayout";
import GoogleIcon from "@/components/GoogleIcon";
import { safeReturnTo } from "@/lib/authReturnTo";

export default function GoogleAuth({ mode = "login" }) {
  const { isAuthenticated, verificationRequired, logout } = useAuth();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const returnTo = safeReturnTo();
  const isRegister = mode === "register";

  if (isAuthenticated && !verificationRequired) return <Navigate to="/" replace />;

  async function handleGoogle() {
    setError("");
    setLoading(true);
    try {
      if (isAuthenticated && verificationRequired) await logout(false);
      const callbackURL = `${window.location.origin}${returnTo}`;
      const result = await api.auth.signInSocial({ provider: "google", callbackURL });
      if (!result.url) throw new Error("Google sign-in is not configured on this Biz server yet.");
      window.location.assign(result.url);
    } catch (requestError) {
      setError(requestError.message || "Unable to continue with Google");
      setLoading(false);
    }
  }

  return (
    <AuthLayout
      icon={isRegister ? UserPlus : LogIn}
      title={isRegister ? "Create your Biz account" : "Welcome to Biz"}
      subtitle="Google-verified accounts only. No email or password forms."
      footer={<>
        {isRegister ? "Already have Biz? " : "New to Biz? "}
        <Link
          to={(isRegister ? "/login" : "/register") + (returnTo !== "/" ? `?returnTo=${encodeURIComponent(returnTo)}` : "")}
          className="inline-block py-1 font-medium text-primary hover:underline"
        >
          {isRegister ? "Continue with Google" : "Create account with Google"}
        </Link>
        {" · "}
        <Link to="/try-biz" className="inline-block py-1 font-medium text-primary hover:underline">Try guest Biz</Link>
      </>}
    >
      {verificationRequired && (
        <div className="mb-4 rounded-lg bg-amber-500/10 p-3 text-sm leading-6 text-amber-700 dark:text-amber-300">
          This older Biz account is not Google-verified yet. Continue with the same Google email to link it safely and keep your data.
        </div>
      )}
      {error && <div className="mb-4 rounded-lg bg-destructive/10 p-3 text-sm text-destructive">{error}</div>}
      <Button className="h-12 w-full text-sm font-semibold" onClick={handleGoogle} disabled={loading}>
        {loading
          ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Opening Google…</>
          : <><GoogleIcon className="mr-2 h-5 w-5" />Continue with Google</>}
      </Button>
      <p className="mt-4 text-center text-xs leading-5 text-muted-foreground">
        Biz accepts only a Google account with a verified email. Guest Biz stays separate and limited.
      </p>
    </AuthLayout>
  );
}
