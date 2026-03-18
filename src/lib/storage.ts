import {
  completePomodoroSession,
  createDefaultState,
  DEFAULT_SETTINGS,
  getSessionDuration,
  STORAGE_VERSION,
  trimHistory,
} from './pomodoro'
import type { CompletedSession, PomodoroState, StoredState, UserSettings } from './types'

const STORAGE_KEY = 'chacho-focus-state'
const SYNC_QUEUE_KEY = 'chacho-focus-sync-queue'

function normalizeSettings(value: unknown): UserSettings {
  if (!value || typeof value !== 'object') {
    return DEFAULT_SETTINGS
  }

  const candidate = value as Partial<UserSettings>
  const focusSeconds =
    typeof candidate.focusSeconds === 'number' && candidate.focusSeconds > 0
      ? Math.floor(candidate.focusSeconds)
      : DEFAULT_SETTINGS.focusSeconds
  const shortBreakSeconds =
    typeof candidate.shortBreakSeconds === 'number' && candidate.shortBreakSeconds > 0
      ? Math.floor(candidate.shortBreakSeconds)
      : DEFAULT_SETTINGS.shortBreakSeconds
  const longBreakSeconds =
    typeof candidate.longBreakSeconds === 'number' && candidate.longBreakSeconds > 0
      ? Math.floor(candidate.longBreakSeconds)
      : DEFAULT_SETTINGS.longBreakSeconds

  return {
    focusSeconds,
    longBreakSeconds,
    shortBreakSeconds,
  }
}

function normalizeSession(item: unknown): CompletedSession | null {
  if (!item || typeof item !== 'object') {
    return null
  }

  const candidate = item as Partial<CompletedSession>
  if (
    typeof candidate.id !== 'string' ||
    typeof candidate.completedAt !== 'string' ||
    typeof candidate.durationSeconds !== 'number'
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

  return {
    completedAt: candidate.completedAt,
    durationSeconds: Math.max(1, Math.floor(candidate.durationSeconds)),
    id: candidate.id,
    sessionType: candidate.sessionType,
    syncState:
      candidate.syncState === 'queued' || candidate.syncState === 'synced'
        ? candidate.syncState
        : 'local',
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

  const settings = normalizeSettings(candidate.settings)
  const completedSessions = trimHistory(
    candidate.completedSessions
      .map((item) => normalizeSession(item))
      .filter((item): item is CompletedSession => item !== null),
  )

  return {
    completedSessions,
    currentPomodoroCount: Math.max(0, Math.min(4, Math.floor(candidate.currentPomodoroCount))),
    remainingSeconds: Math.max(
      0,
      Math.min(
        Math.floor(candidate.remainingSeconds),
        getSessionDuration(candidate.sessionType, settings),
      ),
    ),
    sessionType: candidate.sessionType,
    settings,
    timerStatus: candidate.timerStatus,
  }
}

export function restorePomodoroState(): PomodoroState {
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

    return completePomodoroSession(
      {
        ...normalized,
        remainingSeconds: 0,
      },
      'local',
    ).nextState
  } catch {
    return createDefaultState()
  }
}

export function savePomodoroState(state: PomodoroState): void {
  if (typeof window === 'undefined') {
    return
  }

  const payload: StoredState = {
    ...state,
    lastUpdatedAt: new Date().toISOString(),
    version: STORAGE_VERSION,
  }

  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload))
}

export function restoreSyncQueue(): CompletedSession[] {
  if (typeof window === 'undefined') {
    return []
  }

  const raw = window.localStorage.getItem(SYNC_QUEUE_KEY)
  if (!raw) {
    return []
  }

  try {
    const parsed = JSON.parse(raw) as unknown[]
    if (!Array.isArray(parsed)) {
      return []
    }

    return parsed
      .map((item) => normalizeSession(item))
      .filter((item): item is CompletedSession => item !== null)
      .map((item) => ({ ...item, syncState: 'queued' as const }))
  } catch {
    return []
  }
}

export function saveSyncQueue(queue: CompletedSession[]): void {
  if (typeof window === 'undefined') {
    return
  }

  window.localStorage.setItem(SYNC_QUEUE_KEY, JSON.stringify(queue))
}
