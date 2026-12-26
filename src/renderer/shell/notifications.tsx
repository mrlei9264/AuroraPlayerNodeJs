import { useSystemReducedMotion } from '../core/systemMotion'
import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { motion } from 'motion/react'
import type { NotificationRecord } from '../../shared/types'
import { Icon } from '../core/icons'
import { useRuntime, type ToastItem } from '../core/runtime'
import { useVisualQuality } from '../core/visualQuality'
import { IslandPlayback } from './islandPlayback'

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

function IslandNotice({ item, viewDetails, dismiss }: { item: ToastItem; viewDetails?: () => void; dismiss: () => void }) {
  const { t, pauseToast, resumeToast } = useRuntime('t', 'pauseToast', 'resumeToast')
  useEffect(() => () => resumeToast(item.id), [item.id, resumeToast])

  return (
    <article className={'island-notice ' + item.kind} role={item.kind === 'error' ? 'alert' : 'status'}
      onMouseEnter={() => pauseToast(item.id)}
      onMouseLeave={event => {
        if (!event.currentTarget.contains(document.activeElement)) resumeToast(item.id)
      }}
      onFocusCapture={() => pauseToast(item.id)}
      onBlurCapture={event => {
        if (!event.currentTarget.contains(event.relatedTarget) && !event.currentTarget.matches(':hover')) resumeToast(item.id)
      }}>
      <NotificationKind item={item} t={t} />
      {viewDetails ? (
        <button type="button" className="island-notice-preview" aria-description={t('notificationViewDetails')} onClick={viewDetails}>
          <NotificationCopy item={item} t={t} />
        </button>
      ) : <NotificationCopy item={item} t={t} />}
      <button type="button" className="notification-icon-button" aria-label={t('notificationCollapse')}
        data-tooltip={t('notificationCollapse')} onClick={dismiss}>
        <Icon name="chevronUp" size={16} />
      </button>
      {item.action && (
        <button type="button" className="notification-action" onClick={() => { item.action?.onClick(); dismiss() }}>
          {item.action.label}
        </button>
      )}
    </article>
  )
}

type Panel = 'history' | 'playback' | null

