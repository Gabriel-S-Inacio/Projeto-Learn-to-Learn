import { createHash, randomBytes } from 'node:crypto'
import type { PoolClient } from 'pg'
import { config } from '../config.js'
import { pool } from '../db/client.js'
import { AppError } from '../http/errors.js'
import { decryptSecret, encryptSecret } from './crypto.js'
import { exchangeTokens, GoogleError, googleScopes, listCalendars, revokeToken, synchronizeEvent, type GoogleTokens } from './provider.js'

type Connection = { encrypted_tokens: string | null; account_email: string | null; calendar_id: string | null; status: string; last_error_code: string | null }
type QueuedEvent = { booking_id: number; event_id: string; calendar_id: string; desired_status: string; payload: Record<string, unknown>; revision: number; synced_revision: number; attempts: number }
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const errorCode = (error: unknown) => error instanceof GoogleError ? error.code : 'GOOGLE_SYNC_ERROR'

export function googleCalendarConfigured() {
  return Boolean(config.GOOGLE_CLIENT_ID && config.GOOGLE_CLIENT_SECRET && config.GOOGLE_REDIRECT_URI && config.GOOGLE_TOKEN_ENCRYPTION_KEY)
}

function requireConfiguration() {
  if (!googleCalendarConfigured()) throw new AppError(503, 'GOOGLE_CALENDAR_DISABLED', 'A integração com Google Calendar não está configurada no servidor.')
}

async function withConnection<T>(operation: (client: PoolClient, connection: Connection) => Promise<T>) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query('INSERT INTO google_calendar_connection(id) VALUES (1) ON CONFLICT DO NOTHING')
    // Serializes refresh, synchronization and disconnect across API processes.
    const result = await client.query<Connection>('SELECT * FROM google_calendar_connection WHERE id = 1 FOR UPDATE')
    const value = await operation(client, result.rows[0]!)
    await client.query('COMMIT')
    return value
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally { client.release() }
}

async function audit(client: PoolClient, action: string, status: string, adminId?: number, bookingId?: number, failureCode?: string) {
  await client.query('INSERT INTO google_calendar_audit(action,status,admin_id,booking_id,failure_code) VALUES($1,$2,$3,$4,$5)', [action, status, adminId ?? null, bookingId ?? null, failureCode ?? null])
}

async function storeError(client: PoolClient, error: unknown) {
  await client.query("UPDATE google_calendar_connection SET status = 'ERROR', last_error_code = $1, updated_at = now() WHERE id = 1", [errorCode(error)])
}

async function accessToken(client: PoolClient, connection: Connection) {
  if (!connection.encrypted_tokens) throw new AppError(409, 'GOOGLE_CALENDAR_DISCONNECTED', 'Conecte o Google Calendar para continuar.')
  let tokens = decryptSecret<GoogleTokens>(connection.encrypted_tokens)
  if (tokens.expiresAt <= Date.now() + 60_000) {
    tokens = await exchangeTokens({ grant_type: 'refresh_token', refresh_token: tokens.refreshToken }, tokens.refreshToken)
    connection.encrypted_tokens = encryptSecret(tokens)
    await client.query('UPDATE google_calendar_connection SET encrypted_tokens = $1, updated_at = now() WHERE id = 1', [connection.encrypted_tokens])
  }
  return tokens.accessToken
}

export async function calendarStatus() {
  const configured = googleCalendarConfigured()
  if (!configured) return { configured, status: 'DISCONNECTED', accountEmail: null, calendarId: null, lastErrorCode: null, pending: 0 }
  const result = await pool.query<Connection>('SELECT * FROM google_calendar_connection WHERE id = 1')
  const connection = result.rows[0]
  const pending = await pool.query<{ count: number; failed: number }>('SELECT count(*)::integer AS count, count(*) FILTER (WHERE last_error_code IS NOT NULL)::integer AS failed FROM google_calendar_events WHERE revision > synced_revision')
  return {
    configured, status: connection?.status === 'ERROR' || (connection?.encrypted_tokens && pending.rows[0]!.failed > 0) ? 'ERROR' : connection?.encrypted_tokens ? 'CONNECTED' : 'DISCONNECTED',
    accountEmail: connection?.account_email ?? null, calendarId: connection?.calendar_id ?? null,
    lastErrorCode: connection?.last_error_code ?? null, pending: pending.rows[0]!.count,
  }
}

