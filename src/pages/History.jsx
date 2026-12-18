import React, { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Check, Loader2, MessageSquare, Plus, Search, Trash2, X } from "lucide-react";

import PageContainer from "@/components/layout/PageContainer";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { api } from "@/api/client";

function dayGroup(dateString) {
  const date = new Date(dateString);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const diff = Math.round((today.getTime() - day.getTime()) / 86400000);
  if (diff <= 0) return "Today";
  if (diff === 1) return "Yesterday";
  if (diff <= 7) return "Previous 7 days";
  return "Earlier";
}

const GROUP_ORDER = ["Today", "Yesterday", "Previous 7 days", "Earlier"];
const LONG_PRESS_MS = 480;

function timeLabel(dateString) {
  return new Date(dateString).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
}

export default function History() {
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [cursor, setCursor] = useState(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [selectingAll, setSelectingAll] = useState(false);
  const [confirmBulkOpen, setConfirmBulkOpen] = useState(false);
  const [deletingBulk, setDeletingBulk] = useState(false);
  const longPressRef = useRef(null);
  const suppressClickUntilRef = useRef(0);

  useEffect(() => {
    if (window.location.hash === "#search") {
      document.getElementById("search")?.focus({ preventScroll: true });
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError("");
    setSelectionMode(false);
    setSelectedIds(new Set());

    api.conversations.list({ search: query })
      .then((page) => {
        if (!alive) return;
        setItems(page.items || []);
        setCursor(page.next_cursor || null);
      })
      .catch((requestError) => {
        if (alive) setError(requestError.message || "Conversation history couldn't be loaded.");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });

    return () => {
      alive = false;
    };
  }, [query]);

  const cancelSelection = useCallback(() => {
    setSelectionMode(false);
    setSelectedIds(new Set());
    setConfirmBulkOpen(false);
  }, []);

  useEffect(() => {
    if (!selectionMode) return undefined;
    const onKeyDown = (event) => {
      if (event.key === "Escape" && !deletingBulk) cancelSelection();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectionMode, deletingBulk, cancelSelection]);

  const loadMore = async () => {
    if (!cursor) return;
    setLoadingMore(true);
    setError("");
    try {
      const page = await api.conversations.list({ search: query, cursor });
      setItems((prev) => [...prev, ...(page.items || [])]);
      setCursor(page.next_cursor || null);
    } catch (requestError) {
      setError(requestError.message || "Older conversations couldn't be loaded.");
    } finally {
      setLoadingMore(false);
    }
  };

  const remove = async (id) => {
    setError("");
    setNotice("");
    try {
      await api.conversations.delete(id);
      setItems((prev) => prev.filter((item) => item.id !== id));
      setNotice("Conversation deleted.");
    } catch (requestError) {
      setError(requestError.message || "This conversation couldn't be deleted.");
    }
  };

  const toggleSelected = useCallback((id) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const enterSelection = useCallback((id) => {
    setSelectionMode(true);
    setSelectedIds((prev) => new Set(prev).add(id));
    setNotice("");
    if (navigator.vibrate) navigator.vibrate(12);
  }, []);

  const clearLongPress = () => {
    if (longPressRef.current?.timer) clearTimeout(longPressRef.current.timer);
    longPressRef.current = null;
  };

  const startLongPress = (event, id) => {
    if (selectionMode || event.button > 0) return;
    clearLongPress();
    const startX = event.clientX;
    const startY = event.clientY;
    const timer = setTimeout(() => {
      suppressClickUntilRef.current = Date.now() + 700;
      enterSelection(id);
      longPressRef.current = null;
    }, LONG_PRESS_MS);
    longPressRef.current = { timer, startX, startY };
  };

  const moveLongPress = (event) => {
    const press = longPressRef.current;
    if (!press) return;
    if (Math.abs(event.clientX - press.startX) > 10 || Math.abs(event.clientY - press.startY) > 10) {
      clearLongPress();
    }
  };

  const selectAll = async () => {
    if (selectingAll) return;
    setError("");
    setSelectingAll(true);
    try {
      let allItems = items;
      let nextCursor = cursor;
      // Select every matching chat, not only the first loaded page.
      while (nextCursor && allItems.length < 500) {
        const page = await api.conversations.list({ search: query, cursor: nextCursor });
        const pageItems = page.items || [];
        const known = new Set(allItems.map((item) => item.id));
        allItems = [...allItems, ...pageItems.filter((item) => !known.has(item.id))];
        nextCursor = page.next_cursor || null;
      }
      setItems(allItems);
      setCursor(nextCursor);
      setSelectedIds(new Set(allItems.slice(0, 500).map((item) => item.id)));
      if (allItems.length > 500) {
        setNotice("First 500 chats selected. Delete these, then select all again for the rest.");
      }
    } catch (requestError) {
      setError(requestError.message || "All conversations couldn't be selected.");
    } finally {
      setSelectingAll(false);
    }
  };

  const removeSelected = async () => {
    const ids = [...selectedIds];
    if (!ids.length || deletingBulk) return;
    setDeletingBulk(true);
    setError("");
    setNotice("");
    try {
      const result = await api.conversations.bulkDelete(ids);
      const deletedIds = new Set(result.deleted_ids || []);
      const skipped = result.skipped || [];
      setItems((prev) => prev.filter((item) => !deletedIds.has(item.id)));
      if (skipped.length) {
        setSelectedIds(new Set(skipped.map((item) => item.id)));
        setSelectionMode(true);
        setNotice(
          `${deletedIds.size} deleted. ${skipped.length} kept because Biz is still working there; cancellation was requested.`,
        );
      } else {
        cancelSelection();
        setNotice(`${deletedIds.size} conversation${deletedIds.size === 1 ? "" : "s"} deleted.`);
      }
      setConfirmBulkOpen(false);
    } catch (requestError) {
      setError(requestError.message || "Selected conversations couldn't be deleted.");
    } finally {
      setDeletingBulk(false);
    }
  };

  const grouped = items.reduce((acc, item) => {
    const label = dayGroup(item.updated_date || item.created_date);
    acc[label] = acc[label] || [];
    acc[label].push(item);
    return acc;
  }, {});

  const selectedCount = selectedIds.size;
  const allLoadedSelected = items.length > 0 && items.every((item) => selectedIds.has(item.id)) && !cursor;

  return (
    <PageContainer
      title="History"
      description="Every conversation you've had with Biz, kept for you to return to. Hold a chat to select several."
      actions={
        <div className="flex items-center gap-2">
          {items.length > 0 && !selectionMode && (
            <button
              type="button"
              onClick={() => setSelectionMode(true)}
              className="rounded-xl border border-border/80 px-3.5 py-2 text-[13px] font-medium text-foreground/90 transition-colors hover:bg-accent"
            >
              Select
            </button>
          )}
          <Link
            to="/"
            className="flex items-center gap-2 rounded-xl border border-border/80 px-3.5 py-2 text-[13px] font-medium text-foreground/90 transition-colors hover:bg-accent"
          >
            <Plus className="h-4 w-4" strokeWidth={1.8} />
            New chat
          </Link>
        </div>
      }
    >
      <div className="relative">
        <Search
          className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
          strokeWidth={1.8}
        />
        <input
          id="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search conversations"
          aria-label="Search conversations"
          className="h-10 w-full rounded-xl border border-border/80 bg-transparent pl-10 pr-10 text-[14px] text-foreground placeholder:text-muted-foreground/70 focus:border-border focus:outline-none focus:ring-2 focus:ring-ring/15"
        />
        {search && (
          <button
            type="button"
            onClick={() => setSearch("")}
            aria-label="Clear search"
            className="absolute right-2.5 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <X className="h-3.5 w-3.5" strokeWidth={2} />
          </button>
        )}
      </div>

      {selectionMode && (
        <div className="sticky top-3 z-20 mt-4 flex flex-wrap items-center gap-2 rounded-2xl border border-border/80 bg-card/95 px-3 py-2.5 shadow-[0_12px_36px_rgba(0,0,0,0.10)] backdrop-blur">
          <button
            type="button"
            onClick={cancelSelection}
            disabled={deletingBulk}
            className="flex items-center gap-1.5 rounded-lg px-2.5 py-2 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
          >
            <X className="h-4 w-4" strokeWidth={1.9} />
            Cancel
          </button>
          <span className="min-w-24 text-[13.5px] font-semibold text-foreground" aria-live="polite">
            {selectedCount} selected
          </span>
          <div className="ml-auto flex items-center gap-2">
            <button
              type="button"
              onClick={allLoadedSelected ? () => setSelectedIds(new Set()) : selectAll}
              disabled={selectingAll || deletingBulk || items.length === 0}
              className="flex items-center gap-1.5 rounded-lg border border-border/80 px-3 py-2 text-[13px] font-medium transition-colors hover:bg-accent disabled:opacity-50"
            >
              {selectingAll && <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.8} />}
              {allLoadedSelected ? "Deselect all" : "Select all"}
            </button>
            <button
              type="button"
              onClick={() => setConfirmBulkOpen(true)}
              disabled={selectedCount === 0 || deletingBulk}
              className="flex items-center gap-1.5 rounded-lg bg-destructive px-3 py-2 text-[13px] font-semibold text-destructive-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
            >
              <Trash2 className="h-3.5 w-3.5" strokeWidth={1.9} />
              Delete{selectedCount ? ` (${selectedCount})` : ""}
            </button>
          </div>
        </div>
      )}

      <AlertDialog open={confirmBulkOpen} onOpenChange={(open) => !deletingBulk && setConfirmBulkOpen(open)}>
        <AlertDialogContent className="border-border/80 bg-card">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-[17px] font-medium">
              Delete {selectedCount} conversation{selectedCount === 1 ? "" : "s"}?
            </AlertDialogTitle>
            <AlertDialogDescription className="text-[13.5px] text-muted-foreground">
              The selected chats and all of their messages will be permanently removed. Pending approvals in those chats will be expired, and queued work will be cancelled. A chat Biz is actively working in will be kept until that work stops.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="border-border/80" disabled={deletingBulk}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(event) => {
                event.preventDefault();
                removeSelected();
              }}
              disabled={deletingBulk || selectedCount === 0}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {deletingBulk ? "Deleting…" : `Delete ${selectedCount}`}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <div className="mt-7">
        {error && <p className="mb-4 rounded-lg border border-destructive/25 bg-destructive/[0.06] px-3 py-2 text-sm text-destructive">{error}</p>}
        {notice && <p className="mb-4 rounded-lg border border-border/80 bg-accent/50 px-3 py-2 text-sm text-foreground" aria-live="polite">{notice}</p>}
        {loading ? (
          <div className="flex justify-center py-16 text-muted-foreground">
            <Loader2 className="h-5 w-5 animate-spin" strokeWidth={1.8} />
          </div>
        ) : items.length === 0 ? (
          <div className="rounded-2xl border border-border/70 px-6 py-14 text-center">
            <MessageSquare className="mx-auto h-5 w-5 text-muted-foreground/70" strokeWidth={1.6} />
            <p className="mt-4 text-[14px] text-foreground">
              {query ? "No conversations match that search." : "No conversations yet."}
            </p>
            <p className="mt-1.5 text-[13px] text-muted-foreground">
              {query ? "Try a different word or phrase." : "Start a chat and it will appear here."}
            </p>
          </div>
        ) : (
          <div className="space-y-7">
            {GROUP_ORDER.filter((label) => grouped[label]?.length).map((label) => (
              <div key={label}>
                <h3 className="px-3 text-[11px] font-medium uppercase tracking-[0.14em] text-muted-foreground/70">
                  {label}
                </h3>
                <div className="mt-2 space-y-0.5">
                  {grouped[label].map((item) => {
                    const selected = selectedIds.has(item.id);
                    const rowContent = (
                      <>
                        {selectionMode ? (
                          <span
                            aria-hidden="true"
                            className={`absolute left-3 top-3 flex h-5 w-5 items-center justify-center rounded-full border transition-colors ${selected ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background text-transparent"}`}
                          >
                            <Check className="h-3.5 w-3.5" strokeWidth={2.4} />
                          </span>
                        ) : (
                          <MessageSquare className="absolute left-3 top-3 h-4 w-4 text-muted-foreground/80" strokeWidth={1.6} />
                        )}
                        <span className="min-w-0 flex-1 text-left">
                          <span className="flex items-baseline justify-between gap-4">
                            <span className="truncate text-[14px] font-medium text-foreground">{item.title}</span>
                            <span className="shrink-0 text-[11.5px] text-muted-foreground/80">
                              {timeLabel(item.updated_date || item.created_date)}
                            </span>
                          </span>
                          <span className="mt-0.5 block truncate text-[12.5px] text-muted-foreground">
                            {item.last_message || `${item.message_count || 0} messages`}
                          </span>
                        </span>
                      </>
                    );
                    return (
                      <div key={item.id} className="group relative">
                        {selectionMode ? (
                          <button
                            type="button"
                            aria-pressed={selected}
                            aria-label={`${selected ? "Deselect" : "Select"} ${item.title}`}
                            onClick={() => toggleSelected(item.id)}
                            className={`flex w-full select-none items-start gap-3 rounded-xl py-2.5 pl-11 pr-4 text-left transition-colors ${selected ? "bg-primary/[0.08] ring-1 ring-inset ring-primary/25" : "hover:bg-accent/70"}`}
                          >
                            {rowContent}
                          </button>
                        ) : (
                          <Link
                            to={`/c/${item.id}`}
                            onPointerDown={(event) => startLongPress(event, item.id)}
                            onPointerMove={moveLongPress}
                            onPointerUp={clearLongPress}
                            onPointerCancel={clearLongPress}
                            onPointerLeave={clearLongPress}
                            onContextMenu={(event) => event.preventDefault()}
                            onClick={(event) => {
                              if (Date.now() < suppressClickUntilRef.current) event.preventDefault();
                            }}
                            className="flex touch-pan-y select-none items-start gap-3 rounded-xl py-2.5 pl-11 pr-12 transition-colors hover:bg-accent/70 [-webkit-touch-callout:none]"
                          >
                            {rowContent}
                          </Link>
                        )}

                        {!selectionMode && (
                          <AlertDialog>
                            <AlertDialogTrigger asChild>
                              <button
                                type="button"
                                aria-label={`Delete ${item.title}`}
                                className="absolute right-2 top-2.5 flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-all hover:bg-background hover:text-destructive focus:opacity-100 group-hover:opacity-100 max-md:opacity-60"
                              >
                                <Trash2 className="h-3.5 w-3.5" strokeWidth={1.8} />
                              </button>
                            </AlertDialogTrigger>
                            <AlertDialogContent className="border-border/80 bg-card">
                              <AlertDialogHeader>
                                <AlertDialogTitle className="text-[17px] font-medium">
                                  Delete this conversation?
                                </AlertDialogTitle>
                                <AlertDialogDescription className="text-[13.5px] text-muted-foreground">
                                  “{item.title}” and all of its messages will be permanently removed.
                                </AlertDialogDescription>
                              </AlertDialogHeader>
                              <AlertDialogFooter>
                                <AlertDialogCancel className="border-border/80">Cancel</AlertDialogCancel>
                                <AlertDialogAction
                                  onClick={() => remove(item.id)}
                                  className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                                >
                                  Delete
                                </AlertDialogAction>
                              </AlertDialogFooter>
                            </AlertDialogContent>
                          </AlertDialog>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}

            {cursor && (
              <div className="flex justify-center pt-2">
                <button
                  type="button"
                  onClick={loadMore}
                  disabled={loadingMore}
                  className="flex items-center gap-2 rounded-xl border border-border/80 px-4 py-2 text-[13px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-60"
                >
                  {loadingMore && <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.8} />}
                  Load older conversations
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </PageContainer>
  );
}
