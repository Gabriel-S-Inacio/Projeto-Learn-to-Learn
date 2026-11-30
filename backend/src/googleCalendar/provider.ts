import { config } from '../config.js'

export const googleScopes = ['https://www.googleapis.com/auth/calendar.calendarlist.readonly', 'https://www.googleapis.com/auth/calendar.events']
const apiBase = 'https://www.googleapis.com/calendar/v3'
export type GoogleTokens = { accessToken: string; refreshToken: string; expiresAt: number }
export type Calendar = { id: string; summary: string; primary?: boolean; accessRole: string }

export class GoogleError extends Error {
  constructor(public readonly code: string, public readonly status = 0) { super(code) }
}

export async function googleRequest(url: string, options: RequestInit = {}) {
  let response: Response
  try { response = await fetch(url, { ...options, signal: AbortSignal.timeout(5_000) }) }
  catch { throw new GoogleError('GOOGLE_UNAVAILABLE') }
  if (!response.ok) throw new GoogleError(response.status === 401 ? 'GOOGLE_AUTHORIZATION_REQUIRED' : response.status === 403 ? 'GOOGLE_PERMISSION_DENIED' : 'GOOGLE_API_ERROR', response.status)
  return response
}

export async function exchangeTokens(parameters: Record<string, string>, previousRefreshToken?: string): Promise<GoogleTokens> {
  const response = await googleRequest('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: config.GOOGLE_CLIENT_ID!, client_secret: config.GOOGLE_CLIENT_SECRET!, ...parameters }),
  })
  const data = await response.json() as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string }
  const refreshToken = data.refresh_token || previousRefreshToken
  if (!data.access_token || !refreshToken || !data.expires_in || data.expires_in <= 0) throw new GoogleError('GOOGLE_OFFLINE_ACCESS_REQUIRED')
  if (parameters.grant_type === 'authorization_code' && !googleScopes.every((scope) => data.scope?.split(' ').includes(scope))) throw new GoogleError('GOOGLE_SCOPES_REQUIRED')
  return { accessToken: data.access_token, refreshToken, expiresAt: Date.now() + data.expires_in * 1000 }
}

export async function listCalendars(accessToken: string) {
  const calendars: Calendar[] = []
  let pageToken = ''
  do {
    const params = new URLSearchParams({ minAccessRole: 'writer', maxResults: '250' })
    if (pageToken) params.set('pageToken', pageToken)
    const response = await googleRequest(`${apiBase}/users/me/calendarList?${params}`, { headers: { Authorization: `Bearer ${accessToken}` } })
    const page = await response.json() as { items?: Calendar[]; nextPageToken?: string }
    calendars.push(...(page.items || []).filter((calendar) => ['owner', 'writer'].includes(calendar.accessRole)))
    pageToken = page.nextPageToken || ''
  } while (pageToken)
  return calendars.map(({ id, summary, primary, accessRole }) => ({ id, summary, primary: Boolean(primary), accessRole }))
}

export async function synchronizeEvent(accessToken: string, calendarId: string, eventId: string, payload: Record<string, unknown>, cancelled: boolean, previouslySynced: boolean) {
  const collection = `${apiBase}/calendars/${encodeURIComponent(calendarId)}/events`
  const eventUrl = `${collection}/${eventId}?sendUpdates=none`
  const headers = { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' }
  if (cancelled) {
    try { await googleRequest(eventUrl, { method: 'DELETE', headers }) }
    catch (error) { if (!(error instanceof GoogleError) || ![404, 410].includes(error.status)) throw error }
    return
  }
  if (previouslySynced) {
    try { await googleRequest(eventUrl, { method: 'PATCH', headers, body: JSON.stringify(payload) }); return }
    catch (error) { if (!(error instanceof GoogleError) || error.status !== 404) throw error }
  }
  try { await googleRequest(`${collection}?sendUpdates=none`, { method: 'POST', headers, body: JSON.stringify({ id: eventId, ...payload }) }) }
  catch (error) {
    // The insert may have succeeded before a timeout. The persisted ID makes retries safe.
    if (!(error instanceof GoogleError) || error.status !== 409) throw error
    await googleRequest(eventUrl, { method: 'PATCH', headers, body: JSON.stringify(payload) })
  }
}

export async function revokeToken(token: string) {
  await googleRequest('https://oauth2.googleapis.com/revoke', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token }) })
}
