import type {
  CompletedSession,
  PomodoroState,
  SessionSyncState,
  SessionType,
  UserSettings,
} from './types'

export const STORAGE_VERSION = 2
export const MAX_HISTORY_ITEMS = 48
export const DEFAULT_SETTINGS: UserSettings = {
  focusSeconds: 25 * 60,
  longBreakSeconds: 15 * 60,
  shortBreakSeconds: 5 * 60,
}

export const SESSION_LABELS: Record<SessionType, string> = {
  focus: 'Focus',
  shortBreak: 'Short Break',
  longBreak: 'Long Break',
}

export function createDefaultState(settings: UserSettings = DEFAULT_SETTINGS): PomodoroState {
  return {
    completedSessions: [],
    currentPomodoroCount: 0,
    remainingSeconds: settings.focusSeconds,
    sessionType: 'focus',
    settings,
    timerStatus: 'idle',
  }
}

export function getSessionDuration(sessionType: SessionType, settings: UserSettings): number {
  if (sessionType === 'focus') {
    return settings.focusSeconds
  }

  if (sessionType === 'shortBreak') {
    return settings.shortBreakSeconds
  }

  return settings.longBreakSeconds
}

export function formatClock(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60

  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

export function formatDuration(totalSeconds: number): string {
  const minutes = Math.round(totalSeconds / 60)
  return `${minutes} min`
}

export function isSameLocalDay(isoString: string, date: Date): boolean {
  const value = new Date(isoString)
  return (
    value.getFullYear() === date.getFullYear() &&
    value.getMonth() === date.getMonth() &&
    value.getDate() === date.getDate()
  )
}

export function getSessionAccent(sessionType: SessionType): string {
  if (sessionType === 'focus') {
    return 'focus'
  }

  if (sessionType === 'shortBreak') {
    return 'short-break'
  }

  return 'long-break'
}

export function getCycleLabel(state: PomodoroState): string {
  if (state.sessionType === 'focus') {
    return `Pomodoro ${Math.min(state.currentPomodoroCount + 1, 4)} of 4`
  }

  if (state.currentPomodoroCount >= 4) {
    return 'Cycle resets after this long break'
  }

  return `Next focus block: ${Math.min(state.currentPomodoroCount + 1, 4)} of 4`
}

export function createSessionId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID()
  }

  return `session-${Date.now()}-${Math.random().toString(16).slice(2)}`
}

export function trimHistory(completedSessions: CompletedSession[]): CompletedSession[] {
  return completedSessions
    .slice()
    .sort((left, right) => new Date(left.completedAt).getTime() - new Date(right.completedAt).getTime())
    .slice(-MAX_HISTORY_ITEMS)
}

function createCompletedSession(
  sessionType: SessionType,
  durationSeconds: number,
  syncState: SessionSyncState,
): CompletedSession {
  return {
    completedAt: new Date().toISOString(),
    durationSeconds,
    id: createSessionId(),
    sessionType,
    syncState,
  }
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

export function completePomodoroSession(state: PomodoroState, syncState: SessionSyncState) {
  const completedSession = createCompletedSession(
    state.sessionType,
    getSessionDuration(state.sessionType, state.settings),
    syncState,
  )
  const nextSession = getNextSession(state.sessionType, state.currentPomodoroCount)

  return {
    completedSession,
    nextState: {
      ...state,
      completedSessions: trimHistory([...state.completedSessions, completedSession]),
      currentPomodoroCount: nextSession.currentPomodoroCount,
      remainingSeconds: getSessionDuration(nextSession.sessionType, state.settings),
      sessionType: nextSession.sessionType,
      timerStatus: 'completed' as const,
    },
  }
}

export function advanceWithoutCompletion(state: PomodoroState): PomodoroState {
  const nextSession = getNextSession(state.sessionType, state.currentPomodoroCount)

  return {
    ...state,
    currentPomodoroCount: nextSession.currentPomodoroCount,
    remainingSeconds: getSessionDuration(nextSession.sessionType, state.settings),
    sessionType: nextSession.sessionType,
    timerStatus: 'idle',
  }
}

export function mergeSessions(
  localSessions: CompletedSession[],
  remoteSessions: CompletedSession[],
): CompletedSession[] {
  const merged = new Map<string, CompletedSession>()

  for (const session of [...localSessions, ...remoteSessions]) {
    const existing = merged.get(session.id)
    if (!existing || existing.syncState !== 'synced') {
      merged.set(session.id, session)
    }
  }

  return trimHistory([...merged.values()])
}

export function markSessionsSynced(
  sessions: CompletedSession[],
  syncedIds: string[],
): CompletedSession[] {
  const ids = new Set(syncedIds)
  return sessions.map((session) =>
    ids.has(session.id) ? { ...session, syncState: 'synced' as const } : session,
  )
}

export function clampStateToSettings(
  state: PomodoroState,
  settings: UserSettings,
  mode: 'soft' | 'reset-current',
): PomodoroState {
  const currentDuration = getSessionDuration(state.sessionType, settings)
  const remainingSeconds =
    mode === 'reset-current'
      ? currentDuration
      : Math.max(0, Math.min(state.remainingSeconds, currentDuration))

  return {
    ...state,
    remainingSeconds,
    settings,
  }
}
