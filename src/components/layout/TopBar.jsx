import React from "react";
import { Link, useLocation } from "react-router-dom";
import { Bell, Plus } from "lucide-react";
import { ColourfulHamburger, accountInitials } from "@/components/Brand";
import { useAuth } from "@/lib/AuthContext";
import BizAnimatedAvatar from "@/components/chat/BizAnimatedAvatar";

/**
 * Approved home/chat header: colourful hamburger + Biz on the left (opens menu on
 * mobile), bell + profile on the right. The bell is the real approvals /
 * task-notification inbox; the profile opens account settings. On an open
 * conversation the green "+ New chat" action from the chat mockup appears.
 */
export default function TopBar({ onMenu, pendingApprovals = 0 }) {
  const { user } = useAuth();
  const location = useLocation();
  const inConversation = location.pathname.startsWith("/c/");
  const name = user?.full_name || user?.name || "";
  const email = user?.email || "";

  return (
    <header className="flex h-[calc(clamp(3.5rem,8.5dvh,4.25rem)+env(safe-area-inset-top))] shrink-0 items-center justify-between gap-2 pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] pt-[env(safe-area-inset-top)] sm:gap-3 sm:px-6 lg:h-[4.5rem] lg:border-b lg:border-border/50">
      <button
        type="button"
        onClick={onMenu}
        aria-label="Open menu"
        aria-haspopup="dialog"
        className="flex min-w-0 items-center gap-2.5 rounded-2xl py-1 pr-2 text-left transition-transform active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:hidden"
      >
        <ColourfulHamburger className="h-11 w-11" />
        <span className="font-heading text-[27px] font-bold leading-none tracking-[-0.03em] text-foreground">Biz</span>
      </button>
      <span className="hidden min-w-0 items-center gap-2.5 lg:flex" aria-hidden="true">
        <BizAnimatedAvatar variant="typing" className="h-10 w-10 rounded-full ring-1 ring-primary/50" />
        <span className="text-[13px] font-medium tracking-[-0.01em] text-muted-foreground">Biz is here</span>
      </span>

      <div className="flex shrink-0 items-center gap-2 sm:gap-3">
        {inConversation && (
          <Link
            to="/"
            className="flex h-11 items-center gap-1.5 rounded-full px-2 text-[15px] font-semibold text-primary transition-colors hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:px-3 sm:text-base"
          >
            <Plus className="h-5 w-5" strokeWidth={2.2} aria-hidden="true" />
            New chat
          </Link>
        )}
        <Link
          to="/approvals"
          aria-label={
            pendingApprovals > 0
              ? `Notifications and approvals, ${pendingApprovals} pending`
              : "Notifications and approvals"
          }
          title="Notifications and approvals"
          className="relative flex h-10 w-10 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Bell className="h-6 w-6" strokeWidth={1.8} aria-hidden="true" />
          {pendingApprovals > 0 && (
            <span
              aria-hidden="true"
              className="absolute right-0.5 top-0.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-[#04120b] ring-2 ring-background"
            >
              {pendingApprovals > 99 ? "99+" : pendingApprovals}
            </span>
          )}
        </Link>
        <Link
          to="/settings"
          aria-label={name ? `Profile and settings for ${name}` : "Profile and settings"}
          title="Profile and settings"
          className="flex h-10 w-10 items-center justify-center rounded-full bg-[#123528] text-[12.5px] font-bold tracking-wide text-[#d9ffe9] ring-1 ring-primary/30 transition-transform hover:scale-[1.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span aria-hidden="true">{accountInitials(name, email)}</span>
        </Link>
      </div>
    </header>
  );
}
