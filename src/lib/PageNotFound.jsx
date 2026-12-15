import { useLocation } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { api } from '@/api/client'

export default function PageNotFound() {
  const location = useLocation()
  const pageName = location.pathname.substring(1)
  const { data: user } = useQuery({ queryKey: ['user'], queryFn: api.auth.me, retry: false })

  return (
    <div className="min-h-[100dvh] flex items-center justify-center p-6 bg-background text-foreground">
      <div className="max-w-md w-full text-center space-y-6">
        <div className="space-y-2">
          <h1 className="text-7xl font-light text-muted-foreground/50">404</h1>
          <div className="h-0.5 w-16 bg-primary/40 mx-auto"></div>
        </div>
        <div className="space-y-3">
          <h2 className="text-2xl font-medium text-foreground">Page Not Found</h2>
          <p className="text-muted-foreground leading-relaxed">
            The page <span className="font-medium text-foreground">"{pageName}"</span> could not be found in this application.
          </p>
        </div>
        {user?.role === 'admin' && (
          <div className="mt-8 p-4 bg-muted rounded-lg border border-border text-left text-sm text-muted-foreground">
            This page has not been implemented yet.
          </div>
        )}
        <div className="pt-6">
          <button
            onClick={() => { window.location.href = '/' }}
            className="inline-flex items-center px-4 py-2 text-sm font-medium text-primary bg-card border border-border rounded-lg hover:bg-accent hover:border-primary/40 transition-colors duration-200 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-ring"
          >
            Go Home
          </button>
        </div>
      </div>
    </div>
  )
}
