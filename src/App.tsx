import type { User } from '@supabase/supabase-js'
import { startTransition, useEffect, useEffectEvent, useRef, useState } from 'react'

import {
  advanceWithoutCompletion,
  clampStateToSettings,
  completePomodoroSession,
  DEFAULT_SETTINGS,
  formatClock,
  formatDuration,
  getCycleLabel,
  getSessionAccent,
  getSessionDuration,
  isSameLocalDay,
  markSessionsSynced,
  mergeSessions,
  SESSION_LABELS,
} from './lib/pomodoro'
import {
  ensureProfile,
  fetchRemoteSessions,
  fetchRemoteSettings,
  getSupabaseClient,
  isSupabaseConfigured,
  signInWithGoogle,
  signInWithMagicLink,
  signOutFromSupabase,
  syncSessions,
  upsertRemoteSettings,
} from './lib/supabase'
import { restorePomodoroState, restoreSyncQueue, savePomodoroState, saveSyncQueue } from './lib/storage'
import type { CompletedSession, PomodoroState, SyncStatus, UserSettings } from './lib/types'

const supabaseClient = getSupabaseClient()

function formatMinutes(totalSeconds: number): string {
  return String(Math.round(totalSeconds / 60))
}

function parseMinutes(value: string, fallbackSeconds: number): number {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) {
    return fallbackSeconds
  }

  return Math.max(1, Math.min(120, Math.round(parsed))) * 60
}

function getSyncMeta(syncStatus: SyncStatus) {
  if (syncStatus === 'disabled') {
    return {
      detail: 'Add your Supabase env vars in Vercel and locally to enable auth + sync.',
      label: 'Supabase not configured',
    }
  }

  if (syncStatus === 'signed-out') {
    return {
      detail: 'Using local storage only. Sign in to sync history and settings.',
      label: 'Local only',
    }
  }

  if (syncStatus === 'syncing') {
    return {
      detail: 'Talking to Supabase now.',
      label: 'Syncing',
    }
  }

  if (syncStatus === 'pending') {
    return {
      detail: 'Some changes are queued locally and will retry automatically.',
      label: 'Pending retry',
    }
  }

  if (syncStatus === 'error') {
    return {
      detail: 'Cloud sync hit an error. Local tracking still works.',
      label: 'Sync issue',
    }
  }

  return {
    detail: 'History and settings are backed up to Supabase.',
    label: 'Synced',
  }
}

