/**
 * The renderer catalog: the pinned VizMaster catalog id, the eight basic v1
 * components, and the six local VizMaster implementations from components.tsx.
 */
import { Catalog } from '@a2ui/web_core'
import {
  A2uiButton,
  A2uiCard,
  A2uiColumn,
  A2uiDivider,
  A2uiList,
  A2uiRow,
  A2uiText,
  A2uiTextField,
} from '@a2ui/web_core/catalogs/basic/v1'
import type { ReactCatalogComponent } from '@a2ui/react'
import {
  Callout,
  FollowUp,
  Heading,
  PersonCard,
  PromptTip,
  VIZMASTER_CATALOG_ID,
  VIZMASTER_CATALOG_VERSION,
  VizShowCard,
} from './components'

export const rendererCatalog: Catalog<ReactCatalogComponent> = new Catalog(
  VIZMASTER_CATALOG_ID,
  VIZMASTER_CATALOG_VERSION,
  [
    A2uiColumn,
    A2uiRow,
    A2uiCard,
    A2uiList,
    A2uiText,
    A2uiButton,
    A2uiTextField,
    A2uiDivider,
    Heading,
    VizShowCard,
    PersonCard,
    PromptTip,
    Callout,
    FollowUp,
  ],
)
