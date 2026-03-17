import { startTransition, useEffect, useEffectEvent, useRef, useState } from 'react'

type TimerStatus = 'idle' | 'running' | 'paused' | 'completed'
type SessionType = 'focus' | 'shortBreak' | 'longBreak'

type CompletedSession = {
  completedAt: string
  durationSeconds: number
  sessionType: SessionType
}

type PomodoroState = {
  completedSessions: CompletedSession[]
  currentPomodoroCount: number
  remainingSeconds: number
  sessionType: SessionType
  timerStatus: TimerStatus
}

type StoredState = PomodoroState & {
  lastUpdatedAt: string
  version: number
}

const STORAGE_KEY = 'chacho-focus-state'
const STORAGE_VERSION = 1
const SESSION_SECONDS: Record<SessionType, number> = {
  focus: 25 * 60,
  shortBreak: 5 * 60,
  longBreak: 15 * 60,
}

const SESSION_LABELS: Record<SessionType, string> = {
  focus: 'Focus',
  shortBreak: 'Short Break',
  longBreak: 'Long Break',
}

function createDefaultState(): PomodoroState {
  return {
    completedSessions: [],
    currentPomodoroCount: 0,
    remainingSeconds: SESSION_SECONDS.focus,
    sessionType: 'focus',
    timerStatus: 'idle',
  }
}

