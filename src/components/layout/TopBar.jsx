import React from "react";
import { Link } from "react-router-dom";
import { Plus } from "lucide-react";
import { BrandMark } from "@/components/Brand";

export default function TopBar({ onMenu }) {
  return (
    <header className="flex h-[calc(3.5rem+env(safe-area-inset-top))] shrink-0 items-center justify-between border-b border-border/60 px-3 pt-[env(safe-area-inset-top)] sm:px-4 lg:hidden">
      <button
        type="button"
        onClick={onMenu}
        aria-label="Open navigation"
        className="flex min-w-0 items-center gap-2 rounded-xl py-1 text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <BrandMark className="h-6 w-6 shrink-0" />
        <span className="truncate text-[15px] font-semibold tracking-[-0.02em]">Biz</span>
      </button>

      <Link
        to="/"
        aria-label="Start a new chat"
        className="flex h-10 shrink-0 items-center gap-2 rounded-xl px-3 text-sm font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Plus className="h-5 w-5" strokeWidth={1.8} />
        <span>New chat</span>
      </Link>
    </header>
  );
}