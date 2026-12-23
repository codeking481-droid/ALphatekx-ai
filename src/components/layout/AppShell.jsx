import React, { useEffect, useState } from "react";
import { Outlet, useLocation } from "react-router-dom";
import SidebarNav from "@/components/layout/SidebarNav";
import MobileDrawer from "@/components/layout/MobileDrawer";
import TopBar from "@/components/layout/TopBar";
import { api } from "@/api/client";
import { isUiPreview } from "@/lib/ui-preview";
import { approvalState } from "@/lib/approval-state";

export default function AppShell() {
  const [menuOpen, setMenuOpen] = useState(false);
  const [pendingApprovals, setPendingApprovals] = useState(0);
  const location = useLocation();
  const uiPreview = isUiPreview();

  useEffect(() => {
    setMenuOpen(false);
  }, [location.pathname]);

  // Real pending-approval count for the bell/sidebar badges. Failures stay
  // silent (badge simply hides) rather than inventing a number.
  useEffect(() => {
    if (uiPreview) return undefined;
    let active = true;
    const load = () => {
      api.approvals.list()
        .then(({ items = [], counts }) => {
          if (!active) return;
          setPendingApprovals(counts?.pending ??
            items.filter((item) => approvalState(item).pending).length);
        })
        .catch(() => {
          if (active) setPendingApprovals(0);
        });
    };
    load();
    const timer = window.setInterval(load, 30_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [uiPreview, location.pathname]);

  return (
    <div className="biz-shell flex h-[100dvh] w-full overflow-hidden bg-background text-foreground">
      <aside className="hidden w-[272px] shrink-0 border-r border-border/50 bg-sidebar xl:w-[288px] lg:block">
        <SidebarNav pendingApprovals={pendingApprovals} />
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar onMenu={() => setMenuOpen(true)} pendingApprovals={pendingApprovals} />
        {uiPreview && (
          <div
            role="status"
            className="shrink-0 border-b border-primary/10 bg-primary/[0.05] px-4 pb-2 pt-9 text-center text-[11px] leading-relaxed text-muted-foreground"
          >
            UI preview only. Connect the local API to use chat and account features.
          </div>
        )}
        <main className={`min-h-0 flex-1 overflow-y-auto overflow-x-hidden ${uiPreview ? "pt-2" : "pt-8 lg:pt-9"}`}>
          <Outlet />
        </main>
      </div>

      <MobileDrawer
        open={menuOpen}
        onOpenChange={setMenuOpen}
        pendingApprovals={pendingApprovals}
      />
    </div>
  );
}
