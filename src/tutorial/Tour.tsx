import { createContext, use, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate } from 'react-router'
import { statusBadgeClass } from '../components/StatusBadge'
import { Button, buttonClass, focusRing } from '../components/ui'
import { categoryIcons } from '../domain/types'
import { useOffline } from '../lib/connectivity'
import { useProfile, useUpdateProfile } from '../profile/useProfile'
import { buildTour, tourRoutes, type TourStep } from './steps'

interface TourState {
  steps: TourStep[]
  index: number
  /** Abierto con "?": se puede cerrar en cualquier momento. */
  manual: boolean
  /** A dónde se vuelve al cerrar. */
  origin: string
}

interface TourContextValue {
  /** Botón "?": empieza por la pantalla actual. */
  start: () => void
}

const TourContext = createContext<TourContextValue | null>(null)

export function useTour() {
  const context = use(TourContext)
  if (!context) throw new Error('useTour debe usarse dentro de TourProvider')
  return context
}

/**
 * La primera vez que alguien entra con una casa, el tutorial sale solo (una vez por persona: se apunta
 * en su perfil). Después, con el botón "?".
 */
export function TourProvider({ children }: { children: ReactNode }) {
  const location = useLocation()
  const navigate = useNavigate()
  const offline = useOffline()
  const profile = useProfile()
  const updateProfile = useUpdateProfile()
  const [tour, setTour] = useState<TourState | null>(null)
  const [autoDone, setAutoDone] = useState(false)

  // Sale solo en una pantalla principal (no a mitad de un ticket) y con conexión, para poder apuntarlo.
  // Solo con el campo vacío (null): si falta, la base de datos aún no tiene la migración y saldría siempre.
  const unseen = profile.data?.tutorial_seen_at === null
  const firstTime = !autoDone && !offline && unseen && tourRoutes.includes(location.pathname)
  const current: TourState | null = tour ?? (firstTime ? { steps: buildTour({ manual: false, pathname: '/' }), index: 0, manual: false, origin: '/' } : null)

  const value = useMemo<TourContextValue>(
    () => ({
      start: () => setTour({ steps: buildTour({ manual: true, pathname: location.pathname }), index: 0, manual: true, origin: location.pathname }),
    }),
    [location.pathname],
  )

  function go(index: number) {
    if (current) setTour({ ...current, index })
  }

  function close() {
    if (!current) return
    setTour(null)
    setAutoDone(true)
    // Saltarlo también cuenta como visto: se puede volver a abrir con "?".
    if (unseen) updateProfile.mutate({ tutorial_seen_at: new Date().toISOString() })
    if (location.pathname !== current.origin) void navigate(current.origin)
  }

  return (
    <TourContext value={value}>
      {children}
      {current && (
        <TourDialog
          state={current}
          onBack={() => go(current.index - 1)}
          onNext={() => (current.index === current.steps.length - 1 ? close() : go(current.index + 1))}
          onClose={close}
        />
      )}
    </TourContext>
  )
}

function ProductExample() {
  const { t } = useTranslation()
  return (
    <div aria-hidden="true" className="flex items-center gap-3 rounded-2xl border border-line bg-canvas p-3">
      <span className="text-3xl leading-none">{categoryIcons.dairy_eggs}</span>
      <span className="flex min-w-0 flex-1 flex-col items-start gap-1">
        <span className="font-semibold">{t('tutorial.example.name')}</span>
        <span className="text-sm text-ink-muted">{t('tutorial.example.quantity')}</span>
        <span className={statusBadgeClass('soon')}>{t('tutorial.example.date')}</span>
      </span>
      <span className="flex min-h-11 min-w-14 items-center justify-center rounded-xl border border-line bg-surface font-bold">{t('tutorial.example.minusOne')}</span>
    </div>
  )
}

function UndoExample() {
  const { t } = useTranslation()
  return (
    <div aria-hidden="true" className="flex min-h-12 items-center gap-3 rounded-xl bg-ink py-2 pr-2 pl-4 text-sm font-medium text-canvas">
      <span className="flex-1">{t('toast.consumed')}</span>
      <span className="px-3 font-bold underline underline-offset-2">{t('toast.undo')}</span>
    </div>
  )
}

/** Dónde va el globo: debajo de lo resaltado si cabe, si no encima; sin nada que resaltar, en el centro. */
function cardPlacement(rect: DOMRect | null): CSSProperties {
  if (!rect) return { top: '50%', transform: 'translateY(-50%)', maxHeight: '85dvh' }
  const gap = 14
  const below = window.innerHeight - rect.bottom - gap
  const above = rect.top - gap
  if (Math.max(below, above) < 220) return { bottom: 'calc(env(safe-area-inset-bottom) + 16px)', maxHeight: '60dvh' }
  if (below >= 280 || below >= above) return { top: rect.bottom + gap, maxHeight: below - 16 }
  return { bottom: window.innerHeight - rect.top + gap, maxHeight: above - 16 }
}

