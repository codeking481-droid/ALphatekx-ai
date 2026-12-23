import React, { useEffect, useRef, useState } from "react";
import { ExternalLink, X } from "lucide-react";
import { api } from "@/api/client";
import { adContextFor } from "@/lib/ad-context";
import { useAdsOptOut } from "@/lib/ads-preference";

export const SPONSORED_CLOSE_DELAY_MS = 20_000;
const DISMISSED_SESSION_KEY = "biz-sponsored-dismissed-session";

function dismissedInSession(adId) {
  try {
    const ids = JSON.parse(sessionStorage.getItem(DISMISSED_SESSION_KEY) || "[]");
    return Array.isArray(ids) && ids.includes(String(adId));
  } catch { return false; }
}

function rememberDismissed(adId) {
  try {
    const ids = JSON.parse(sessionStorage.getItem(DISMISSED_SESSION_KEY) || "[]");
    const next = [...new Set([...(Array.isArray(ids) ? ids : []), String(adId)])].slice(-50);
    sessionStorage.setItem(DISMISSED_SESSION_KEY, JSON.stringify(next));
  } catch {}
}

// Exactly one clean sponsored box below the latest completed answer.
// Biz never asks whether to see ads: the box simply appears after the
// answer (fetched only then, so it can never influence the answer).
// Sensitive topics, exact-only answers and a free Settings opt-out
// suppress it. The X close button appears after 20 seconds; closing
// hides that ad for the rest of the browser session.
export default function SponsoredCard({
  answerKey,
  contextText = "",
  guest = false,
  suppressed = false,
}) {
  const [ad, setAd] = useState(null);
  const [dismissed, setDismissed] = useState(false);
  const [canClose, setCanClose] = useState(false);
  const optedOut = useAdsOptOut();
  const requestedFor = useRef(null);
  const { contextHint, sensitive } = adContextFor(contextText);

  useEffect(() => {
    setAd(null);
    setDismissed(false);
    setCanClose(false);
    requestedFor.current = null;
  }, [answerKey]);

  useEffect(() => {
    if (!answerKey || sensitive || suppressed || optedOut) return undefined;
    if (requestedFor.current === answerKey) return undefined;
    requestedFor.current = answerKey;
    let active = true;
    const load = guest
      ? api.ads.guestServe({ answerKey, contextHint, sensitive, adsOptOut: optedOut })
      : api.ads.serve({ answerKey, contextHint, sensitive, adsOptOut: optedOut });
    load.then((result) => {
      if (active && result?.ad && !dismissedInSession(result.ad.id)) setAd(result.ad);
    }).catch(() => {});
    return () => { active = false; };
  }, [answerKey, contextHint, sensitive, guest, suppressed, optedOut]);

  useEffect(() => {
    if (!ad) return undefined;
    setCanClose(false);
    const timer = window.setTimeout(() => setCanClose(true), SPONSORED_CLOSE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [ad]);

  if (!answerKey || sensitive || suppressed || dismissed || optedOut || !ad) return null;

  return (
    <aside aria-label={`Sponsored: ${ad.advertiserName}`} className="biz-sponsored">
      <div className="flex items-start justify-between gap-3">
        <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-primary">
          Sponsored · {ad.advertiserName}
        </p>
        {canClose && (
          <button
            type="button"
            aria-label="Close sponsored card"
            onClick={() => { rememberDismissed(ad.id); setDismissed(true); }}
            className="-mr-2 -mt-2 grid h-10 w-10 shrink-0 place-items-center rounded-full text-muted-foreground transition hover:bg-accent hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>
      <h3 className="mt-1.5 text-[17px] font-semibold leading-snug text-foreground">{ad.headline}</h3>
      <p className="mt-1 text-sm leading-6 text-muted-foreground">{ad.description}</p>
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        <a
          href={ad.clickUrl}
          target="_blank"
          rel="sponsored noopener noreferrer"
          className="inline-flex items-center gap-1.5 rounded-full bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition hover:opacity-90"
        >
          {ad.ctaLabel} <ExternalLink className="h-3.5 w-3.5" />
        </a>
        <span className="text-xs text-muted-foreground">{ad.why}</span>
        <a href="/advertise" className="py-1.5 text-xs font-medium text-primary hover:underline">Advertise on Biz</a>
      </div>
    </aside>
  );
}
