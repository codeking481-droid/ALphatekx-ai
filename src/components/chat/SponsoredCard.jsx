import React, { useEffect, useRef, useState } from "react";
import { ExternalLink, X } from "lucide-react";
import { api } from "@/api/client";
import { adContextFor } from "@/lib/ad-context";

// Exactly one clean premium sponsored box, below the latest completed
// answer only. It is fetched after the answer exists, so it can never
// influence the answer. Free/guest only: premium, sensitive topics,
// exact-only answers, and viewers whose eligibility is not yet known
// get nothing. The 18+ prompt shows only when age is known-unconfirmed
// (ageConfirmed18 === false), never while account truth is loading.
export default function SponsoredCard({
  answerKey,
  contextText = "",
  guest = false,
  ageConfirmed18 = null,
  suppressed = false,
  onConfirmAge,
}) {
  const [ad, setAd] = useState(null);
  const [dismissed, setDismissed] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const requestedFor = useRef(null);
  const { contextHint, sensitive } = adContextFor(contextText);

  useEffect(() => {
    setAd(null);
    setDismissed(false);
    requestedFor.current = null;
  }, [answerKey]);

  useEffect(() => {
    if (!answerKey || sensitive || suppressed || ageConfirmed18 !== true) return undefined;
    if (requestedFor.current === answerKey) return undefined;
    requestedFor.current = answerKey;
    let active = true;
    const load = guest
      ? api.ads.guestServe({ answerKey, contextHint, sensitive, ageConfirmed18 })
      : api.ads.serve({ answerKey, contextHint, sensitive });
    load.then((result) => {
      if (active && result?.ad) setAd(result.ad);
    }).catch(() => {});
    return () => { active = false; };
  }, [answerKey, contextHint, sensitive, ageConfirmed18, guest, suppressed]);

  if (!answerKey || sensitive || suppressed || dismissed || ageConfirmed18 === null) return null;

  if (ageConfirmed18 === false) {
    return (
      <aside aria-label="Sponsored cards setting" className="biz-sponsored">
        <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-primary">Sponsored</p>
        <p className="mt-1.5 text-sm leading-6 text-muted-foreground">
          Free Biz may show one sponsored card below an answer. Confirm you are 18 or older to enable it. Ads never change Biz answers.
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={confirming}
            onClick={async () => {
              setConfirming(true);
              try { await onConfirmAge?.(); } finally { setConfirming(false); }
            }}
            className="rounded-full bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition hover:opacity-90 disabled:opacity-50"
          >
            I am 18 or older
          </button>
          <button
            type="button"
            onClick={() => setDismissed(true)}
            className="rounded-full border border-border px-4 py-2 text-sm font-medium text-muted-foreground transition hover:bg-accent hover:text-foreground"
          >
            No ads
          </button>
        </div>
      </aside>
    );
  }

  if (!ad) return null;
  return (
    <aside aria-label={`Sponsored: ${ad.advertiserName}`} className="biz-sponsored">
      <div className="flex items-start justify-between gap-3">
        <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-primary">
          Sponsored · {ad.advertiserName}
        </p>
        <button
          type="button"
          aria-label="Dismiss sponsored card"
          onClick={() => setDismissed(true)}
          className="rounded-md p-1 text-muted-foreground transition hover:bg-accent hover:text-foreground"
        >
          <X className="h-3.5 w-3.5" />
        </button>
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
        <a href="/advertise" className="text-xs font-medium text-primary hover:underline">Advertise on Biz</a>
      </div>
    </aside>
  );
}