interface TourDialogProps {
  state: TourState
  onBack: () => void
  onNext: () => void
  onClose: () => void
}

function TourDialog({ state, onBack, onNext, onClose }: TourDialogProps) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const location = useLocation()
  const titleId = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const primary = useRef<HTMLButtonElement>(null)
  const step = state.steps[state.index]!
  const last = state.index === state.steps.length - 1
  const key = `${state.index}:${step.id}`
  const [found, setFound] = useState<{ key: string; element: HTMLElement | null } | null>(null)
  const [, setLayout] = useState(0)

  useEffect(() => {
    const element = dialog.current
    if (element && !element.open) element.showModal()
    return () => element?.close()
  }, [])

  // Cada paso se explica en su pantalla.
  useEffect(() => {
    if (location.pathname !== step.route) void navigate(step.route)
  }, [location.pathname, step.route, navigate])

  // Busca lo que hay que resaltar. Si no aparece enseguida (por ejemplo, con la nevera vacía no hay
  // barra de vistas), el globo va en el centro.
  useEffect(() => {
    if (location.pathname !== step.route) return
    let frame = 0
    const startedAt = performance.now()
    const look = () => {
      const element = step.target ? document.querySelector<HTMLElement>(`[data-tour="${step.target}"]`) : null
      if (step.target && !element && performance.now() - startedAt < 1500) {
        frame = requestAnimationFrame(look)
        return
      }
      element?.scrollIntoView({ block: 'nearest' })
      setFound({ key, element })
    }
    frame = requestAnimationFrame(look)
    return () => cancelAnimationFrame(frame)
  }, [key, step.target, step.route, location.pathname])

  // Se recoloca si gira el móvil o se desplaza la pantalla.
  useEffect(() => {
    const relayout = () => setLayout((count) => count + 1)
    window.addEventListener('resize', relayout)
    window.addEventListener('scroll', relayout, true)
    return () => {
      window.removeEventListener('resize', relayout)
      window.removeEventListener('scroll', relayout, true)
    }
  }, [])

  const ready = found?.key === key
  useEffect(() => {
    if (ready) primary.current?.focus()
  }, [ready, key])

  const rect = ready && found.element ? found.element.getBoundingClientRect() : null
  const pad = 6

  return (
    <dialog
      ref={dialog}
      className="tour"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
    >
      {rect ? (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed rounded-2xl"
          style={{
            top: rect.top - pad,
            left: rect.left - pad,
            width: rect.width + pad * 2,
            height: rect.height + pad * 2,
            boxShadow: '0 0 0 3px var(--brand), 0 0 0 9999px rgb(0 0 0 / 0.6)',
          }}
        />
      ) : (
        <div aria-hidden="true" className="fixed inset-0 bg-black/60" />
      )}
      {ready && (
        <div
          className="fixed inset-x-4 mx-auto flex max-w-sm flex-col gap-3 overflow-y-auto rounded-2xl bg-surface p-4 text-ink shadow-xl"
          style={cardPlacement(rect)}
        >
          <div className="flex items-center gap-2">
            <p className="flex-1 text-sm font-medium text-ink-muted">{t('tutorial.progress', { current: state.index + 1, total: state.steps.length })}</p>
            <button type="button" onClick={onClose} className={`min-h-11 rounded-lg px-2 text-sm font-semibold text-ink-muted underline underline-offset-2 ${focusRing}`}>
              {state.manual ? t('tutorial.close') : t('tutorial.skip')}
            </button>
          </div>
          <h2 id={titleId} className="text-lg leading-tight font-bold">
            {t(`tutorial.steps.${step.id}.title`)}
          </h2>
          {/* Con la nevera vacía no hay barra de vistas: se dice que aparecerá. */}
          <p>{step.id === 'views' && !rect ? t('tutorial.steps.views.bodyEmpty') : t(`tutorial.steps.${step.id}.body`)}</p>
          {step.example === 'product' && <ProductExample />}
          {step.example === 'undo' && <UndoExample />}
          <div className={`grid gap-2 ${state.index > 0 ? 'grid-cols-2' : 'grid-cols-1'}`}>
            {state.index > 0 && (
              <Button variant="secondary" onClick={onBack}>
                {t('tutorial.back')}
              </Button>
            )}
            <button ref={primary} type="button" onClick={onNext} className={buttonClass()}>
              {last ? t('tutorial.finish') : t('tutorial.next')}
            </button>
          </div>
        </div>
      )}
    </dialog>
  )
}
