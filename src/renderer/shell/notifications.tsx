import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion, useAnimationControls, useIsPresent, useReducedMotion, type Variants } from 'motion/react'
import type { NotificationRecord } from '../../shared/types'
import { Icon } from '../core/icons'
import { useRuntime, type ToastItem } from '../core/runtime'
import { LiquidGlass } from '../shared/liquidGlass'

const appearance = {
  info: { icon: 'info', label: 'notificationTypeInfo', title: 'notificationInfoTitle' },
  success: { icon: 'check', label: 'notificationTypeSuccess', title: 'notificationSuccessTitle' },
  error: { icon: 'alert', label: 'notificationTypeError', title: 'notificationErrorTitle' },
} as const

type NotificationDetails = Pick<NotificationRecord, 'kind' | 'title' | 'message' | 'createdAt'>
type NotificationRuntime = ReturnType<typeof useRuntime>
type Translate = NotificationRuntime['t']

function NotificationKind({ item, t }: { item: NotificationDetails; t: Translate }) {
  const appearanceForKind = appearance[item.kind]
  return <span className="notification-kind-icon" role="img" aria-label={t(appearanceForKind.label)}><Icon name={appearanceForKind.icon} size={15} /></span>
}

function NotificationCopy({ item, dateFormatter, t }: { item: NotificationDetails; dateFormatter?: Intl.DateTimeFormat; t: Translate }) {
  const date = dateFormatter && new Date(item.createdAt)
  const title = item.title || t(appearance[item.kind].title)
  return (
    <span className="notification-copy">
      <strong>{title}</strong>
      {dateFormatter && date && Number.isFinite(date.getTime()) && (
        <time className="notification-time" dateTime={date.toISOString()}>{dateFormatter.format(date)}</time>
      )}
      {item.message && item.message !== title && <span className="notification-message">{item.message}</span>}
    </span>
  )
}

function ToastCard({ item, anchor, reducedMotion, onFolded, t, dismissToast, pauseToast, resumeToast }: {
  item: ToastItem
  anchor: React.RefObject<HTMLButtonElement | null>
  reducedMotion: boolean
  onFolded: () => void
} & Pick<NotificationRuntime, 't' | 'dismissToast' | 'pauseToast' | 'resumeToast'>) {
  const rowRef = useRef<HTMLDivElement>(null)
  const present = useIsPresent()

  useEffect(() => () => resumeToast(item.id), [item.id, present, resumeToast])

  const variants: Variants = {
    enter: { opacity: 0, y: reducedMotion ? 0 : -8, scale: reducedMotion ? 1 : 0.97 },
    visible: { opacity: 1, y: 0, scale: 1 },
    collapse: () => {
      if (rowRef.current?.parentElement?.inert) return { opacity: 0, transition: { duration: 0 } }
      const row = rowRef.current?.getBoundingClientRect()
      const bell = anchor.current?.getBoundingClientRect()
      if (reducedMotion || !row || !bell || row.width === 0) {
        return { opacity: 0, transition: { duration: 0.1 } }
      }
      return {
        x: bell.left + bell.width / 2 - row.left - row.width / 2,
        y: bell.top + bell.height / 2 - row.top - row.height / 2,
        scale: Math.min(0.2, bell.width / row.width),
        opacity: [1, 0.8, 0],
        transition: { duration: 0.32, ease: [0.42, 0, 0.67, 1] },
      }
    },
  }

  const dismiss = () => {
    if (rowRef.current?.contains(document.activeElement)) anchor.current?.focus()
    dismissToast(item.id)
  }

  return (
    <div ref={rowRef} className="notification-card-row" inert={!present}>
      <motion.article
        className={'notification-card liquid-surface ' + item.kind}
        role={item.kind === 'error' ? 'alert' : 'status'}
        variants={variants}
        initial="enter"
        animate="visible"
        exit="collapse"
        transition={{ duration: reducedMotion ? 0.1 : 0.2, ease: [0.16, 1, 0.3, 1] }}
        onAnimationComplete={(variant) => {
          if (variant === 'collapse' && !reducedMotion && !rowRef.current?.parentElement?.inert) onFolded()
        }}
        onMouseEnter={() => pauseToast(item.id)}
        onMouseLeave={(event) => {
          if (!event.currentTarget.contains(document.activeElement)) resumeToast(item.id)
        }}
        onFocusCapture={() => pauseToast(item.id)}
        onBlurCapture={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget) && !event.currentTarget.matches(':hover')) resumeToast(item.id)
        }}
      >
        <LiquidGlass material="regular" />
        <NotificationKind item={item} t={t} />
        <NotificationCopy item={item} t={t} />
        <button type="button" className="notification-icon-button" aria-label={t('notificationCollapse')} data-tooltip={t('notificationCollapse')} onClick={dismiss}>
          <Icon name="chevronUp" size={16} />
        </button>
        {item.action && (
          <button type="button" className="notification-action" onClick={() => { item.action?.onClick(); dismiss() }}>
            {item.action.label}
          </button>
        )}
      </motion.article>
    </div>
  )
}

