import React, { useEffect, useState } from "react";
import { Link, Navigate, useSearchParams } from "react-router-dom";
import { Loader2, MailCheck } from "lucide-react";
import AuthLayout from "@/components/AuthLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api } from "@/api/client";
import { useAuth } from "@/lib/AuthContext";

export default function VerifyEmail() {
  const { isAuthenticated, accountStatus, checkUserAuth, logout } = useAuth();
  const [params] = useSearchParams();
  const [email, setEmail] = useState(params.get("email") || "");
  const [otp, setOtp] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(false);
  const [cooldown, setCooldown] = useState(0);

  useEffect(() => {
    if (!email && accountStatus?.user?.email) setEmail(accountStatus.user.email);
  }, [accountStatus, email]);

  useEffect(() => {
    if (!cooldown) return undefined;
    const timer = window.setInterval(() => setCooldown((value) => Math.max(0, value - 1)), 1000);
    return () => window.clearInterval(timer);
  }, [cooldown]);

  if (isAuthenticated && accountStatus && !accountStatus.verificationRequired) {
    return <Navigate to="/" replace />;
  }

  const mailMissing = accountStatus && accountStatus.mailConfigured === false;

  async function verify(event) {
    event.preventDefault();
    setError(""); setNotice(""); setLoading(true);
    try {
      await api.auth.verifyEmailOtp({ email: email.trim().toLowerCase(), otp: otp.trim() });
      await checkUserAuth();
      window.location.assign("/");
    } catch (requestError) {
      setError(requestError.message || "That code did not work. Check it and try again.");
    } finally { setLoading(false); }
  }

  async function resend() {
    setError(""); setNotice(""); setLoading(true);
    try {
      await api.auth.sendVerificationOtp({ email: email.trim().toLowerCase() });
      setNotice("If that account needs verification, a new 6-digit code is on its way. It expires in 10 minutes.");
      setCooldown(60);
    } catch (requestError) {
      setError(requestError.message || "Biz could not send a new code right now.");
    } finally { setLoading(false); }
  }

  return (
    <AuthLayout
      icon={MailCheck}
      title="Verify your email"
      subtitle="Biz only opens for real inboxes. Enter the 6-digit code we sent you."
      footer={<>Wrong account? <button type="button" className="font-medium text-primary hover:underline" onClick={() => logout(true)}>Log out</button> · <Link to="/try-biz" className="font-medium text-primary hover:underline">Try guest Biz</Link></>}
    >
      {mailMissing && (
        <div className="mb-4 rounded-lg bg-amber-500/10 p-3 text-sm leading-6 text-amber-700 dark:text-amber-300">
          Email sending is not configured on this Biz server yet, so no code can arrive and your email is not verified.
          The owner needs to connect Resend or SMTP on the server first.
        </div>
      )}
      {error && <div className="mb-4 rounded-lg bg-destructive/10 p-3 text-sm text-destructive">{error}</div>}
      {notice && <div className="mb-4 rounded-lg bg-primary/10 p-3 text-sm text-foreground">{notice}</div>}
      <form onSubmit={verify} className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="verify-email">Email</Label>
          <Input id="verify-email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} className="h-12" required />
        </div>
        <div className="space-y-2">
          <Label htmlFor="verify-otp">6-digit code</Label>
          <Input
            id="verify-otp"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            maxLength={6}
            placeholder="123456"
            value={otp}
            onChange={(e) => setOtp(e.target.value.replace(/\D/g, "").slice(0, 6))}
            className="h-14 text-center text-2xl font-semibold tracking-[0.35em]"
            required
          />
          <p className="text-xs text-muted-foreground">One use only. Expires in 10 minutes. Three wrong tries burn the code.</p>
        </div>
        <Button type="submit" className="h-12 w-full font-medium" disabled={loading || otp.length !== 6}>
          {loading ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Checking…</> : "Verify and enter Biz"}
        </Button>
        <Button type="button" variant="outline" className="h-12 w-full" disabled={loading || cooldown > 0 || !email} onClick={resend}>
          {cooldown > 0 ? `Resend code in ${cooldown}s` : "Resend code"}
        </Button>
      </form>
    </AuthLayout>
  );
}
