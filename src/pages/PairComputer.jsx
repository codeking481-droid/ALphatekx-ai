import React, { useState } from "react";
import { useParams } from "react-router-dom";
import { Check, Copy, Loader2, ShieldCheck } from "lucide-react";
import { api } from "@/api/client";
import {
  setComputerAgentId,
  setComputerAgentToken,
  setComputerPairingId,
} from "@/components/computer/ComputerAgentContext";

export default function PairComputer() {
  const { code = "" } = useParams();
  const [busy, setBusy] = useState(false);
  const [allowed, setAllowed] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const apiUrl = import.meta.env.VITE_API_URL || window.location.origin;
  const command = `npm run agent:computer -- --code ${code} --api-url ${apiUrl}`;

  const allow = async () => {
    setBusy(true);
    setError("");
    try {
      const pairing = await api.computer.authorizePairing({ code, laptopName: "Laptop" });
      if (pairing.token && pairing.agent_id && pairing.pairing_id) {
        setComputerAgentId(pairing.agent_id);
        setComputerPairingId(pairing.pairing_id);
        setComputerAgentToken(pairing.token);
      }
      setAllowed(true);
    } catch (requestError) {
      setError(requestError.message || "This pairing code could not be approved.");
    } finally {
      setBusy(false);
    }
  };

  const copyCommand = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setNotice("Command copied. Run it once in the Biz project folder on this laptop.");
    } catch {
      setNotice(`Copy failed. Run this command in the Biz project folder: ${command}`);
    }
  };

  if (!/^\d{6}$/.test(code)) {
    return <PairLayout><p role="alert" className="text-sm text-destructive">This pairing link is invalid.</p></PairLayout>;
  }

  return (
    <PairLayout>
      <div className="mb-5 flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">
        <ShieldCheck className="h-6 w-6" />
      </div>
      <h1 className="text-xl font-semibold">Allow Biz to use this computer?</h1>
      <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
        Approve this pairing only if you opened the link from your Biz Settings. Each computer action will still need its own approval in Chat.
      </p>
      {!allowed ? (
        <button
          type="button"
          disabled={busy}
          onClick={allow}
          className="mt-6 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground disabled:opacity-60"
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
          Allow
        </button>
      ) : (
        <div className="mt-6 space-y-3">
          <p role="status" className="text-sm font-medium text-emerald-600">Laptop approved. Finish pairing with one command:</p>
          <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-xl border border-border bg-background p-3 text-xs text-foreground">{command}</pre>
          <button
            type="button"
            onClick={copyCommand}
            className="inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-xl border border-border px-4 text-sm font-medium text-foreground hover:bg-accent"
          >
            <Copy className="h-4 w-4" />Copy one-time command
          </button>
          <p className="text-xs leading-relaxed text-muted-foreground">
            Browsers cannot launch native programs for safety. Run the command in the Biz project folder on this laptop, not on the Oracle server. The agent saves its pairing locally for future starts.
          </p>
          {notice && <p role="status" className="break-all text-xs text-muted-foreground">{notice}</p>}
        </div>
      )}
      {error && <p role="alert" className="mt-4 text-xs text-destructive">{error}</p>}
    </PairLayout>
  );
}

function PairLayout({ children }) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-5 py-10 text-foreground">
      <section className="w-full max-w-md rounded-2xl border border-border bg-card p-6 shadow-sm sm:p-8">
        {children}
      </section>
    </main>
  );
}
