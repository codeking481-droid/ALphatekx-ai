import React from "react";
import { Link } from "react-router-dom";

export const SITE_LINKS = [
  { to: "/about", label: "About & Contact" },
  { to: "/advertise", label: "Advertise" },
  { to: "/privacy", label: "Privacy" },
  { to: "/terms", label: "Terms" },
];

// Footer for public pages. Biz is free for everyone; sponsored cards
// help support it and can be turned off free in Settings.
export default function SiteFooter({ className = "" }) {
  return (
    <footer className={`border-t border-border/60 ${className}`}>
      <div className="mx-auto flex w-full max-w-3xl flex-wrap items-center gap-x-5 gap-y-2 px-4 py-5 text-[13px] text-muted-foreground sm:px-8">
        <span className="font-semibold text-foreground">Powered by Alphatekx</span>
        <span>Free for everyone. Sponsored cards help support Biz.</span>
        <nav aria-label="About Biz" className="ml-auto flex flex-wrap gap-x-4 gap-y-1">
          {SITE_LINKS.map(({ to, label }) => (
            <Link key={to} to={to} className="inline-block py-1.5 font-medium text-primary hover:underline">{label}</Link>
          ))}
        </nav>
      </div>
    </footer>
  );
}
