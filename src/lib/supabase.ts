import { createClient } from '@supabase/supabase-js'
import type { User } from '@supabase/supabase-js'

import type { CompletedSession, UserSettings } from './types'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY

let supabaseClient: ReturnType<typeof createClient> | null = null

export function isSupabaseConfigured(): boolean {
  return (
    typeof supabaseUrl === 'string' &&
    !!supabaseUrl &&
    typeof supabaseAnonKey === 'string' &&
    !!supabaseAnonKey
  )
}

export function getSupabaseClient() {
  if (!isSupabaseConfigured()) {
    return null
  }

  if (!supabaseClient) {
    supabaseClient = createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        persistSession: true,
      },
    })
  }

  return supabaseClient
}

function getRedirectUrl(): string {
  if (typeof window === 'undefined') {
    return ''
  }

  return window.location.origin
}

export async function signInWithGoogle() {
  const client = getSupabaseClient()
  if (!client) {
    return { error: new Error('Supabase env vars are missing.') }
  }

  return client.auth.signInWithOAuth({
    options: {
      redirectTo: getRedirectUrl(),
    },
    provider: 'google',
  })
}

export async function signInWithMagicLink(email: string) {
  const client = getSupabaseClient()
  if (!client) {
    return { error: new Error('Supabase env vars are missing.') }
  }

  return client.auth.signInWithOtp({
    email,
    options: {
      emailRedirectTo: getRedirectUrl(),
    },
  })
}

export async function signOutFromSupabase() {
  const client = getSupabaseClient()
  if (!client) {
    return { error: new Error('Supabase env vars are missing.') }
  }

  return client.auth.signOut()
}

export async function ensureProfile(user: User) {
  const client = getSupabaseClient() as any
  if (!client) {
    return { data: null, error: new Error('Supabase env vars are missing.') }
  }

  return client.from('profiles').upsert(
    {
      avatar_url: user.user_metadata.avatar_url ?? null,
      display_name: user.user_metadata.full_name ?? user.user_metadata.name ?? null,
      email: user.email ?? null,
      user_id: user.id,
    },
    { onConflict: 'user_id' },
  )
}

export async function fetchRemoteSessions(userId: string): Promise<CompletedSession[]> {
  const client = getSupabaseClient() as any
  if (!client) {
    return []
  }

  const { data, error } = await client
    .from('pomodoro_sessions')
    .select('id, session_type, duration_seconds, completed_at')
    .eq('user_id', userId)
    .order('completed_at', { ascending: true })
    .limit(200)

  if (error || !data) {
    return []
  }

  return (data as any[]).map((row) => ({
    completedAt: row.completed_at,
    durationSeconds: row.duration_seconds,
    id: row.id,
    sessionType: row.session_type as CompletedSession['sessionType'],
    syncState: 'synced' as const,
  }))
}

export async function fetchRemoteSettings(userId: string): Promise<UserSettings | null> {
  const client = getSupabaseClient() as any
  if (!client) {
    return null
  }

  const { data, error } = await client
    .from('pomodoro_settings')
    .select('focus_seconds, short_break_seconds, long_break_seconds')
    .eq('user_id', userId)
    .maybeSingle()

  if (error || !data) {
    return null
  }

  return {
    focusSeconds: data.focus_seconds,
    longBreakSeconds: data.long_break_seconds,
    shortBreakSeconds: data.short_break_seconds,
  }
}

export async function upsertRemoteSettings(userId: string, settings: UserSettings) {
  const client = getSupabaseClient() as any
  if (!client) {
    return { error: new Error('Supabase env vars are missing.') }
  }

  return client.from('pomodoro_settings').upsert(
    {
      focus_seconds: settings.focusSeconds,
      long_break_seconds: settings.longBreakSeconds,
      short_break_seconds: settings.shortBreakSeconds,
      user_id: userId,
    },
    { onConflict: 'user_id' },
  )
}

export async function syncSessions(userId: string, sessions: CompletedSession[]) {
  const client = getSupabaseClient() as any
  if (!client || sessions.length === 0) {
    return { error: null }
  }

  return client.from('pomodoro_sessions').upsert(
    sessions.map((session) => ({
      completed_at: session.completedAt,
      duration_seconds: session.durationSeconds,
      id: session.id,
      session_type: session.sessionType,
      user_id: userId,
    })),
    {
      onConflict: 'id',
    },
  )
}
