import React from "react";
import { Link } from "react-router-dom";
import Brand from "@/components/Brand";
import SiteFooter from "@/components/layout/SiteFooter";

// Standalone shell for public pages (Privacy, Terms, About, Advertise)
// that must work signed out as well as signed in.
export default function PublicPage({ title, description, children }) {
  return (
    <div className="biz-shell flex min-h-[100dvh] flex-col bg-background text-foreground">
      <header className="shrink-0 border-b border-border/60 pt-[env(safe-area-inset-top)]">
        <div className="mx-auto flex w-full max-w-3xl items-center justify-between gap-3 px-4 py-3.5 sm:px-8">
          <Link to="/" aria-label="Biz home" className="flex items-center gap-2">
            <Brand compact />
          </Link>
          <nav aria-label="Biz" className="flex shrink-0 items-center gap-3 text-[13px] font-medium sm:gap-4 sm:text-sm">
            <Link to="/try-biz" className="py-2 text-muted-foreground hover:text-foreground">Try Biz</Link>
            <Link to="/login" className="py-2 text-primary hover:underline">Sign in</Link>
          </nav>
        </div>
      </header>
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 pb-14 pt-8 sm:px-8 sm:pt-12">
        <h1 className="font-heading text-[clamp(26px,6vw,36px)] font-semibold leading-[1.12] tracking-[-0.03em]">{title}</h1>
        {description && <p className="mt-2.5 max-w-xl text-[15px] leading-relaxed text-muted-foreground">{description}</p>}
        <div className="mt-8">{children}</div>
      </main>
      <SiteFooter />
    </div>
  );
}

export function LegalSection({ title, children }) {
  return (
    <section className="mt-8 first:mt-0">
      <h2 className="text-[17px] font-semibold tracking-[-0.01em]">{title}</h2>
      <div className="mt-2 space-y-2.5 text-[14.5px] leading-relaxed text-muted-foreground [&_a]:font-medium [&_a]:text-primary [&_a:hover]:underline [&_strong]:text-foreground">
        {children}
      </div>
    </section>
  );
}