export function ToastHost({ playback = false }: { playback?: boolean }) {
  const { t, settings, toasts, notificationHistory, dismissToast, pauseToast, resumeToast, clearNotifications, removeNotification } = useRuntime()
  const [historyOpen, setHistoryOpen] = useState(false)
  const [detailId, setDetailId] = useState<string | null>(null)
  const centerRef = useRef<HTMLDivElement>(null)
  const bellRef = useRef<HTMLButtonElement>(null)
  const detailBackRef = useRef<HTMLButtonElement>(null)
  const detailTriggerRef = useRef<HTMLButtonElement>(null)
  const panelId = useId()
  const bellMotion = useAnimationControls()
  const routePresent = useIsPresent()
  const reducedMotion = Boolean(useReducedMotion() || settings?.reducedMotion)
  const dateFormatter = useMemo(
    () => new Intl.DateTimeFormat(settings?.language === 'zh' ? 'zh-CN' : 'en-US', {
      month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    }),
    [settings?.language]
  )
  const onFolded = useCallback(() => {
    void bellMotion.start({ scale: [1, 1.16, 1], transition: { duration: 0.22 } })
  }, [bellMotion])

  const detail = detailId ? notificationHistory.find((record) => record.id === detailId) : undefined
  const detailAction = detail && toasts.find((item) => item.recordId === detail.id && item.action)
  const detailToastId = detailAction?.id

  const historyRows = useMemo(() => notificationHistory.map((record) => (
    <article key={record.id} className={'notification-history-item ' + record.kind}>
      <NotificationKind item={record} t={t} />
      <button type="button" className="notification-history-preview" aria-description={t('notificationViewDetails')} onClick={(event) => {
        detailTriggerRef.current = event.currentTarget
        setDetailId(record.id)
      }}>
        <strong className="notification-history-title">{record.title || t(appearance[record.kind].title)}</strong>
      </button>
      <button type="button" className="notification-icon-button" data-tooltip={t('deleteNotification')} aria-label={t('deleteNotification')} onClick={() => void removeNotification(record.id)}>
        <Icon name="trash" size={15} />
      </button>
    </article>
  )), [notificationHistory, removeNotification, t])

  useLayoutEffect(() => {
    if (!historyOpen) return
    if (detail) {
      detailBackRef.current?.focus()
    } else if (detailTriggerRef.current) {
      if (detailTriggerRef.current.isConnected) detailTriggerRef.current.focus()
      else bellRef.current?.focus()
      detailTriggerRef.current = null
    }
  }, [detail, historyOpen])

  useEffect(() => {
    if (!historyOpen || !routePresent || detailToastId == null) return
    pauseToast(detailToastId)
    return () => resumeToast(detailToastId)
  }, [detailToastId, historyOpen, pauseToast, resumeToast, routePresent])

  const visibleToasts = useMemo(() => toasts.slice(-3).reverse().map((item) => (
    <ToastCard key={item.id} item={item} anchor={bellRef} reducedMotion={reducedMotion} onFolded={onFolded}
      t={t} dismissToast={dismissToast} pauseToast={pauseToast} resumeToast={resumeToast} />
  )), [dismissToast, onFolded, pauseToast, reducedMotion, resumeToast, t, toasts])

  const closeHistory = useCallback(() => {
    setHistoryOpen(false)
    setDetailId(null)
    detailTriggerRef.current = null
  }, [])

  useEffect(() => {
    if (!historyOpen || !routePresent) return
    const closeFromOutside = (event: PointerEvent) => {
      if (!centerRef.current?.contains(event.target as Node)) closeHistory()
    }
    const closeFromKeyboard = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      event.stopPropagation()
      if (detail) {
        setDetailId(null)
      } else {
        closeHistory()
        bellRef.current?.focus()
      }
    }
    document.addEventListener('pointerdown', closeFromOutside)
    document.addEventListener('keydown', closeFromKeyboard)
    return () => {
      document.removeEventListener('pointerdown', closeFromOutside)
      document.removeEventListener('keydown', closeFromKeyboard)
    }
  }, [closeHistory, detail, historyOpen, routePresent])

  if (!routePresent) return null

  return (
    <div className={'notification-center' + (playback ? ' playback-notifications' : '')} ref={centerRef}
      onKeyDown={(event) => { if (event.key !== 'Escape') event.stopPropagation() }}>
      <button
        ref={bellRef}
        type="button"
        className="notification-center-toggle"
        onClick={() => {
          if (historyOpen) closeHistory()
          else {
            toasts.forEach((item) => resumeToast(item.id))
            setHistoryOpen(true)
          }
        }}
        data-tooltip={t('notifications')}
        aria-label={t('notifications')}
        aria-controls={panelId}
        aria-expanded={historyOpen}
      >
        <motion.span className="notification-bell" animate={bellMotion} aria-hidden="true"><Icon name="bell" size={22} /></motion.span>
        {notificationHistory.length > 0 && (
          <span className="notification-count" aria-hidden="true">{notificationHistory.length > 99 ? '99+' : notificationHistory.length}</span>
        )}
      </button>

      {/* Keep the panel measurable while closed so the glass map survives each toggle. */}
      <section id={panelId} className="notification-center-panel liquid-surface" aria-label={t('notifications')} inert={!historyOpen}>
        <LiquidGlass />
        <div className="notification-history-list" hidden={Boolean(detail)}>
          {historyRows.length ? historyRows : <p className="notification-history-empty">{t('noNotifications')}</p>}
        </div>
        {detail && (
          <div className="notification-history-detail">
            <button ref={detailBackRef} type="button" className="notification-detail-back" onClick={() => setDetailId(null)}>
              <Icon name="chevronLeft" size={15} />{t('back')}
            </button>
            <article className={'notification-detail-record ' + detail.kind}>
              <NotificationKind item={detail} t={t} />
              <NotificationCopy item={detail} dateFormatter={dateFormatter} t={t} />
              {detailAction?.action && (
                <button type="button" className="notification-action" onClick={() => {
                  detailBackRef.current?.focus()
                  detailAction.action?.onClick()
                  dismissToast(detailAction.id)
                }}>
                  {detailAction.action.label}
                </button>
              )}
            </article>
          </div>
        )}
        {notificationHistory.length > 0 && (
          <footer className="notification-panel-footer">
            <button type="button" className="notification-clear" onClick={() => {
              setDetailId(null)
              detailTriggerRef.current = null
              bellRef.current?.focus()
              void clearNotifications()
            }}>
              <Icon name="trash" size={14} />
              {t('clearNotifications')}
            </button>
          </footer>
        )}
      </section>

      <div className="notification-stack" aria-live="polite" aria-atomic="false" inert={historyOpen}>
        <AnimatePresence>
          {visibleToasts}
        </AnimatePresence>
      </div>
    </div>
  )
}

