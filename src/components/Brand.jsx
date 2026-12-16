import React from "react";
import { cn } from "@/lib/utils";

/**
 * The exact Biz mark from the approved mockups: a solid emerald disc with a
 * bold dark "B". Rendered as SVG so it stays crisp at every size and never
 * depends on a hotlinked asset.
 */
export function BrandMark({ className = "h-9 w-9" }) {
  return (
    <svg viewBox="0 0 48 48" fill="none" aria-hidden="true" className={cn("shrink-0", className)}>
      <circle cx="24" cy="24" r="23" fill="#00c853" />
      <path
        d="M17.5 13.5h8.1a6.1 6.1 0 0 1 2.5 11.7 6.7 6.7 0 0 1-2.1 12.3h-8.5v-24Zm4.7 4.1v5.9h3.2a3 3 0 1 0 0-5.9h-3.2Zm0 10v5.8h3.6a2.9 2.9 0 1 0 0-5.8h-3.6Z"
        fill="#04120b"
      />
    </svg>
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

export default function Brand({ compact = false, className = undefined, wordmarkClassName = undefined }) {
  return (
    <span className={cn("flex items-center gap-2.5", className)}>
      <BrandMark className={compact ? "h-9 w-9" : "h-11 w-11"} />
      <span
        className={cn(
          "font-heading font-bold tracking-[-0.03em] text-foreground",
          compact ? "text-[24px] leading-none" : "text-[30px] leading-none",
          wordmarkClassName
        )}
      >
        Biz
      </span>
    </span>
  );
}
