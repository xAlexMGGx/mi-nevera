// Tutorial (SPEC §17, fase 9): un recorrido por las pantallas de verdad. Cada paso resalta un
// elemento con `data-tour="…"`; si no está (por ejemplo, la barra de vistas con la nevera vacía),
// el globo sale en el centro. Lo que necesita productos se explica con un ejemplo dentro del globo.

export const tourSections = ['inventory', 'alerts', 'shopping', 'recipes', 'settings'] as const
export type TourSection = (typeof tourSections)[number]

export const tourStepIds = [
  'welcome',
  'house',
  'search',
  'zones',
  'views',
  'product',
  'add',
  'undo',
  'alerts',
  'shopping',
  'shoppingTab',
  'recipes',
  'recipeActions',
  'settings',
  'end',
] as const
export type TourStepId = (typeof tourStepIds)[number]

export interface TourStep {
  id: TourStepId
  /** null: la bienvenida y el final, que no son de ninguna pantalla. */
  section: TourSection | null
  route: string
  /** El elemento con data-tour que se resalta; null, un globo en el centro. */
  target: string | null
  /** Un ejemplo dentro del globo, para lo que necesita productos. */
  example?: 'product' | 'undo'
}

export const tourSteps: readonly TourStep[] = [
  { id: 'welcome', section: null, route: '/', target: null },
  { id: 'house', section: 'inventory', route: '/', target: 'house' },
  { id: 'search', section: 'inventory', route: '/', target: 'search' },
  { id: 'zones', section: 'inventory', route: '/', target: 'zones' },
  { id: 'views', section: 'inventory', route: '/', target: 'views' },
  { id: 'product', section: 'inventory', route: '/', target: null, example: 'product' },
  { id: 'add', section: 'inventory', route: '/', target: 'add' },
  { id: 'undo', section: 'inventory', route: '/', target: null, example: 'undo' },
  { id: 'alerts', section: 'alerts', route: '/alerts', target: 'tab-alerts' },
  { id: 'shopping', section: 'shopping', route: '/shopping', target: 'shopping-add' },
  { id: 'shoppingTab', section: 'shopping', route: '/shopping', target: 'tab-shopping' },
  { id: 'recipes', section: 'recipes', route: '/recipes', target: 'recipes-mode' },
  { id: 'recipeActions', section: 'recipes', route: '/recipes', target: 'recipes-favorites' },
  { id: 'settings', section: 'settings', route: '/settings', target: 'settings' },
  { id: 'end', section: null, route: '/', target: 'help' },
]

/** Las pantallas que tienen el botón "?" y donde puede empezar solo. */
export const tourRoutes: readonly string[] = ['/', '/alerts', '/shopping', '/recipes']

export function sectionOf(pathname: string): TourSection {
  if (pathname.startsWith('/alerts')) return 'alerts'
  if (pathname.startsWith('/shopping')) return 'shopping'
  if (pathname.startsWith('/recipes')) return 'recipes'
  if (pathname.startsWith('/settings')) return 'settings'
  return 'inventory'
}

/**
 * La primera vez, todo en orden. Con el botón "?", sin bienvenida: primero la pantalla en la que se
 * está y después las demás, en el orden de siempre, hasta el final.
 */
export function buildTour({ manual, pathname }: { manual: boolean; pathname: string }): TourStep[] {
  if (!manual) return [...tourSteps]
  const first = tourSections.indexOf(sectionOf(pathname))
  const order = [...tourSections.slice(first), ...tourSections.slice(0, first)]
  return [...order.flatMap((section) => tourSteps.filter((step) => step.section === section)), tourSteps.at(-1)!]
}
