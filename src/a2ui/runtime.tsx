/**
 * The heavy A2UI runtime surface renderer. Imported only through a dynamic
 * `import()` from SurfaceHost after the first surface event arrives, so
 * `@a2ui` and its transitive dependencies stay in the lazy `a2ui-vendor`
 * chunk and out of the eager startup bundle.
 */
import { useMemo } from 'react'
import { MessageProcessor } from '@a2ui/web_core'
import { A2uiSurface, MarkdownComponentContext } from '@a2ui/react'
import type { A2uiSurfaceEvent } from '@/types/a2ui'
import { toProcessableMessages } from './adapter'
import { rendererCatalog } from './catalog'
import { SafeMarkdown } from './components'
import { handleActionRecorded } from './actions'

export function A2uiSurfaceList({ events }: { events: A2uiSurfaceEvent[] }) {
  const surfaces = useMemo(
    () =>
      events.flatMap((event) => {
        const processor = new MessageProcessor([rendererCatalog], handleActionRecorded)
        processor.processMessages(toProcessableMessages(event.surface.messages))
        return Array.from(processor.model.surfacesMap.values())
      }),
    [events],
  )
  return (
    <MarkdownComponentContext.Provider value={SafeMarkdown}>
      {surfaces.map((surface) => (
        <A2uiSurface key={surface.id} surface={surface} />
      ))}
    </MarkdownComponentContext.Provider>
  )
}