export default function App() {
  const [pomodoroState, setPomodoroState] = useState<PomodoroState>(() => restorePomodoroState())
  const [syncQueue, setSyncQueue] = useState<CompletedSession[]>(() => restoreSyncQueue())
  const [syncStatus, setSyncStatus] = useState<SyncStatus>(() =>
    isSupabaseConfigured() ? 'signed-out' : 'disabled',
  )
  const [currentUser, setCurrentUser] = useState<User | null>(null)
  const [authMessage, setAuthMessage] = useState<string | null>(
    isSupabaseConfigured() ? null : 'Supabase env vars are missing. Local mode stays available.',
  )
  const [email, setEmail] = useState('')
  const [settingsForm, setSettingsForm] = useState({
    focus: formatMinutes(DEFAULT_SETTINGS.focusSeconds),
    longBreak: formatMinutes(DEFAULT_SETTINGS.longBreakSeconds),
    shortBreak: formatMinutes(DEFAULT_SETTINGS.shortBreakSeconds),
  })

  const stateRef = useRef(pomodoroState)
  const queueRef = useRef(syncQueue)
  const userRef = useRef(currentUser)
  const endTimeRef = useRef<number | null>(null)
  const audioContextRef = useRef<AudioContext | null>(null)

  useEffect(() => {
    stateRef.current = pomodoroState
    savePomodoroState(pomodoroState)
  }, [pomodoroState])

  useEffect(() => {
    setSettingsForm({
      focus: formatMinutes(pomodoroState.settings.focusSeconds),
      longBreak: formatMinutes(pomodoroState.settings.longBreakSeconds),
      shortBreak: formatMinutes(pomodoroState.settings.shortBreakSeconds),
    })
  }, [pomodoroState.settings])

  useEffect(() => {
    queueRef.current = syncQueue
    saveSyncQueue(syncQueue)
  }, [syncQueue])

  useEffect(() => {
    userRef.current = currentUser
  }, [currentUser])

  const playCompletionTone = useEffectEvent(async () => {
    if (typeof window === 'undefined' || !window.AudioContext) {
      return
    }

    try {
      const context = audioContextRef.current ?? new window.AudioContext()
      audioContextRef.current = context
      if (context.state === 'suspended') {
        await context.resume()
      }

      const now = context.currentTime
      const oscillator = context.createOscillator()
      const gain = context.createGain()

      oscillator.type = 'sine'
      oscillator.frequency.setValueAtTime(740, now)
      oscillator.frequency.exponentialRampToValueAtTime(520, now + 0.28)

      gain.gain.setValueAtTime(0.0001, now)
      gain.gain.exponentialRampToValueAtTime(0.06, now + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.34)

      oscillator.connect(gain)
      gain.connect(context.destination)
      oscillator.start(now)
      oscillator.stop(now + 0.35)
    } catch {
      // Ignore audio failures so the timer flow never breaks.
    }
  })

  const flushPendingQueue = useEffectEvent(async (userOverride?: User | null) => {
    const activeUser = userOverride ?? userRef.current
    if (!supabaseClient || !activeUser || queueRef.current.length === 0) {
      return
    }

    setSyncStatus('syncing')
    const pending = queueRef.current
    const { error } = await syncSessions(activeUser.id, pending)

    if (error) {
      setSyncStatus('pending')
      setAuthMessage(error.message)
      return
    }

    const syncedIds = pending.map((session) => session.id)
    setSyncQueue([])
    setPomodoroState((currentState) => ({
      ...currentState,
      completedSessions: markSessionsSynced(currentState.completedSessions, syncedIds),
    }))
    setSyncStatus('synced')
    setAuthMessage(null)
  })

  const hydrateRemoteState = useEffectEvent(async (user: User) => {
    if (!supabaseClient) {
      return
    }

    setSyncStatus('syncing')
    const [{ error: profileError }, remoteSessions, remoteSettings] = await Promise.all([
      ensureProfile(user),
      fetchRemoteSessions(user.id),
      fetchRemoteSettings(user.id),
    ])

    if (profileError) {
      setSyncStatus('error')
      setAuthMessage(profileError.message)
      return
    }

    setPomodoroState((currentState) => {
      const mergedSessions = mergeSessions(currentState.completedSessions, remoteSessions)
      const nextSettings = remoteSettings ?? currentState.settings

      return {
        ...clampStateToSettings(currentState, nextSettings, 'soft'),
        completedSessions: mergedSessions,
      }
    })

    setAuthMessage(`Connected as ${user.email ?? 'your account'}.`)

    if (queueRef.current.length > 0) {
      await flushPendingQueue(user)
      return
    }

    setSyncStatus('synced')
  })

  useEffect(() => {
    if (!supabaseClient) {
      return
    }

    let active = true

    const applySession = async (user: User | null) => {
      if (!active) {
        return
      }

      setCurrentUser(user)
      if (!user) {
        setSyncStatus('signed-out')
        setAuthMessage('Guest mode is active. Sign in to sync between devices.')
        return
      }

      await hydrateRemoteState(user)
    }

    void supabaseClient.auth.getUser().then(({ data }) => applySession(data.user ?? null))

    const {
      data: { subscription },
    } = supabaseClient.auth.onAuthStateChange((_event, session) => {
      void applySession(session?.user ?? null)
    })

    return () => {
      active = false
      subscription.unsubscribe()
    }
  }, [hydrateRemoteState])

  useEffect(() => {
    if (!supabaseClient || !currentUser || syncQueue.length === 0) {
      return
    }

    void flushPendingQueue(currentUser)
  }, [currentUser, flushPendingQueue, syncQueue.length])

  useEffect(() => {
    if (!supabaseClient || !currentUser) {
      return
    }

    const timeoutId = window.setTimeout(async () => {
      const { error } = await upsertRemoteSettings(currentUser.id, pomodoroState.settings)
      if (error) {
        setSyncStatus('error')
        setAuthMessage(error.message)
        return
      }

      if (queueRef.current.length === 0) {
        setSyncStatus('synced')
      }
    }, 500)

    return () => {
      window.clearTimeout(timeoutId)
    }
  }, [
    currentUser,
    pomodoroState.settings.focusSeconds,
    pomodoroState.settings.longBreakSeconds,
    pomodoroState.settings.shortBreakSeconds,
  ])

  const completeCurrentSession = useEffectEvent(() => {
    endTimeRef.current = null
    playCompletionTone()

    const shouldQueue = Boolean(supabaseClient && userRef.current)
    const { completedSession, nextState } = completePomodoroSession(
      stateRef.current,
      shouldQueue ? 'queued' : 'local',
    )

    startTransition(() => {
      setPomodoroState(nextState)
      if (shouldQueue) {
        setSyncQueue((currentQueue) => [...currentQueue, completedSession])
      }
    })
  })

  useEffect(() => {
    if (pomodoroState.timerStatus !== 'running') {
      endTimeRef.current = null
      return
    }

    if (endTimeRef.current === null) {
      endTimeRef.current = Date.now() + pomodoroState.remainingSeconds * 1000
    }

    const intervalId = window.setInterval(() => {
      const currentEndTime = endTimeRef.current
      if (currentEndTime === null) {
        return
      }

      const secondsLeft = Math.max(0, Math.ceil((currentEndTime - Date.now()) / 1000))
      if (secondsLeft === 0) {
        completeCurrentSession()
        return
      }

      setPomodoroState((currentState) =>
        currentState.timerStatus === 'running' && currentState.remainingSeconds !== secondsLeft
          ? { ...currentState, remainingSeconds: secondsLeft }
          : currentState,
      )
    }, 250)

    return () => {
      window.clearInterval(intervalId)
    }
  }, [completeCurrentSession, pomodoroState.remainingSeconds, pomodoroState.timerStatus])

  useEffect(() => {
    return () => {
      audioContextRef.current?.close().catch(() => undefined)
    }
  }, [])

  const startTimer = () => {
    endTimeRef.current = Date.now() + pomodoroState.remainingSeconds * 1000
    setPomodoroState((currentState) => ({
      ...currentState,
      timerStatus: 'running',
    }))
  }

  const pauseTimer = () => {
    const currentEndTime = endTimeRef.current
    const nextRemaining =
      currentEndTime === null
        ? pomodoroState.remainingSeconds
        : Math.max(0, Math.ceil((currentEndTime - Date.now()) / 1000))

    endTimeRef.current = null

    setPomodoroState((currentState) => ({
      ...currentState,
      remainingSeconds: nextRemaining,
      timerStatus: 'paused',
    }))
  }

  const resetTimer = () => {
    endTimeRef.current = null
    setPomodoroState((currentState) => ({
      ...currentState,
      remainingSeconds: getSessionDuration(currentState.sessionType, currentState.settings),
      timerStatus: 'idle',
    }))
  }

  const skipToNext = () => {
    endTimeRef.current = null
    setPomodoroState((currentState) => advanceWithoutCompletion(currentState))
  }

  const handleGoogleSignIn = async () => {
    const { error } = await signInWithGoogle()
    if (error) {
      setAuthMessage(error.message)
      setSyncStatus('error')
      return
    }

    setAuthMessage('Redirecting to Google...')
  }

  const handleMagicLink = async () => {
    const normalizedEmail = email.trim()
    if (!normalizedEmail) {
      setAuthMessage('Write an email first so I know where to send the link.')
      return
    }

    const { error } = await signInWithMagicLink(normalizedEmail)
    if (error) {
      setAuthMessage(error.message)
      setSyncStatus('error')
      return
    }

    setAuthMessage(`Magic link sent to ${normalizedEmail}.`)
  }

  const handleSignOut = async () => {
    const { error } = await signOutFromSupabase()
    if (error) {
      setAuthMessage(error.message)
      setSyncStatus('error')
      return
    }

    setAuthMessage('Signed out. Local mode is still active.')
  }

  const applySettings = () => {
    const nextSettings: UserSettings = {
      focusSeconds: parseMinutes(settingsForm.focus, pomodoroState.settings.focusSeconds),
      longBreakSeconds: parseMinutes(settingsForm.longBreak, pomodoroState.settings.longBreakSeconds),
      shortBreakSeconds: parseMinutes(
        settingsForm.shortBreak,
        pomodoroState.settings.shortBreakSeconds,
      ),
    }

    endTimeRef.current = null
    setPomodoroState((currentState) =>
      clampStateToSettings(
        {
          ...currentState,
          timerStatus: currentState.timerStatus === 'running' ? 'paused' : currentState.timerStatus,
        },
        nextSettings,
        currentState.timerStatus === 'running' ? 'soft' : 'reset-current',
      ),
    )
    setAuthMessage(currentUser ? 'Local settings updated and queued for sync.' : 'Settings updated locally.')
  }

  const today = new Date()
  const todaySessions = pomodoroState.completedSessions.filter((session) =>
    isSameLocalDay(session.completedAt, today),
  )
  const todaysFocusSessions = todaySessions.filter((session) => session.sessionType === 'focus')
  const todaysFocusMinutes = todaysFocusSessions.reduce(
    (total, session) => total + Math.round(session.durationSeconds / 60),
    0,
  )
  const recentSessions = [...pomodoroState.completedSessions].reverse().slice(0, 6)
  const accentClass = getSessionAccent(pomodoroState.sessionType)
  const statusText =
    pomodoroState.timerStatus === 'completed'
      ? `${SESSION_LABELS[pomodoroState.sessionType]} ready`
      : SESSION_LABELS[pomodoroState.sessionType]
  const syncMeta = getSyncMeta(syncStatus)

  return (
    <main className={`app-shell ${accentClass}`}>
      <div className="backdrop backdrop-left" />
      <div className="backdrop backdrop-right" />

      <section className="timer-card">
        <div className="eyebrow-row">
          <p className="brand">Chacho Focus</p>
          <span className={`status-pill status-${pomodoroState.timerStatus}`}>
            {pomodoroState.timerStatus}
          </span>
        </div>

        <div className="auth-card">
          <div className="auth-copy">
            <p className="auth-title">{syncMeta.label}</p>
            <p className="auth-description">{syncMeta.detail}</p>
            {currentUser ? (
              <span className="account-chip">{currentUser.email ?? 'Signed in user'}</span>
            ) : (
              <span className="account-chip ghost-chip">Guest mode</span>
            )}
          </div>

          <div className="auth-actions">
            {currentUser ? (
              <button className="ghost-button compact-button" onClick={handleSignOut} type="button">
                Log out
              </button>
            ) : (
              <>
                <button
                  className="ghost-button compact-button"
                  disabled={!supabaseClient}
                  onClick={handleGoogleSignIn}
                  type="button"
                >
                  Google
                </button>
                <input
                  aria-label="Email for magic link"
                  className="email-input"
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="you@example.com"
                  type="email"
                  value={email}
                />
                <button
                  className="ghost-button compact-button"
                  disabled={!supabaseClient}
                  onClick={handleMagicLink}
                  type="button"
                >
                  Magic Link
                </button>
              </>
            )}
          </div>
        </div>

        {authMessage ? <p className="inline-message">{authMessage}</p> : null}

        <div className="hero-panel">
          <div>
            <p className="session-caption">{statusText}</p>
            <h1>{formatClock(pomodoroState.remainingSeconds)}</h1>
            <p className="cycle-copy">{getCycleLabel(pomodoroState)}</p>
          </div>

          <div className="ring-wrapper" aria-hidden="true">
            <div className="ring-core">
              <span>{SESSION_LABELS[pomodoroState.sessionType]}</span>
            </div>
          </div>
        </div>

        <div className="button-row">
          {pomodoroState.timerStatus === 'running' ? (
            <button className="primary-button" onClick={pauseTimer} type="button">
              Pause
            </button>
          ) : (
            <button className="primary-button" onClick={startTimer} type="button">
              Start
            </button>
          )}
          <button className="ghost-button" onClick={resetTimer} type="button">
            Reset
          </button>
          <button className="ghost-button" onClick={skipToNext} type="button">
            Next
          </button>
        </div>

        <div className="summary-grid">
          <article className="summary-card">
            <p className="summary-label">Today</p>
            <strong>{todaySessions.length} sessions</strong>
            <span>{todaysFocusMinutes} focused minutes</span>
          </article>
          <article className="summary-card">
            <p className="summary-label">Current block</p>
            <strong>
              {formatDuration(getSessionDuration(pomodoroState.sessionType, pomodoroState.settings))}
            </strong>
            <span>{SESSION_LABELS[pomodoroState.sessionType]}</span>
          </article>
          <article className="summary-card">
            <p className="summary-label">Sync queue</p>
            <strong>{syncQueue.length}</strong>
            <span>Sessions waiting for cloud backup</span>
          </article>
        </div>
      </section>

      <section className="history-card">
        <div className="history-header">
          <div>
            <p className="history-kicker">Settings</p>
            <h2>Local first, synced when you sign in</h2>
          </div>
          <p className="history-note">Timer state stays local. History and durations can sync.</p>
        </div>

        <div className="settings-grid">
          <label className="settings-field">
            <span>Focus</span>
            <input
              inputMode="numeric"
              onChange={(event) =>
                setSettingsForm((current) => ({ ...current, focus: event.target.value }))
              }
              value={settingsForm.focus}
            />
            <small>minutes</small>
          </label>
          <label className="settings-field">
            <span>Short break</span>
            <input
              inputMode="numeric"
              onChange={(event) =>
                setSettingsForm((current) => ({ ...current, shortBreak: event.target.value }))
              }
              value={settingsForm.shortBreak}
            />
            <small>minutes</small>
          </label>
          <label className="settings-field">
            <span>Long break</span>
            <input
              inputMode="numeric"
              onChange={(event) =>
                setSettingsForm((current) => ({ ...current, longBreak: event.target.value }))
              }
              value={settingsForm.longBreak}
            />
            <small>minutes</small>
          </label>
          <button className="primary-button compact-button" onClick={applySettings} type="button">
            Save settings
          </button>
        </div>
      </section>

      <section className="history-card">
        <div className="history-header">
          <div>
            <p className="history-kicker">Session log</p>
            <h2>Recent completed sessions</h2>
          </div>
          <p className="history-note">Guest entries stay local. Signed-in entries can sync.</p>
        </div>

        {recentSessions.length === 0 ? (
          <div className="empty-state">
            <p>No completed sessions yet.</p>
            <span>Finish your first focus block and it will appear here.</span>
          </div>
        ) : (
          <ul className="history-list">
            {recentSessions.map((session) => (
              <li key={session.id} className="history-item">
                <div>
                  <p>{SESSION_LABELS[session.sessionType]}</p>
                  <span>{new Date(session.completedAt).toLocaleString()}</span>
                </div>
                <div className="history-meta">
                  <span className={`sync-badge sync-${session.syncState}`}>{session.syncState}</span>
                  <strong>{formatDuration(session.durationSeconds)}</strong>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  )
}
