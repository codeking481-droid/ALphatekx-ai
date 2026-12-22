import React from "react";

/** Shared content width for Home/composer and every PageContainer page. */
export const PAGE_WIDTH_CLASS = "max-w-3xl";

/**
 * @param {{
 *   title: string,
 *   description?: string,
 *   actions?: React.ReactNode,
 *   children: React.ReactNode
 * }} props
 */
export default function PageContainer({ title, description, actions, children }) {
  return (
    <div className="h-full overflow-y-auto">
      <div className={`mx-auto w-full ${PAGE_WIDTH_CLASS} px-4 pb-[calc(3rem+env(safe-area-inset-bottom))] pt-5 sm:px-8 sm:pt-10`}>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="font-heading text-[clamp(22px,6vw,28px)] font-semibold leading-[1.12] tracking-[-0.03em] text-foreground sm:text-[30px]">
              {title}
            </h1>
            {description && (
              <p className="mt-1.5 max-w-lg text-[13px] leading-relaxed text-muted-foreground">
                {description}
              </p>
            )}
          </div>
          {actions}
        </div>

        <div className="mt-6">{children}</div>
      </div>
    </div>
  );
}