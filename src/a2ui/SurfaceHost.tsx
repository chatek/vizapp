/**
 * Lightweight A2UI host for the transcript. Module scope imports only types
 * and React; the heavy runtime module loads dynamically after the first
 * surface event, keeping `@a2ui` out of the initial bundle.
 */
import { useEffect, useState, type ComponentType } from 'react'
import type { A2uiSurfaceEvent } from '@/types/a2ui'
import './a2ui.css'

interface PrimeA2uiApi {
  onSurfaces(callback: (event: A2uiSurfaceEvent) => void): () => void
}

function getA2uiApi(): PrimeA2uiApi | undefined {
  const prime = (window as unknown as Record<string, unknown>).prime
  if (!prime || typeof prime !== 'object' || !('a2ui' in prime)) return undefined
  const a2ui = prime.a2ui as PrimeA2uiApi | undefined
  return typeof a2ui?.onSurfaces === 'function' ? a2ui : undefined
}

export function A2uiSurfaceHost() {
  const [events, setEvents] = useState<A2uiSurfaceEvent[]>([])
  const [SurfaceList, setSurfaceList] = useState<ComponentType<{ events: A2uiSurfaceEvent[] }> | null>(null)

  useEffect(() => {
    const api = getA2uiApi()
    if (!api?.onSurfaces) return
    return api.onSurfaces((event) => setEvents((previous) => [...previous, event]))
  }, [])

  const hasSurface = events.length > 0
  useEffect(() => {
    if (!hasSurface || SurfaceList) return
    let cancelled = false
    void import('./runtime').then((module) => {
      if (!cancelled) setSurfaceList(() => module.A2uiSurfaceList)
    })
    return () => {
      cancelled = true
    }
  }, [hasSurface, SurfaceList])

  if (!SurfaceList || !hasSurface) return null
  return (
    <section className="a2ui-host" aria-label="A2UI surface">
      <SurfaceList events={events} />
    </section>
  )
}