export function DynamicIsland() {
  const {
    t, settings, playerRoute, preparingPlayback, toasts, notificationHistory, dismissToast,
    pauseToast, resumeToast, clearNotifications, removeNotification
  } = useRuntime('t', 'settings', 'playerRoute', 'preparingPlayback', 'toasts', 'notificationHistory',
    'dismissToast', 'pauseToast', 'resumeToast', 'clearNotifications', 'removeNotification')
  const [panel, setPanel] = useState<Panel>(null)
  const [detailId, setDetailId] = useState<string | null>(null)
  const centerRef = useRef<HTMLDivElement>(null)
  const bellRef = useRef<HTMLButtonElement>(null)
  const detailBackRef = useRef<HTMLButtonElement>(null)
  const detailTriggerRef = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef<Panel>(null)
  const panelId = useId()
  const reducedMotion = useSystemReducedMotion() || settings?.reducedMotion
  const quality = useVisualQuality()
  const animate = !reducedMotion && quality !== 'saver'
  const hasPlayback = !playerRoute.idle || !!preparingPlayback
  const historyOpen = panel === 'history'
  const playbackOpen = panel === 'playback' && hasPlayback
  // Undo applies to the most recent removal and expires in the main process.
  const latestAction = toasts.filter(item => item.action).at(-1)
  const notice = historyOpen ? undefined : latestAction ?? toasts.find(item => item.kind === 'error') ?? toasts[0]
  const mode = historyOpen ? 'history' : playbackOpen ? 'playback' : notice ? 'notice' : hasPlayback ? 'media' : 'idle'
  const count = notificationHistory.length
  const detail = detailId ? notificationHistory.find(record => record.id === detailId) : undefined
  const detailAction = detail && latestAction?.recordId === detail.id ? latestAction : undefined
  const detailToastId = detailAction?.id
  const dateFormatter = useMemo(
    () => new Intl.DateTimeFormat(settings?.language === 'zh' ? 'zh-CN' : 'en-US', {
      month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    }), [settings?.language]
  )

  // Give each queued message its full reading time without extending deadlines
  // for actions hidden behind a more recent action.
  useEffect(() => {
    if (!notice || toasts.length < 2) return
    const waiting = toasts.filter(item => item !== notice && !item.action)
    waiting.forEach(item => pauseToast(item.id))
    return () => waiting.forEach(item => resumeToast(item.id))
  }, [notice, pauseToast, resumeToast, toasts])

  useEffect(() => {
    if (detailToastId == null) return
    pauseToast(detailToastId)
    return () => resumeToast(detailToastId)
  }, [detailToastId, pauseToast, resumeToast])

  const closePanel = useCallback((returnTo: Panel = null) => {
    restoreFocus.current = returnTo
    setPanel(null)
    setDetailId(null)
    detailTriggerRef.current = null
  }, [])

  useLayoutEffect(() => {
    if (panel === 'playback' && !hasPlayback) closePanel()
    if (restoreFocus.current) {
      const trigger = restoreFocus.current === 'history' ? bellRef.current : null
      const target = trigger ?? centerRef.current?.querySelector<HTMLButtonElement>('button')
      target?.focus()
      restoreFocus.current = null
    }
    if (!historyOpen) return
    if (detail) detailBackRef.current?.focus()
    else if (detailTriggerRef.current?.isConnected) detailTriggerRef.current.focus()
    else bellRef.current?.focus()
    if (!detail) detailTriggerRef.current = null
  }, [closePanel, detail, hasPlayback, historyOpen, panel, notice])

  useEffect(() => {
    if (!panel) return
    const closeFromOutside = (event: PointerEvent) => {
      if (!centerRef.current?.contains(event.target as Node)) closePanel()
    }
    const closeFromKeyboard = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      event.stopPropagation()
      if (detail) setDetailId(null)
      else closePanel(panel)
    }
    document.addEventListener('pointerdown', closeFromOutside)
    document.addEventListener('keydown', closeFromKeyboard)
    return () => {
      document.removeEventListener('pointerdown', closeFromOutside)
      document.removeEventListener('keydown', closeFromKeyboard)
    }
  }, [closePanel, detail, panel])

  const historyRows = useMemo(() => historyOpen && notificationHistory.map(record => (
    <article key={record.id} className={'notification-history-item ' + record.kind}>
      <NotificationKind item={record} t={t} />
      <button type="button" className="notification-history-preview" aria-description={t('notificationViewDetails')} onClick={event => {
        detailTriggerRef.current = event.currentTarget
        setDetailId(record.id)
      }}>
        <strong className="ellipsis">{record.title || t(appearance[record.kind].title)}</strong>
        {record.message && record.message !== record.title && <span className="ellipsis">{record.message}</span>}
      </button>
      <button type="button" className="notification-icon-button" data-tooltip={t('deleteNotification')}
        aria-label={t('deleteNotification')} onClick={() => {
          const pending = toasts.find(item => item.recordId === record.id)
          if (pending) dismissToast(pending.id)
          void removeNotification(record.id)
        }}>
        <Icon name="trash" size={15} />
      </button>
    </article>
  )), [dismissToast, historyOpen, notificationHistory, removeNotification, t, toasts])

  const bell = (
    <button ref={bellRef} type="button" className="island-bell"
      onClick={event => historyOpen ? closePanel(event.detail === 0 ? 'history' : null) : setPanel('history')}
      aria-label={t('notifications') + (count ? ' · ' + count : '')}
      data-tooltip={historyOpen ? t('notificationCollapse') : t('notifications')}
      aria-controls={historyOpen ? panelId : undefined} aria-expanded={historyOpen}>
      <Icon name="bell" size={17} />
      {(historyOpen || !hasPlayback) && <span>{t('notifications')}</span>}
      {count > 0 && <span className="notification-count" aria-hidden="true">{count > 99 ? '99+' : count}</span>}
      {historyOpen && <Icon name="chevronUp" size={17} />}
    </button>
  )

  return (
    <motion.div className="dynamic-island" data-mode={mode} ref={centerRef}
      layout={animate} style={{ borderRadius: mode === 'idle' || mode === 'media' ? 20 : 28 }}
      transition={{ layout: { type: 'spring', stiffness: 450, damping: 35, mass: 0.85 } }}
      onKeyDown={event => { if (event.key !== 'Escape') event.stopPropagation() }}>
      <motion.div layout={animate ? 'position' : false} className="island-content">
        {hasPlayback && !historyOpen ? (
          <IslandPlayback expanded={playbackOpen} onToggle={() => setPanel(playbackOpen ? null : 'playback')}>
            {bell}
          </IslandPlayback>
        ) : !notice && bell}

        {notice && (
          <IslandNotice key={notice.id} item={notice}
            dismiss={() => {
              if (centerRef.current?.querySelector('.island-notice :focus-visible')) restoreFocus.current = 'history'
              dismissToast(notice.id)
            }}
            viewDetails={notificationHistory.some(record => record.id === notice.recordId) ? () => {
              setDetailId(notice.recordId)
              setPanel('history')
              if (!notice.action) dismissToast(notice.id)
            } : undefined}
          />
        )}

        {historyOpen && (
          <section id={panelId} className="notification-center-panel" aria-label={t('notifications')}>
            <div className="notification-history-list" hidden={Boolean(detail)}>
              {count ? historyRows : <p className="notification-history-empty">{t('noNotifications')}</p>}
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
            {count > 0 && (
              <footer className="notification-panel-footer">
                <button type="button" className="notification-clear" onClick={() => {
                  setDetailId(null)
                  detailTriggerRef.current = null
                  bellRef.current?.focus()
                  toasts.forEach(item => dismissToast(item.id))
                  void clearNotifications()
                }}>
                  <Icon name="trash" size={14} />
                  {t('clearNotifications')}
                </button>
              </footer>
            )}
          </section>
        )}
      </motion.div>
    </motion.div>
  )
}

