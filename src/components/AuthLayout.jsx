import React from "react"
import { Link } from "react-router-dom"
import Brand from "@/components/Brand"

/**
 * @param {{
 *   icon?: import("lucide-react").LucideIcon,
 *   title: string,
 *   subtitle?: string,
 *   footer?: React.ReactNode,
 *   children: React.ReactNode
 * }} props
 */
export default function AuthLayout({ icon: Icon, title, subtitle, footer, children }) {
  return (
    <main className="biz-shell flex min-h-[100dvh] items-center justify-center overflow-y-auto bg-background px-4 py-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-5">
      <div className="w-full max-w-md">
        <Link to="/" className="mx-auto mb-[clamp(1rem,4dvh,2rem)] flex w-fit items-center gap-2 text-foreground" aria-label="Biz home">
<Brand />
        </Link>
        <section className="biz-glass rounded-[26px] p-5 sm:p-8">
          <div className="mb-6 text-center">
            {Icon && (
              <span className="mx-auto mb-4 flex h-10 w-10 items-center justify-center rounded-full bg-primary/[0.15] text-primary">
                <Icon className="h-5 w-5" strokeWidth={1.8} />
              </span>
            )}
            <h1 className="text-xl font-medium text-foreground">{title}</h1>
            {subtitle && <p className="mt-1.5 text-sm text-muted-foreground">{subtitle}</p>}
          </div>
          {children}
          {footer && <div className="mt-6 text-center text-sm text-muted-foreground">{footer}</div>}
        </section>
        <nav aria-label="About Biz" className="mt-5 flex flex-wrap justify-center gap-x-4 gap-y-1 text-[12.5px] font-medium text-muted-foreground">
          <Link to="/about" className="inline-block py-1 hover:text-foreground">About &amp; Contact</Link>
          <Link to="/advertise" className="inline-block py-1 hover:text-foreground">Advertise</Link>
          <Link to="/privacy" className="inline-block py-1 hover:text-foreground">Privacy</Link>
          <Link to="/terms" className="inline-block py-1 hover:text-foreground">Terms</Link>
        </nav>
        <p className="mt-2 text-center text-[12px] text-muted-foreground">Biz is free for everyone. Sponsored cards help support it.</p>
      </div>
    </main>
  )
}
