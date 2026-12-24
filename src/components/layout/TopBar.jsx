import React, { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { ColourfulHamburger, PoweredByAlphatekx } from "@/components/Brand";
import BizAnimatedAvatar from "@/components/chat/BizAnimatedAvatar";

/**
 * Muse-style clean header: hamburger left (mobile), animated Biz avatar
 * top-centre overlapping the page, nothing on the right. New chat, profile,
 * notifications/approvals and settings all live in the sidebar/drawer —
 * the hamburger dot still signals pending approvals.
 */
export default function TopBar({ onMenu, pendingApprovals = 0 }) {
  const location = useLocation();
  const inConversation = location.pathname.startsWith("/c/");
  const [presence, setPresence] = useState({ state: "idle", label: "Ready" });

  useEffect(() => {
    const onPresence = (event) => {
      const detail = event.detail || {};
      setPresence({
        state: detail.state || "idle",
        label: detail.label || "Ready",
      });
    };
    window.addEventListener("biz-presence", onPresence);
    return () => window.removeEventListener("biz-presence", onPresence);
  }, []);

  // Any navigation resets to idle/Ready: a stale Typing… from a previous
  // chat must never linger before the owner asks anything here.
  useEffect(() => {
    setPresence({ state: "idle", label: "Ready" });
  }, [location.pathname]);

  return (
    <header className="relative z-30 flex h-[calc(3.75rem+env(safe-area-inset-top))] shrink-0 items-start justify-between pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] pt-[calc(0.65rem+env(safe-area-inset-top))] sm:px-6 lg:h-[4.25rem]">
      <button
        type="button"
        onClick={onMenu}
        aria-label={pendingApprovals > 0 ? `Open menu, ${pendingApprovals} pending approvals` : "Open menu"}
        aria-haspopup="dialog"
        className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition-transform active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:invisible"
      >
        <ColourfulHamburger className="h-11 w-11" />
        {pendingApprovals > 0 && (
          <span aria-hidden="true" className="absolute right-0 top-0 h-3 w-3 rounded-full bg-primary ring-2 ring-background" />
        )}
      </button>

      <Link
        to="/"
        aria-label="Biz home"
        className="biz-top-avatar absolute left-1/2 top-[calc(0.35rem+env(safe-area-inset-top))] flex -translate-x-1/2 flex-col items-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-full"
      >
        <span className="biz-top-avatar__ring">
          <BizAnimatedAvatar
            variant="hero"
            active={presence.state === "typing"}
            state={presence.state === "idle" ? undefined : presence.state}
            className="h-[76px] w-[76px] lg:h-[84px] lg:w-[84px]"
          />
        </span>
        {inConversation && (
          <span
            role="status"
            className="relative z-10 -mt-2 rounded-full border border-border bg-white px-3.5 py-1 text-[12px] font-medium leading-tight text-foreground shadow-[0_8px_24px_rgb(0_0_0/0.08)]"
          >
            {presence.label}
          </span>
        )}
      </Link>

      <span className="flex h-11 shrink-0 items-center"><PoweredByAlphatekx className="max-[380px]:px-2 max-[380px]:text-[9.5px]" /></span>
    </header>
  );
}
