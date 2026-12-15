import React, { useState } from "react";
import { X } from "lucide-react";
import MessageItem from "@/components/chat/MessageItem";
import { TypingIndicator } from "@/components/chat/JobProgress";

function Promotion({ onDismiss }) {
  return (
    <aside className="biz-glass rounded-[20px] px-3.5 py-3 text-xs">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="font-medium text-foreground">Ad · Biz Pro</p>
          <p className="mt-1 text-muted-foreground">Explore faster AI and an ad-free experience.</p>
          <a href="/settings" className="mt-2 inline-block font-medium text-primary hover:underline">Learn more</a>
        </div>
        <button type="button" aria-label="Dismiss promotion" onClick={onDismiss} className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </aside>
  );
}


export default function MessageList({
  messages,
  thinking,
  showAds = false,
  hiddenMessageId = null,
  onApprovalDecision,
  onApprovalEdit,
  onRetry,
  retryDisabled = false,
}) {
  const [adsDismissed, setAdsDismissed] = useState(false);
  return (
    <div className="space-y-6 sm:space-y-7">
      {messages.map((message, index) => (
        <React.Fragment key={message.id || `${message.role}-${index}`}>
          {message.id !== hiddenMessageId && (
            <MessageItem
              message={message}
              onApprovalDecision={onApprovalDecision}
              onApprovalEdit={onApprovalEdit}
              onRetry={onRetry}
              retryDisabled={retryDisabled}
              animateIn={index === messages.length - 1}
            />
          )}
          {showAds && !adsDismissed && (index + 1) % 10 === 0 && (
            <Promotion onDismiss={() => setAdsDismissed(true)} />
          )}
        </React.Fragment>
      ))}
      {thinking && <TypingIndicator />}
    </div>
  );
}
