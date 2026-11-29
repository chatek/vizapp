import { useEffect, useState } from 'react'

/**
 * The current composed show id — a `VizshowShow.id`, not the latest build id.
 * The People tab puts it in the Share Show intent; with no show, Share Show is
 * disabled ("open a show first"). Tolerant of a shell without the vizshow
 * bridge: null, never a throw.
 */
export function useCurrentShow(): string | null {
  const [showId, setShowId] = useState<string | null>(null)
  useEffect(() => {
    const api = window.prime?.vizshow
    if (!api || typeof api.shows !== 'function') return
    let live = true
    void api.shows()
      .then((snapshot) => { if (live) setShowId(snapshot.latest?.id ?? null) })
      .catch(() => undefined)
    const unsubscribe = typeof api.onShowsChanged === 'function'
      ? api.onShowsChanged((snapshot) => {
        if (live) setShowId(snapshot.latest?.id ?? null)
      })
      : () => undefined
    return () => {
      live = false
      unsubscribe()
    }
  }, [])
  return showId
}
