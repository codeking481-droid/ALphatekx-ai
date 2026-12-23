import React from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import {
  Bot,
  Brain,
  CheckCircle2,
  Clock,
  Folder,
  Link2,
  PlusCircle,
  Search,
  Settings,
  Sparkles,
  X,
  Zap,
} from "lucide-react";
import Brand, { accountInitials } from "@/components/Brand";
import { useAuth } from "@/lib/AuthContext";
import { cn } from "@/lib/utils";

// Approved sidebar order, with Agents as the control-room entry.
// Every item is
// wired to an existing route; Search deep-links to History's search field.
const ITEMS = [
  { label: "New chat", to: "/", icon: PlusCircle },
  { label: "Search", to: "/history#search", icon: Search },
  { label: "Agents", to: "/agents", icon: Bot },
  { label: "Projects", to: "/projects", icon: Folder },
  { label: "Automations", to: "/automations", icon: Zap },
  { label: "History", to: "/history", icon: Clock },
  { label: "Connections", to: "/connections", icon: Link2 },
  { label: "Approvals", to: "/approvals", icon: CheckCircle2 },
  { label: "Skills", to: "/skills", icon: Sparkles },
  { label: "Memory", to: "/memory", icon: Brain },
  { label: "Settings", to: "/settings", icon: Settings },
];

function isActive(item, location) {
  if (item.label === "New chat") return location.pathname === "/";
  if (item.to === "/history#search") {
    return location.pathname === "/history" && location.hash === "#search";
  }
  if (item.to === "/history") {
    return location.pathname === "/history" && location.hash !== "#search";
  }
  return location.pathname === item.to;
}

export default function SidebarNav({ onNavigate, onClose, pendingApprovals = 0 }) {
  const { user } = useAuth();
  const location = useLocation();
  const name = user?.full_name || user?.name || "Your account";
  const email = user?.email || "Signed in";

  return (
    <div className="flex h-full min-h-0 flex-col bg-sidebar text-sidebar-foreground">
      <div className="biz-sidebar-head flex shrink-0 items-center justify-between gap-3 border-b border-border/60 px-5 pb-[clamp(0.5rem,1.8dvh,1rem)] pt-[clamp(0.75rem,2.4dvh,1.25rem)]">
        <Brand />
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close navigation"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-border/70 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="h-5 w-5" strokeWidth={1.7} />
          </button>
        )}
      </div>

      <nav aria-label="Biz" className="biz-sidebar-nav min-h-0 flex-1 overflow-y-auto px-3.5 py-3.5">
        <ul className="space-y-0.5">
          {ITEMS.map((item) => {
            const Icon = item.icon;
            const active = isActive(item, location);
            const badge = item.label === "Approvals" && pendingApprovals > 0 ? pendingApprovals : null;
            return (
              <li key={item.label}>
                <NavLink
                  to={item.to}
                  onClick={onNavigate}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "biz-sidebar-item flex min-h-[clamp(42px,5.9dvh,48px)] items-center gap-3 rounded-[14px] px-3.5 py-2 text-[clamp(14.5px,2.15dvh,15.5px)] font-medium tracking-[-0.01em] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    active
                      ? "bg-primary/[0.13] text-foreground"
                      : "text-foreground/90 hover:bg-accent/70 hover:text-foreground"
                  )}
                >
                  <Icon className={cn("h-[clamp(20px,3.1dvh,22px)] w-[clamp(20px,3.1dvh,22px)] shrink-0", active ? "text-primary" : "text-muted-foreground")} strokeWidth={1.7} aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate">{item.label}</span>
                  {badge !== null && (
                    <span
                      aria-label={`${badge} pending approval${badge === 1 ? "" : "s"}`}
                      className="flex h-6 min-w-6 shrink-0 items-center justify-center rounded-full bg-primary px-1.5 text-[11px] font-bold text-[#04120b]"
                    >
                      {badge > 99 ? "99+" : badge}
                    </span>
                  )}
                </NavLink>
              </li>
            );
          })}
        </ul>
      </nav>

      <div className="biz-sidebar-foot shrink-0 px-3.5 pb-[clamp(0.65rem,1.8dvh,1.1rem)] pt-2.5">
        <nav aria-label="About Biz" className="mb-2.5 flex flex-wrap gap-x-3.5 gap-y-1 px-1 text-[12px] font-medium text-muted-foreground">
          <Link to="/about" onClick={onNavigate} className="inline-block py-1 hover:text-foreground">About &amp; Contact</Link>
          <Link to="/advertise" onClick={onNavigate} className="inline-block py-1 hover:text-foreground">Advertise</Link>
          <Link to="/privacy" onClick={onNavigate} className="inline-block py-1 hover:text-foreground">Privacy</Link>
          <Link to="/terms" onClick={onNavigate} className="inline-block py-1 hover:text-foreground">Terms</Link>
        </nav>
        <Link
          to="/settings"
          onClick={onNavigate}
          aria-label={`Account settings for ${name}`}
          className="biz-sidebar-account flex items-center gap-3 rounded-[18px] border border-border/50 bg-card/60 px-3.5 py-3 shadow-[0_12px_32px_-20px_rgb(0_0_0/0.9)] transition-colors hover:border-primary/35 hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span
            aria-hidden="true"
            className="biz-sidebar-avatar flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#0b3d2a] text-[15px] font-bold tracking-wide text-white ring-1 ring-inset ring-primary/35"
          >
            {accountInitials(name === "Your account" ? "" : name, email === "Signed in" ? "" : email)}
          </span>
          <span className="min-w-0">
            <span className="block truncate text-[15px] font-semibold text-foreground">{name}</span>
            <span className="block truncate text-[12.5px] text-muted-foreground">{email}</span>
          </span>
        </Link>
      </div>
    </div>
  );
}
