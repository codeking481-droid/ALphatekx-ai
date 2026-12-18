import React, { useMemo, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Eye, EyeOff } from "lucide-react";
import { cn } from "@/lib/utils";
import { buildCodePreviewDocument } from "@/lib/code-preview";

/**
 * @param {{ content: string, className?: string, enableCodePreview?: boolean }} props
 */
export default function Markdown({ content, className, enableCodePreview = false }) {
  const [codePreviewOpen, setCodePreviewOpen] = useState(false);
  const previewDocument = useMemo(
    () => enableCodePreview ? buildCodePreviewDocument(content) : null,
    [content, enableCodePreview]
  );

  return (
    <div className={cn("break-words text-[15.5px] leading-[1.65] tracking-[-0.005em] text-foreground/90 sm:text-[16px]", className)}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          p: ({ children }) => <p className="mb-3 whitespace-pre-wrap last:mb-0">{children}</p>,
          ul: ({ children }) => <ul className="mb-3 list-disc space-y-1.5 pl-5 last:mb-0">{children}</ul>,
          ol: ({ children }) => <ol className="mb-3 list-decimal space-y-1.5 pl-5 last:mb-0">{children}</ol>,
          li: ({ children }) => <li className="pl-0.5">{children}</li>,
          table: ({ children }) => (
            <div className="mb-4 max-w-full overflow-x-auto rounded-xl border border-border/70 last:mb-0">
              <table className="w-full border-collapse text-left text-[12.5px] leading-relaxed sm:text-[13px]">
                {children}
              </table>
            </div>
          ),
          thead: ({ children }) => <thead className="bg-muted/70 text-foreground">{children}</thead>,
          tbody: ({ children }) => <tbody className="divide-y divide-border/60">{children}</tbody>,
          tr: ({ children }) => <tr className="transition-colors hover:bg-accent/50">{children}</tr>,
          th: ({ children }) => (
            <th className="break-words border-b border-border/70 px-2 py-2 font-semibold sm:px-3 sm:py-2.5">{children}</th>
          ),
          td: ({ children }) => (
            <td className="break-words border-b border-border/50 px-2 py-2 align-top last:border-b-0 sm:px-3 sm:py-2.5">{children}</td>
          ),
          h1: ({ children }) => (
            <h3 className="mb-2 mt-6 text-[18px] font-semibold tracking-[-0.02em] text-foreground first:mt-0">
              {children}
            </h3>
          ),
          h2: ({ children }) => (
            <h3 className="mb-2 mt-5 text-[16.5px] font-semibold tracking-[-0.02em] text-foreground first:mt-0">
              {children}
            </h3>
          ),
          h3: ({ children }) => (
            <h4 className="mb-2 mt-4 text-[15px] font-semibold tracking-tight text-foreground first:mt-0">
              {children}
            </h4>
          ),
          a: ({ children, href }) => (
            <a
              href={href}
              target="_blank"
              rel="noreferrer"
              className="text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary"
            >
              {children}
            </a>
          ),
          img: ({ src, alt }) => /^\/api\/files\/[a-f0-9-]{36}\/preview$/i.test(src || "")
            ? (
              <img
                src={src}
                alt={alt || "Generated image"}
                loading="lazy"
                decoding="async"
                className="my-3 max-h-[32rem] max-w-full rounded-xl border border-border/70 object-contain"
              />
            )
            : null,
          blockquote: ({ children }) => (
            <blockquote className="my-3 border-l-2 border-border pl-4 text-muted-foreground">
              {children}
            </blockquote>
          ),
          hr: () => <hr className="my-5 border-border/70" />,
          strong: ({ children }) => <strong className="font-semibold text-foreground">{children}</strong>,
          code: ({ className: codeClass, children }) => (
            <code
              className={cn(
                "font-mono text-[13px]",
                !codeClass && "rounded-[5px] bg-muted px-1.5 py-0.5"
              )}
            >
              {children}
            </code>
          ),
          pre: ({ children }) => (
            <pre className="mb-3 overflow-x-auto whitespace-pre-wrap break-words rounded-xl border border-border/80 bg-card/70 p-3 text-[12.5px] leading-6 last:mb-0 sm:p-4 sm:text-[13px]">
              {children}
            </pre>
          ),
        }}
      >
        {content}
      </ReactMarkdown>
      {previewDocument && (
        <section className="mt-4 overflow-hidden rounded-xl border border-border/70 bg-card/60">
          <div className="flex flex-wrap items-center justify-between gap-3 px-3 py-2">
            <p className="text-xs text-muted-foreground">
              Isolated preview · network access blocked
            </p>
            <button
              type="button"
              aria-expanded={codePreviewOpen}
              onClick={() => setCodePreviewOpen((open) => !open)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border px-2.5 text-xs font-medium text-foreground hover:bg-accent"
            >
              {codePreviewOpen ? (
                <EyeOff className="h-3.5 w-3.5" strokeWidth={1.7} />
              ) : (
                <Eye className="h-3.5 w-3.5" strokeWidth={1.7} />
              )}
              {codePreviewOpen ? "Hide preview" : "Preview code"}
            </button>
          </div>
          {codePreviewOpen && (
            <iframe
              title="HTML, CSS, and JavaScript code preview"
              srcDoc={previewDocument}
              sandbox="allow-scripts"
              referrerPolicy="no-referrer"
              className="h-80 w-full border-t border-border/70 bg-white"
            />
          )}
        </section>
      )}
    </div>
  );
}