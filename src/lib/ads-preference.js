// Persistent sponsored-card opt-out. Biz is free for everyone and ads
// help support it, but turning ads off is a free choice, never a paid
// upgrade. The choice lives in localStorage (guests + instant effect on
// this device) and, for signed-in users, on the account too, so it
// follows them across devices.
import { useEffect, useState } from "react";

export const ADS_OPT_OUT_KEY = "biz-ads-opt-out";
export const ADS_PREFERENCE_EVENT = "biz-ads-preference";

export function getAdsOptOut(storage = globalThis.localStorage) {
  try {
    return storage?.getItem(ADS_OPT_OUT_KEY) === "yes";
  } catch {
    return false;
  }
}

export function setAdsOptOut(optOut, storage = globalThis.localStorage) {
  try {
    if (optOut) storage?.setItem(ADS_OPT_OUT_KEY, "yes");
    else storage?.removeItem(ADS_OPT_OUT_KEY);
  } catch {}
  try {
    globalThis.dispatchEvent?.(new CustomEvent(ADS_PREFERENCE_EVENT, { detail: { optOut: Boolean(optOut) } }));
  } catch {}
  return Boolean(optOut);
}

export function useAdsOptOut() {
  const [optOut, setOptOut] = useState(() => getAdsOptOut());
  useEffect(() => {
    const sync = () => setOptOut(getAdsOptOut());
    window.addEventListener(ADS_PREFERENCE_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(ADS_PREFERENCE_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  return optOut;
}
