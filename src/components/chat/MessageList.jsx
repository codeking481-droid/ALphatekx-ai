import React from "react";
import MessageItem from "@/components/chat/MessageItem";
import SponsoredCard from "@/components/chat/SponsoredCard";
import { wantsExactOnlyReply } from "@/lib/exact-only";
import { TypingIndicator } from "@/components/chat/JobProgress";

export default function MessageList({
  messages,
  thinking,
  showAds = false,
  ageConfirmed18 = null,
  onConfirmAge,
  onOptOutAds,
  hiddenMessageId = null,
  onApprovalDecision,
  onApprovalEdit,
  onApprovalDelete,
  onApprovalReissue,
  onRetry,
  retryDisabled = false,
}) {
  const latestAssistantIndex = messages.reduce(
    (found, message, index) => (
      message.role === "assistant" && message.content && !message.isTyping && message.id !== hiddenMessageId
        ? index
        : found
    ),
    -1,
  );
  const latestUserBeforeAnswer = latestAssistantIndex > 0
    ? [...messages.slice(0, latestAssistantIndex)].reverse().find((message) => message.role === "user")
    : null;
  return (
    <div className="space-y-7 sm:space-y-9">
      {messages.map((message, index) => (
        <React.Fragment key={message.id || `${message.role}-${index}`}>
          {message.id !== hiddenMessageId && (
            <MessageItem
              message={message}
              onApprovalDecision={onApprovalDecision}
              onApprovalEdit={onApprovalEdit}
              onApprovalDelete={onApprovalDelete}
              onApprovalReissue={onApprovalReissue}
              onRetry={onRetry}
              retryDisabled={retryDisabled}
              animateIn={index === messages.length - 1}
            />
          )}
          {showAds && index === latestAssistantIndex && (
            <SponsoredCard
              answerKey={String(message.id || index)}
              contextText={`${latestUserBeforeAnswer?.content || ""}\n${message.content || ""}`}
              ageConfirmed18={ageConfirmed18}
              suppressed={wantsExactOnlyReply(latestUserBeforeAnswer?.content || "") || Boolean(message.presentation || message.screenshot)}
              onConfirmAge={onConfirmAge}
              onOptOut={onOptOutAds}
            />
          )}
        </React.Fragment>
      ))}
      {thinking && <TypingIndicator showAvatar={false} />}
    </div>
  );
}
