import React from "react";
import { cn } from "@/lib/utils";

/**
 * Biz — cream robot, sage cap, holding its phone — is the brand mark everywhere.
 * Fixed square box + object-contain: no crop, no layout shift, any size.
 */
export function BrandMark({ className = "h-9 w-9" }) {
  return (
    <span aria-hidden="true" className={cn("biz-brand-mark shrink-0", className)}>
      <img src="/images/biz-face.webp?single-pose-v1" alt="" width="96" height="96" draggable="false" />
    </span>
  );
}

/**
 * Owner-approved colourful hamburger (option 3): three rounded glowing
 * lines — lime green top, yellow middle, magenta/pink bottom — inside a
 * dark rounded-square button. Replaces the B mark where it opens the
 * sidebar.
 */
export function ColourfulHamburger({ className = "h-11 w-11" }) {
  return (
    <svg viewBox="0 0 48 48" fill="none" aria-hidden="true" className={cn("biz-hamburger shrink-0", className)}>
      <rect x="2" y="2" width="44" height="44" rx="13" fill="#0b100d" stroke="rgb(255 255 255 / 0.14)" />
      <rect className="biz-hamburger__line biz-hamburger__line--top" x="12" y="14" width="24" height="4.6" rx="2.3" fill="#a3e635" />
      <rect className="biz-hamburger__line biz-hamburger__line--mid" x="12" y="21.7" width="24" height="4.6" rx="2.3" fill="#facc15" />
      <rect className="biz-hamburger__line biz-hamburger__line--bot" x="12" y="29.4" width="24" height="4.6" rx="2.3" fill="#ec4899" />
    </svg>
  );
}

export function accountInitials(name, email) {
  const source = String(name || "").trim() || String(email || "").trim();
  if (!source) return "B";
  const parts = source.split(/[\s@._-]+/).filter(Boolean);
  return parts.slice(0, 2).map((part) => part[0]).join("").toUpperCase() || "B";
}

export function PoweredByAlphatekx({ className = undefined }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-primary/25 bg-primary/[0.07] px-2.5 py-1 text-[10.5px] font-semibold leading-none tracking-wide text-foreground", className)}>
      <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-primary" />
      Powered by <span className="font-bold">Alphatekx</span>
    </span>
  );
}

export default function Brand({ compact = false, className = undefined, wordmarkClassName = undefined }) {
  return (
    <span className={cn("flex items-center gap-2.5", className)}>
      <BrandMark className={compact ? "h-9 w-9" : "h-11 w-11"} />
      <span className="flex flex-col items-start gap-1">
        <span
          className={cn(
            "font-heading font-bold tracking-[-0.03em] text-foreground",
            compact ? "text-[24px] leading-none" : "text-[30px] leading-none",
            wordmarkClassName
          )}
        >
          Biz
        </span>
        <PoweredByAlphatekx />
      </span>
    </span>
  );
}
