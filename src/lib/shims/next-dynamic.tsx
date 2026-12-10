import React, { lazy, Suspense } from 'react'

export interface DynamicOptions {
  loading?: () => React.ReactNode
  ssr?: boolean
}

export default function dynamic<P extends Record<string, any> = Record<string, any>>(
  loader: () => Promise<{ default: React.ComponentType<P> }>,
  options?: DynamicOptions
) {
  const LazyComponent = lazy(loader) as React.ComponentType<any>

  return function DynamicComponent(props: P) {
    const fallback = options?.loading ? options.loading() : null
    return (
      <Suspense fallback={fallback}>
        <LazyComponent {...props} />
      </Suspense>
    )
  }
}
