import React, { lazy, Suspense } from 'react'
import { useToolRequest } from './toolEvents'

const Panel = lazy(() => import('./toolPanel').then(module => ({ default: module.ToolPanel })))

export function ToolsHost() {
  const request = useToolRequest()
  if (!request) return null
  return <Suspense fallback={null}><Panel {...request}/></Suspense>
}