export async function beginCalendarOAuth(adminId: number, sessionHash: string) {
  requireConfiguration()
  const state = randomBytes(32).toString('base64url')
  const verifier = randomBytes(48).toString('base64url')
  await withConnection(async (client) => {
    await client.query('DELETE FROM google_calendar_oauth_states WHERE expires_at <= now() OR (admin_id = $1 AND session_hash = $2)', [adminId, sessionHash])
    await client.query("INSERT INTO google_calendar_oauth_states(state_hash,admin_id,session_hash,encrypted_verifier,expires_at) VALUES($1,$2,$3,$4,now() + interval '10 minutes')", [hash(state), adminId, sessionHash, encryptSecret(verifier)])
    await audit(client, 'CONNECT_STARTED', 'PENDING', adminId)
  })
  const params = new URLSearchParams({ client_id: config.GOOGLE_CLIENT_ID!, redirect_uri: config.GOOGLE_REDIRECT_URI!, response_type: 'code', scope: googleScopes.join(' '), access_type: 'offline', prompt: 'consent', state, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', login_hint: config.GOOGLE_CALENDAR_ACCOUNT_EMAIL })
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`
}

export async function finishCalendarOAuth(adminId: number, sessionHash: string, state: string, code?: string) {
  requireConfiguration()
  const connected = await withConnection(async (client, connection) => {
    const result = await client.query<{ encrypted_verifier: string }>('DELETE FROM google_calendar_oauth_states WHERE state_hash = $1 AND admin_id = $2 AND session_hash = $3 AND expires_at > now() RETURNING encrypted_verifier', [hash(state), adminId, sessionHash])
    if (!result.rows[0]) throw new AppError(400, 'GOOGLE_OAUTH_STATE_INVALID', 'Autorização expirada ou inválida. Inicie a conexão novamente.')
    try {
      if (!code) throw new GoogleError('GOOGLE_CONSENT_DENIED')
      const tokens = await exchangeTokens({ grant_type: 'authorization_code', code, redirect_uri: config.GOOGLE_REDIRECT_URI!, code_verifier: decryptSecret<string>(result.rows[0].encrypted_verifier) })
      const calendars = await listCalendars(tokens.accessToken)
      const primary = calendars.find((calendar) => calendar.primary && calendar.id.toLowerCase() === config.GOOGLE_CALENDAR_ACCOUNT_EMAIL.toLowerCase())
      if (!primary) {
        await revokeToken(tokens.refreshToken).catch(() => undefined)
        throw new GoogleError('GOOGLE_ACCOUNT_MISMATCH')
      }
      const calendarId = calendars.some((calendar) => calendar.id === connection.calendar_id) ? connection.calendar_id! : primary.id
      await client.query("UPDATE google_calendar_connection SET encrypted_tokens=$1, account_email=$2, calendar_id=$3, status='CONNECTED', last_error_code=NULL, updated_at=now() WHERE id=1", [encryptSecret(tokens), primary.id, calendarId])
      // Include upcoming confirmed lessons on connection, preserving any existing event IDs.
      const bookings = await client.query<{ id: number }>("SELECT b.id FROM lesson_bookings b JOIN lesson_slots s ON s.id=b.slot_id WHERE b.cancelled_at IS NULL AND s.status='BOOKED' AND s.starts_at > now()")
      for (const booking of bookings.rows) await queueCalendarBooking(client, booking.id)
      await audit(client, 'CONNECTED', 'SUCCESS', adminId)
      return true
    } catch (error) {
      await storeError(client, error)
      await audit(client, 'CONNECTED', 'FAILED', adminId, undefined, errorCode(error))
      return false
    }
  })
  if (connected) await syncCalendar()
  return connected
}

async function authorizedOperation<T>(operation: (client: PoolClient, connection: Connection, token: string) => Promise<T>) {
  requireConfiguration()
  const outcome = await withConnection(async (client, connection) => {
    if (!connection.encrypted_tokens) throw new AppError(409, 'GOOGLE_CALENDAR_DISCONNECTED', 'Conecte o Google Calendar para continuar.')
    try { return { value: await operation(client, connection, await accessToken(client, connection)) } }
    catch (error) {
      if (error instanceof AppError) throw error
      await storeError(client, error)
      return { error: true }
    }
  })
  if ('error' in outcome) throw new AppError(502, 'GOOGLE_CALENDAR_ERROR', 'Não foi possível acessar o Google Calendar. Tente novamente ou reconecte a conta.')
  return outcome.value
}

export async function availableCalendars() {
  return authorizedOperation(async (_client, _connection, token) => listCalendars(token))
}

export async function selectCalendar(adminId: number, calendarId: string) {
  await authorizedOperation(async (client, _connection, token) => {
    const calendars = await listCalendars(token)
    const calendar = calendars.find((item) => calendarId === 'primary' ? item.primary : item.id === calendarId)
    if (!calendar) throw new AppError(422, 'GOOGLE_CALENDAR_NOT_WRITABLE', 'Selecione um calendário com permissão de escrita.')
    await client.query("UPDATE google_calendar_connection SET calendar_id=$1, status='CONNECTED', last_error_code=NULL, updated_at=now() WHERE id=1", [calendar.id])
    await audit(client, 'CALENDAR_SELECTED', 'SUCCESS', adminId)
  })
}

export async function disconnectCalendar(adminId: number) {
  // Local disable and deletion of OAuth state happen before best-effort remote revocation.
  const token = await withConnection(async (client, connection) => {
    let refreshToken: string | undefined
    try { if (connection.encrypted_tokens) refreshToken = decryptSecret<GoogleTokens>(connection.encrypted_tokens).refreshToken } catch { /* A lost key must not prevent disconnection. */ }
    await client.query("UPDATE google_calendar_connection SET encrypted_tokens=NULL, account_email=NULL, calendar_id=NULL, status='DISCONNECTED', last_error_code=NULL, updated_at=now() WHERE id=1")
    await client.query('DELETE FROM google_calendar_oauth_states')
    await audit(client, 'DISCONNECTED', 'SUCCESS', adminId)
    return refreshToken
  })
  let revocationFailed = false
  if (token) {
    try { await revokeToken(token) }
    catch { revocationFailed = true; await pool.query("INSERT INTO google_calendar_audit(admin_id,action,status,failure_code) VALUES($1,'REVOKE','FAILED','GOOGLE_REVOCATION_FAILED')", [adminId]) }
  }
  return { revocationFailed }
}

export async function queueCalendarBooking(client: PoolClient, bookingId: number, cancelled = false) {
  if (!googleCalendarConfigured()) return
  if (cancelled) {
    await client.query("UPDATE google_calendar_events SET desired_status='CANCELLED', revision=revision+1, attempts=0, next_attempt_at=now(), last_error_code=NULL, updated_at=now() WHERE booking_id=$1 AND desired_status <> 'CANCELLED'", [bookingId])
    return
  }
  const result = await client.query<{ starts_at: Date; duration_minutes: number; type: string; calendar_id: string }>(
    `SELECT s.starts_at,s.duration_minutes,b.type,c.calendar_id FROM lesson_bookings b
     JOIN lesson_slots s ON s.id=b.slot_id CROSS JOIN google_calendar_connection c
     WHERE b.id=$1 AND b.cancelled_at IS NULL AND c.encrypted_tokens IS NOT NULL AND c.id=1
     FOR UPDATE OF b,s`, [bookingId])
  const booking = result.rows[0]
  if (!booking) return
  const payload = {
    summary: `Learn to Learn — ${booking.type === 'REGULAR' ? 'Aula regular' : 'Aula experimental'}`,
    description: `Reserva ${bookingId} no Learn to Learn. Consulte os detalhes no painel administrativo.`,
    start: { dateTime: booking.starts_at.toISOString(), timeZone: 'America/Sao_Paulo' },
    end: { dateTime: new Date(booking.starts_at.getTime() + booking.duration_minutes * 60_000).toISOString(), timeZone: 'America/Sao_Paulo' },
    visibility: 'private', extendedProperties: { private: { learnToLearnBooking: String(bookingId) } },
  }
  await client.query(`INSERT INTO google_calendar_events(booking_id,event_id,calendar_id,desired_status,payload)
    VALUES($1,$2,$3,'ACTIVE',$4) ON CONFLICT(booking_id) DO UPDATE SET
    payload=EXCLUDED.payload, desired_status='ACTIVE', revision=google_calendar_events.revision+1,
    attempts=0,next_attempt_at=now(),last_error_code=NULL,updated_at=now()
    WHERE google_calendar_events.payload IS DISTINCT FROM EXCLUDED.payload OR google_calendar_events.desired_status <> 'ACTIVE'`,
  [bookingId, randomBytes(20).toString('hex'), booking.calendar_id, JSON.stringify(payload)])
}

export async function syncCalendar(bookingId?: number) {
  if (!googleCalendarConfigured()) return
  // Every Google/storage failure here is isolated from the completed lesson transaction.
  try {
    for (let index = 0; index < (bookingId ? 1 : 10); index++) {
      const processed = await withConnection(async (client, connection) => {
        if (!connection.encrypted_tokens) return false
        const result = await client.query<QueuedEvent>(`SELECT * FROM google_calendar_events WHERE revision > synced_revision AND next_attempt_at <= now()
          AND ($1::integer IS NULL OR booking_id=$1) ORDER BY updated_at LIMIT 1 FOR UPDATE SKIP LOCKED`, [bookingId ?? null])
        const event = result.rows[0]
        if (!event) return false
        try {
          const token = await accessToken(client, connection)
          await synchronizeEvent(token, event.calendar_id, event.event_id, event.payload, event.desired_status === 'CANCELLED', event.synced_revision > 0)
          await client.query('UPDATE google_calendar_events SET synced_revision=revision, attempts=0, last_error_code=NULL, updated_at=now() WHERE booking_id=$1', [event.booking_id])
          await client.query("UPDATE google_calendar_connection SET status='CONNECTED',last_error_code=NULL,updated_at=now() WHERE id=1")
          await audit(client, event.desired_status === 'CANCELLED' ? 'EVENT_CANCELLED' : 'EVENT_SYNCED', 'SUCCESS', undefined, event.booking_id)
        } catch (error) {
          await client.query("UPDATE google_calendar_events SET attempts=attempts+1,last_error_code=$2,next_attempt_at=now()+($3 * interval '1 second'),updated_at=now() WHERE booking_id=$1", [event.booking_id, errorCode(error), Math.min(600, 30 * 2 ** Math.min(event.attempts, 5))])
          await storeError(client, error)
          await audit(client, 'EVENT_SYNC', 'FAILED', undefined, event.booking_id, errorCode(error))
        }
        return true
      })
      if (!processed) break
    }
  } catch { /* Business transactions remain valid even if the integration storage is unavailable. */ }
}

export async function retryCalendarSync() {
  requireConfiguration()
  await pool.query('UPDATE google_calendar_events SET next_attempt_at=now() WHERE revision > synced_revision')
  await syncCalendar()
}

export function startCalendarSync() {
  if (!googleCalendarConfigured()) return () => undefined
  let running = false
  const tick = async () => {
    if (running) return
    running = true
    try { await syncCalendar() } finally { running = false }
  }
  const timer = setInterval(() => { void tick() }, 30_000)
  timer.unref()
  void tick()
  return () => clearInterval(timer)
}
