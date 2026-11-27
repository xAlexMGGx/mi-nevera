import { describe, expect, it } from 'vitest'
import { buildTour, sectionOf, tourStepIds, tourSteps } from './steps'

describe('tutorial', () => {
  it('la primera vez: de la bienvenida al final, por todas las pantallas', () => {
    const tour = buildTour({ manual: false, pathname: '/shopping' })
    expect(tour.map((step) => step.id)).toEqual([...tourStepIds])
    expect([...new Set(tour.map((step) => step.route))]).toEqual(['/', '/alerts', '/shopping', '/recipes', '/settings'])
  })

  it('con "?", empieza por la pantalla actual, sigue con las demás y no repite la bienvenida', () => {
    const tour = buildTour({ manual: true, pathname: '/recipes' })
    expect(tour.map((step) => step.id)).toEqual([
      'recipes',
      'recipeActions',
      'settings',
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
      'end',
    ])
    expect(buildTour({ manual: true, pathname: '/' })[0]!.id).toBe('house')
    expect(buildTour({ manual: true, pathname: '/alerts' }).map((step) => step.id).slice(0, 2)).toEqual(['alerts', 'shopping'])
  })

  it('cada paso sale una sola vez en cualquier orden', () => {
    for (const pathname of ['/', '/alerts', '/shopping', '/recipes', '/settings']) {
      const ids = buildTour({ manual: true, pathname }).map((step) => step.id)
      expect(new Set(ids).size).toBe(ids.length)
      expect(ids).toHaveLength(tourSteps.length - 1)
    }
  })

  it('la pantalla de cada ruta', () => {
    expect(sectionOf('/')).toBe('inventory')
    expect(sectionOf('/recipes/favorites')).toBe('recipes')
    expect(sectionOf('/product/x')).toBe('inventory')
  })
})
