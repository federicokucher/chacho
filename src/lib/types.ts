export type TimerStatus = 'idle' | 'running' | 'paused' | 'completed'
export type SessionType = 'focus' | 'shortBreak' | 'longBreak'
export type SessionSyncState = 'local' | 'queued' | 'synced'
export type SyncStatus = 'disabled' | 'signed-out' | 'syncing' | 'synced' | 'pending' | 'error'

export type UserSettings = {
  focusSeconds: number
  longBreakSeconds: number
  shortBreakSeconds: number
}

export type CompletedSession = {
  completedAt: string
  durationSeconds: number
  id: string
  sessionType: SessionType
  syncState: SessionSyncState
}

export type PomodoroState = {
  completedSessions: CompletedSession[]
  currentPomodoroCount: number
  remainingSeconds: number
  sessionType: SessionType
  settings: UserSettings
  timerStatus: TimerStatus
}

export type StoredState = PomodoroState & {
  lastUpdatedAt: string
  version: number
}