function formatClock(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60

  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

function formatDuration(totalSeconds: number): string {
  const minutes = Math.round(totalSeconds / 60)
  return `${minutes} min`
}

function isSameLocalDay(isoString: string, date: Date): boolean {
  const value = new Date(isoString)
  return (
    value.getFullYear() === date.getFullYear() &&
    value.getMonth() === date.getMonth() &&
    value.getDate() === date.getDate()
  )
}

function getSessionAccent(sessionType: SessionType): string {
  if (sessionType === 'focus') {
    return 'focus'
  }

  if (sessionType === 'shortBreak') {
    return 'short-break'
  }

  return 'long-break'
}

function getCycleLabel(state: PomodoroState): string {
  if (state.sessionType === 'focus') {
    return `Pomodoro ${Math.min(state.currentPomodoroCount + 1, 4)} of 4`
  }

  if (state.currentPomodoroCount >= 4) {
    return 'Cycle resets after this long break'
  }

  return `Next focus block: ${Math.min(state.currentPomodoroCount + 1, 4)} of 4`
}

function trimHistory(completedSessions: CompletedSession[]): CompletedSession[] {
  return completedSessions.slice(-24)
}

function getNextSession(sessionType: SessionType, currentPomodoroCount: number) {
  if (sessionType === 'focus') {
    const nextCount = currentPomodoroCount + 1

    if (nextCount >= 4) {
      return {
        currentPomodoroCount: nextCount,
        sessionType: 'longBreak' as SessionType,
      }
    }

    return {
      currentPomodoroCount: nextCount,
      sessionType: 'shortBreak' as SessionType,
    }
  }

  if (sessionType === 'shortBreak') {
    return {
      currentPomodoroCount,
      sessionType: 'focus' as SessionType,
    }
  }

  return {
    currentPomodoroCount: 0,
    sessionType: 'focus' as SessionType,
  }
}

function advanceSession(state: PomodoroState, registerCompletion: boolean): PomodoroState {
  const nextSession = getNextSession(state.sessionType, state.currentPomodoroCount)
  const completedSessions = registerCompletion
    ? trimHistory([
        ...state.completedSessions,
        {
          completedAt: new Date().toISOString(),
          durationSeconds: SESSION_SECONDS[state.sessionType],
          sessionType: state.sessionType,
        },
      ])
    : state.completedSessions

  return {
    completedSessions,
    currentPomodoroCount: nextSession.currentPomodoroCount,
    remainingSeconds: SESSION_SECONDS[nextSession.sessionType],
    sessionType: nextSession.sessionType,
    timerStatus: registerCompletion ? 'completed' : 'idle',
  }
}

function normalizeStoredState(value: unknown): PomodoroState | null {
  if (!value || typeof value !== 'object') {
    return null
  }

  const candidate = value as Partial<StoredState>
  if (candidate.version !== STORAGE_VERSION) {
    return null
  }

  if (
    candidate.timerStatus !== 'idle' &&
    candidate.timerStatus !== 'running' &&
    candidate.timerStatus !== 'paused' &&
    candidate.timerStatus !== 'completed'
  ) {
    return null
  }

  if (
    candidate.sessionType !== 'focus' &&
    candidate.sessionType !== 'shortBreak' &&
    candidate.sessionType !== 'longBreak'
  ) {
    return null
  }

  if (
    typeof candidate.remainingSeconds !== 'number' ||
    typeof candidate.currentPomodoroCount !== 'number' ||
    !Array.isArray(candidate.completedSessions)
  ) {
    return null
  }

  const clampedRemaining = Math.max(
    0,
    Math.min(candidate.remainingSeconds, SESSION_SECONDS[candidate.sessionType]),
  )

  return {
    completedSessions: candidate.completedSessions.filter(
      (item): item is CompletedSession =>
        !!item &&
        typeof item === 'object' &&
        typeof item.completedAt === 'string' &&
        typeof item.durationSeconds === 'number' &&
        (item.sessionType === 'focus' ||
          item.sessionType === 'shortBreak' ||
          item.sessionType === 'longBreak'),
    ),
    currentPomodoroCount: Math.max(0, Math.min(4, Math.floor(candidate.currentPomodoroCount))),
    remainingSeconds: clampedRemaining,
    sessionType: candidate.sessionType,
    timerStatus: candidate.timerStatus,
  }
}

function restoreState(): PomodoroState {
  if (typeof window === 'undefined') {
    return createDefaultState()
  }

  const raw = window.localStorage.getItem(STORAGE_KEY)
  if (!raw) {
    return createDefaultState()
  }

  try {
    const parsed = JSON.parse(raw) as StoredState
    const normalized = normalizeStoredState(parsed)
    if (!normalized) {
      return createDefaultState()
    }

    if (parsed.timerStatus !== 'running' || !parsed.lastUpdatedAt) {
      return normalized
    }

    const elapsedSeconds = Math.floor(
      (Date.now() - new Date(parsed.lastUpdatedAt).getTime()) / 1000,
    )

    if (!Number.isFinite(elapsedSeconds) || elapsedSeconds <= 0) {
      return normalized
    }

    if (elapsedSeconds < normalized.remainingSeconds) {
      return {
        ...normalized,
        remainingSeconds: normalized.remainingSeconds - elapsedSeconds,
      }
    }

    return advanceSession(
      {
        ...normalized,
        remainingSeconds: 0,
      },
      true,
    )
  } catch {
    return createDefaultState()
  }
}

export default function App() {
  const [pomodoroState, setPomodoroState] = useState<PomodoroState>(() => restoreState())
  const stateRef = useRef(pomodoroState)
  const endTimeRef = useRef<number | null>(null)
  const audioContextRef = useRef<AudioContext | null>(null)

  useEffect(() => {
    stateRef.current = pomodoroState
  }, [pomodoroState])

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

  const completeCurrentSession = useEffectEvent(() => {
    endTimeRef.current = null
    playCompletionTone()

    startTransition(() => {
      setPomodoroState((currentState) => advanceSession(currentState, true))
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
    const payload: StoredState = {
      ...pomodoroState,
      lastUpdatedAt: new Date().toISOString(),
      version: STORAGE_VERSION,
    }

    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload))
  }, [pomodoroState])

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
      currentEndTime === null ? pomodoroState.remainingSeconds : Math.max(0, Math.ceil((currentEndTime - Date.now()) / 1000))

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
      remainingSeconds: SESSION_SECONDS[currentState.sessionType],
      timerStatus: 'idle',
    }))
  }

  const skipToNext = () => {
    endTimeRef.current = null
    setPomodoroState((currentState) => advanceSession(currentState, false))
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
            <strong>{formatDuration(SESSION_SECONDS[pomodoroState.sessionType])}</strong>
            <span>{SESSION_LABELS[pomodoroState.sessionType]}</span>
          </article>
          <article className="summary-card">
            <p className="summary-label">Completed focus</p>
            <strong>{todaysFocusSessions.length}</strong>
            <span>Pomodoros finished today</span>
          </article>
        </div>
      </section>

      <section className="history-card">
        <div className="history-header">
          <div>
            <p className="history-kicker">Session log</p>
            <h2>Recent completed sessions</h2>
          </div>
          <p className="history-note">Saved locally in your browser.</p>
        </div>

        {recentSessions.length === 0 ? (
          <div className="empty-state">
            <p>No completed sessions yet.</p>
            <span>Finish your first focus block and it will appear here.</span>
          </div>
        ) : (
          <ul className="history-list">
            {recentSessions.map((session) => (
              <li key={`${session.completedAt}-${session.sessionType}`} className="history-item">
                <div>
                  <p>{SESSION_LABELS[session.sessionType]}</p>
                  <span>{new Date(session.completedAt).toLocaleString()}</span>
                </div>
                <strong>{formatDuration(session.durationSeconds)}</strong>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  )
}
