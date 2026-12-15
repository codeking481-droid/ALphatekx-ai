import React from "react";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import SidebarNav from "@/components/layout/SidebarNav";

export default function MobileDrawer({ open, onOpenChange, pendingApprovals = 0 }) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="left"
        hideClose
        className="w-[min(88vw,340px)] max-w-[340px] border-r border-border/70 bg-sidebar p-0 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] shadow-[24px_0_64px_-24px_rgb(0_0_0/0.9)]"
      >
        <SheetTitle className="sr-only">Biz navigation</SheetTitle>
        <SheetDescription className="sr-only">
          New chat, search, projects, automations, history, connections, approvals, skills, memory and settings.
        </SheetDescription>
        <SidebarNav
          onNavigate={() => onOpenChange(false)}
          onClose={() => onOpenChange(false)}
          pendingApprovals={pendingApprovals}
        />
      </SheetContent>
    </Sheet>
  );
}
