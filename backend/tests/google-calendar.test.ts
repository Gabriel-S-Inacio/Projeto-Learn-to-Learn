import { createHash } from 'node:crypto'
import bcrypt from 'bcryptjs'
import request from 'supertest'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app.js'
import { config } from '../src/config.js'
import { pool } from '../src/db/client.js'
import { encryptSecret, decryptSecret } from '../src/googleCalendar/crypto.js'
import { googleScopes } from '../src/googleCalendar/provider.js'
import { queueCalendarBooking, syncCalendar } from '../src/googleCalendar/service.js'
import { resetRateLimitsForTests } from '../src/security/rateLimit.js'

const app = createApp()
const base = '/api/admin/google-calendar'
const teacher = 'learntolearn.adm@gmail.com'
const fakeConfig = {
  GOOGLE_CLIENT_ID: 'test-client-id', GOOGLE_CLIENT_SECRET: 'test-client-secret',
  GOOGLE_REDIRECT_URI: 'http://localhost:3001/api/admin/google-calendar/callback',
  GOOGLE_TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'), GOOGLE_CALENDAR_ACCOUNT_EMAIL: teacher,
}
const originalConfig = Object.fromEntries(Object.keys(fakeConfig).map(key => [key, config[key as keyof typeof config]]))
type Call = { url: string; method: string; body: string }
let calls: Call[], events: Map<string, Record<string, unknown>>, failure: string, wrongAccount: boolean, paginate: boolean, denyScopes: boolean, noRefresh: boolean, holdInsert: (() => Promise<void>) | undefined
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

function mockGoogle() {
  return vi.fn(async (resource: string | URL | Request, input: RequestInit = {}) => {
    const url = String(resource), method = input.method || 'GET', body = String(input.body || '')
    calls.push({ url, method, body })
    if (url.includes('challenges.cloudflare.com/turnstile')) return json({ success: true })
    if (url.includes('api.resend.com/emails')) return json({ id: 'test-notification' })
    if (url === 'https://oauth2.googleapis.com/token') {
      if (failure === 'refresh' && new URLSearchParams(body).get('grant_type') === 'refresh_token') return json({ error: 'invalid_grant' }, 400)
      return json({ access_token: 'private-access-token', refresh_token: noRefresh ? undefined : 'private-refresh-token', expires_in: 3600, scope: denyScopes ? googleScopes[0] : googleScopes.join(' ') })
    }
    if (url === 'https://oauth2.googleapis.com/revoke') return json({}, failure === 'revoke' ? 500 : 200)
    if (url.includes('/users/me/calendarList')) {
      if (failure === 'list') return json({ error: 'private-access-token' }, 500)
      const secondary = { id: 'secondary@example.test', summary: 'Aulas', accessRole: 'writer' }
      if (url.includes('pageToken=')) return json({ items: [secondary] })
      return json({ items: [{ id: wrongAccount ? 'wrong@example.test' : teacher, primary: true, summary: 'Principal', accessRole: 'owner' }, { id: 'readonly', summary: 'Leitura', accessRole: 'reader' }, ...(paginate ? [] : [secondary])], nextPageToken: paginate ? 'next-page' : undefined })
    }
    if (url.includes('/events')) {
      const parsed = new URL(url), pieces = parsed.pathname.split('/'), marker = pieces.indexOf('events')
      const event = body ? JSON.parse(body) : {}, eventId = pieces[marker + 1] || event.id
      const key = `${decodeURIComponent(pieces[marker - 1]!)}/${eventId}`
      if (failure === 'all' || (failure === 'patch' && method === 'PATCH') || (failure === 'delete' && method === 'DELETE')) return json({ error: 'Google secret response' }, 500)
      if (method === 'POST') {
        if (holdInsert) await holdInsert()
        if (events.has(key)) return json({}, 409)
        events.set(key, event)
        if (failure === 'insert-timeout') throw new Error('Simulated timeout after Google committed')
        return json({ id: eventId })
      }
      if (!events.has(key)) return json({}, 404)
      if (method === 'PATCH') { events.set(key, { ...events.get(key), ...event }); return json({ id: eventId }) }
      if (method === 'DELETE') { events.delete(key); return new Response(null, { status: 204 }) }
    }
    throw new Error('External requests are forbidden in this test')
  })
}

async function admin() {
  const hash = await bcrypt.hash('test-password', 4)
  const { rows } = await pool.query("INSERT INTO users(name,email,password_hash,role) VALUES('Professor','admin@example.test',$1,'ADMIN') RETURNING id", [hash])
  const agent = request.agent(app)
  expect((await agent.post('/api/auth/login').send({ email: 'admin@example.test', password: 'test-password', turnstileToken: 'test-token' })).status).toBe(200)
  return { agent, id: rows[0].id as number }
}
async function student() {
  const agent = request.agent(app)
  const response = await agent.post('/api/auth/register').send({ name: 'Aluno privado', email: 'student@example.test', phone: '11999999999', password: 'test-password', turnstileToken: 'test-token' })
  expect(response.status).toBe(201)
  return { agent, id: response.body.user.id as number }
}
async function connect(agent: request.SuperAgentTest) {
  const response = await agent.post(`${base}/connect`)
  expect(response.status).toBe(200)
  const url = new URL(response.body.authorizationUrl)
  const callback = await agent.get(`${base}/callback`).query({ state: url.searchParams.get('state'), code: 'test-code' })
  return { url, callback }
}
async function slot(hours = 72) {
  const { rows } = await pool.query("INSERT INTO lesson_slots(starts_at,duration_minutes,status,notes) VALUES($1,60,'AVAILABLE','private internal note') RETURNING id", [new Date(Date.now() + hours * 3_600_000)])
  return rows[0].id as number
}
async function setupBooking() {
  const owner = await admin(), learner = await student()
  expect((await connect(owner.agent)).callback.headers.location).toContain('calendar=connected')
  const slotId = await slot()
  const response = await learner.agent.post('/api/bookings').send({ slotId })
  expect(response.status).toBe(201)
  return { owner, learner, slotId, bookingId: response.body.booking.bookingId as number }
}
const googleCalls = () => calls.filter(call => call.url.includes('googleapis.com') || call.url.includes('accounts.google.com'))
const eventCalls = (method?: string) => calls.filter(call => call.url.includes('/events') && (!method || call.method === method))

beforeAll(async () => {
  const url = new URL(config.DATABASE_URL)
  if (config.NODE_ENV !== 'test' || url.hostname !== 'postgres-test' || url.pathname !== '/learn_to_learn_test') throw new Error('Use exclusively Docker Compose profile test (tmpfs).')
})
beforeEach(async () => {
  Object.assign(config, fakeConfig)
  resetRateLimitsForTests()
  await pool.query('TRUNCATE google_calendar_events, google_calendar_oauth_states, google_calendar_audit, google_calendar_connection, users, lesson_slots RESTART IDENTITY CASCADE')
  calls = []; events = new Map(); failure = ''; wrongAccount = false; paginate = false; denyScopes = false; noRefresh = false; holdInsert = undefined
  vi.stubGlobal('fetch', mockGoogle())
})
afterEach(() => { Object.assign(config, originalConfig); vi.unstubAllGlobals() })
afterAll(() => pool.end())

describe('Google Calendar OAuth and ADMIN configuration', () => {
  it('stays disabled without credentials and never calls Google for bookings', async () => {
    config.GOOGLE_CLIENT_ID = undefined
    const owner = await admin(), learner = await student()
    expect((await owner.agent.get(`${base}/status`)).body).toMatchObject({ configured: false, status: 'DISCONNECTED' })
    expect((await owner.agent.post(`${base}/connect`)).status).toBe(503)
    expect((await learner.agent.post('/api/bookings').send({ slotId: await slot() })).status).toBe(201)
    expect(googleCalls()).toHaveLength(0)
  })

  it('rejects anonymous and STUDENT access to every configuration/callback endpoint', async () => {
    const learner = await student()
    for (const [method, path] of [['get','/status'],['get','/calendars'],['get','/callback'],['post','/connect'],['patch','/calendar'],['post','/disconnect'],['post','/sync']] as const) {
      expect((await request(app)[method](`${base}${path}`)).status).toBe(401)
      expect((await learner.agent[method](`${base}${path}`)).status).toBe(403)
    }
    expect(googleCalls()).toHaveLength(0)
  })

  it('rejects a foreign origin for administrative mutations', async () => {
    const { agent } = await admin()
    expect((await agent.post(`${base}/connect`).set('Origin','https://foreign.example.test')).status).toBe(403)
  })

  it('uses offline consent, minimal scopes, encrypted PKCE, hashed one-time state and no frontend tokens', async () => {
    const { agent } = await admin()
    const { url, callback } = await connect(agent)
    expect(url.searchParams.get('scope')?.split(' ')).toEqual(googleScopes)
    expect(url.searchParams.get('access_type')).toBe('offline')
    expect(url.searchParams.get('prompt')).toBe('consent')
    expect(url.searchParams.get('login_hint')).toBe(teacher)
    expect(url.searchParams.has('client_secret')).toBe(false)
    const tokenCall = calls.find(call=>call.url.endsWith('/token'))!
    const verifier = new URLSearchParams(tokenCall.body).get('code_verifier')!
    expect(createHash('sha256').update(verifier).digest('base64url')).toBe(url.searchParams.get('code_challenge'))
    expect(callback.status).toBe(303)
    const { rows } = await pool.query('SELECT * FROM google_calendar_connection')
    expect(rows[0].encrypted_tokens).not.toContain('private-access-token')
    expect(rows[0].encrypted_tokens).not.toContain('private-refresh-token')
    expect(decryptSecret(rows[0].encrypted_tokens)).toMatchObject({ accessToken:'private-access-token',refreshToken:'private-refresh-token' })
    const status = await agent.get(`${base}/status`)
    expect(status.headers['cache-control']).toBe('no-store')
    expect(status.body).toMatchObject({ configured:true,status:'CONNECTED',accountEmail:teacher,calendarId:teacher })
    expect(JSON.stringify(status.body)).not.toMatch(/private-|encrypted_tokens|refreshToken|accessToken/)
    expect((await agent.get(`${base}/callback`).query({state:url.searchParams.get('state'),code:'replay'})).status).toBe(400)
  })

  it('binds OAuth state to the initiating session and expires it', async () => {
    const { agent } = await admin()
    const other = request.agent(app)
    await other.post('/api/auth/login').send({email:'admin@example.test',password:'test-password',turnstileToken:'test-token'})
    const start = await agent.post(`${base}/connect`), state = new URL(start.body.authorizationUrl).searchParams.get('state')!
    const stored = (await pool.query('SELECT * FROM google_calendar_oauth_states')).rows[0]
    expect(stored.state_hash).not.toBe(state)
    expect(stored.encrypted_verifier).toMatch(/^v1\./)
    expect((await other.get(`${base}/callback`).query({state,code:'test-code'})).status).toBe(400)
    await pool.query("UPDATE google_calendar_oauth_states SET expires_at=now()-interval '1 second'")
    expect((await agent.get(`${base}/callback`).query({state,code:'test-code'})).status).toBe(400)
    expect(googleCalls()).toHaveLength(0)
  })

  it('records consent denial without exposing the Google error or contacting token APIs', async () => {
    const { agent } = await admin(), start = await agent.post(`${base}/connect`)
    const response = await agent.get(`${base}/callback`).query({state:new URL(start.body.authorizationUrl).searchParams.get('state'),error:'access_denied'})
    expect(response.headers.location).toContain('calendar=error')
    expect((await agent.get(`${base}/status`)).body).toMatchObject({status:'ERROR',lastErrorCode:'GOOGLE_CONSENT_DENIED'})
    expect(googleCalls()).toHaveLength(0)
  })

  it('rejects another Google account, revoking its unused grant', async () => {
    const { agent } = await admin(); wrongAccount = true
    expect((await connect(agent)).callback.headers.location).toContain('calendar=error')
    expect((await pool.query('SELECT encrypted_tokens FROM google_calendar_connection')).rows[0].encrypted_tokens).toBeNull()
    expect((await agent.get(`${base}/status`)).body.lastErrorCode).toBe('GOOGLE_ACCOUNT_MISMATCH')
    expect(calls.some(call=>call.url.endsWith('/revoke'))).toBe(true)
  })

  it.each(['refresh','scopes'])('requires offline refresh credentials and complete scopes: %s', async kind => {
    const { agent } = await admin(); noRefresh = kind==='refresh'; denyScopes = kind==='scopes'
    expect((await connect(agent)).callback.headers.location).toContain('calendar=error')
    expect((await pool.query('SELECT encrypted_tokens FROM google_calendar_connection')).rows[0].encrypted_tokens).toBeNull()
  })

  it('lists all writable calendar pages and permits primary or another writable calendar', async () => {
    const { agent } = await admin(); paginate = true
    await connect(agent)
    const listed = await agent.get(`${base}/calendars`)
    expect(listed.body.calendars.map((calendar:{id:string})=>calendar.id)).toEqual([teacher,'secondary@example.test'])
    expect((await agent.patch(`${base}/calendar`).send({calendarId:'readonly'})).status).toBe(422)
    expect((await agent.patch(`${base}/calendar`).send({calendarId:'secondary@example.test'})).body.calendarId).toBe('secondary@example.test')
    expect((await agent.patch(`${base}/calendar`).send({calendarId:'primary'})).body.calendarId).toBe(teacher)
  })

  it('authenticates encrypted data and detects tampering', () => {
    const ciphertext = encryptSecret({token:'test-token'})
    expect(decryptSecret(ciphertext)).toEqual({token:'test-token'})
    const pieces=ciphertext.split('.');pieces[2]=Buffer.alloc(16).toString('base64url')
    expect(()=>decryptSecret(pieces.join('.'))).toThrow()
  })
})

describe('durable synchronization and business regression', () => {
  it('creates a private event after a confirmed booking, without student data, and is idempotent concurrently', async () => {
    const { bookingId, owner } = await setupBooking()
    expect(events.size).toBe(1)
    const body = [...events.values()][0]!
    expect(body).toMatchObject({visibility:'private',start:{timeZone:'America/Sao_Paulo'},extendedProperties:{private:{learnToLearnBooking:String(bookingId)}}})
    expect(JSON.stringify(body)).not.toMatch(/student@example|11999999999|Aluno privado|private internal note/)
    await Promise.all([syncCalendar(bookingId),syncCalendar(bookingId),syncCalendar(bookingId)])
    const client=await pool.connect();try{await queueCalendarBooking(client,bookingId)}finally{client.release()}
    await owner.agent.post(`${base}/sync`)
    expect(eventCalls('POST')).toHaveLength(1)
    expect((await owner.agent.get(`${base}/status`)).body.pending).toBe(0)
  })

  it('uses the selected calendar for new events and preserves the calendar and ID on reschedule', async () => {
    const { owner, learner, bookingId } = await setupBooking()
    const original=[...events.keys()][0]!
    await owner.agent.patch(`${base}/calendar`).send({calendarId:'secondary@example.test'})
    const newSlot=await slot(96)
    expect((await learner.agent.patch(`/api/bookings/${bookingId}/reschedule`).send({newSlotId:newSlot})).status).toBe(200)
    expect([...events.keys()]).toEqual([original])
    expect(eventCalls('PATCH')).toHaveLength(1)
    const nextSlot=await slot(120)
    expect((await learner.agent.post('/api/bookings').send({slotId:nextSlot})).status).toBe(201)
    expect([...events.keys()].some(key=>key.startsWith('secondary@example.test/'))).toBe(true)
  })

  it('persists deletion work when student cancellation removes the booking and retries after failure', async () => {
    const { owner, learner, bookingId, slotId }=await setupBooking();failure='delete'
    expect((await learner.agent.delete(`/api/bookings/${bookingId}`)).status).toBe(204)
    expect((await pool.query('SELECT * FROM lesson_bookings WHERE id=$1',[bookingId])).rowCount).toBe(0)
    expect((await pool.query('SELECT status FROM lesson_slots WHERE id=$1',[slotId])).rows[0].status).toBe('AVAILABLE')
    expect((await owner.agent.get(`${base}/status`)).body).toMatchObject({status:'ERROR',pending:1})
    failure='';await owner.agent.post(`${base}/sync`)
    expect(events.size).toBe(0)
    expect((await owner.agent.get(`${base}/status`)).body.pending).toBe(0)
  })

  it('cancels administratively, keeps the slot blocked and forbids reopening it despite Google failure', async () => {
    const { owner, bookingId, slotId }=await setupBooking();failure='delete'
    expect((await owner.agent.post(`/api/admin/bookings/${bookingId}/cancel`).send({reason:'Professor indisponível'})).status).toBe(200)
    expect((await pool.query('SELECT status FROM lesson_slots WHERE id=$1',[slotId])).rows[0].status).toBe('BLOCKED')
    expect((await owner.agent.patch(`/api/admin/schedule/${slotId}`).send({status:'AVAILABLE'})).status).toBe(409)
    failure='';await owner.agent.post(`${base}/sync`);expect(events.size).toBe(0)
  })

  it('keeps confirmed bookings and reschedules when every event API request fails', async () => {
    const owner=await admin(),learner=await student();await connect(owner.agent);failure='all'
    const first=await slot(),second=await slot(96)
    const booked=await learner.agent.post('/api/bookings').send({slotId:first});expect(booked.status).toBe(201)
    expect((await learner.agent.patch(`/api/bookings/${booked.body.booking.bookingId}/reschedule`).send({newSlotId:second})).status).toBe(200)
    expect((await pool.query('SELECT status FROM lesson_slots WHERE id=$1',[first])).rows[0].status).toBe('AVAILABLE')
    expect((await pool.query('SELECT status FROM lesson_slots WHERE id=$1',[second])).rows[0].status).toBe('BOOKED')
    expect((await owner.agent.get(`${base}/status`)).body).toMatchObject({status:'ERROR',pending:1})
    failure='';await owner.agent.post(`${base}/sync`);expect(events.size).toBe(1)
  })

  it('recovers an insert timeout using the same event ID and resolves conflict without a duplicate', async () => {
    const owner=await admin(),learner=await student();await connect(owner.agent);failure='insert-timeout'
    const booked=await learner.agent.post('/api/bookings').send({slotId:await slot()});expect(booked.status).toBe(201)
    expect(events.size).toBe(1)
    const initial=[...events.keys()]
    failure='';await owner.agent.post(`${base}/sync`)
    expect([...events.keys()]).toEqual(initial)
    expect(eventCalls('POST')).toHaveLength(2)
    expect(eventCalls('PATCH')).toHaveLength(1)
    expect((await owner.agent.get(`${base}/status`)).body.pending).toBe(0)
  })

  it('treats remote absence as successful cancellation', async () => {
    const {learner,bookingId,owner}=await setupBooking();events.clear()
    expect((await learner.agent.delete(`/api/bookings/${bookingId}`)).status).toBe(204)
    expect((await owner.agent.get(`${base}/status`)).body.pending).toBe(0)
  })

  it('refreshes expired credentials on the server and stores the replacement encrypted', async () => {
    const owner=await admin(),learner=await student();await connect(owner.agent)
    await pool.query('UPDATE google_calendar_connection SET encrypted_tokens=$1',[encryptSecret({accessToken:'expired',refreshToken:'old-refresh',expiresAt:0})])
    expect((await learner.agent.post('/api/bookings').send({slotId:await slot()})).status).toBe(201)
    expect(calls.some(call=>call.url.endsWith('/token')&&new URLSearchParams(call.body).get('grant_type')==='refresh_token')).toBe(true)
    expect(decryptSecret((await pool.query('SELECT encrypted_tokens FROM google_calendar_connection')).rows[0].encrypted_tokens)).toMatchObject({refreshToken:'private-refresh-token'})
    expect(events.size).toBe(1)
  })

  it('does not roll back a booking when refresh access is revoked', async () => {
    const owner=await admin(),learner=await student();await connect(owner.agent)
    await pool.query('UPDATE google_calendar_connection SET encrypted_tokens=$1',[encryptSecret({accessToken:'expired',refreshToken:'old-refresh',expiresAt:0})]);failure='refresh'
    expect((await learner.agent.post('/api/bookings').send({slotId:await slot()})).status).toBe(201)
    expect((await owner.agent.get(`${base}/status`)).body).toMatchObject({status:'ERROR',pending:1})
  })

  it('includes existing upcoming confirmed lessons on connection without duplicating them on reconnect', async () => {
    const owner=await admin(),learner=await student()
    await learner.agent.post('/api/bookings').send({slotId:await slot()})
    await connect(owner.agent);expect(events.size).toBe(1)
    await connect(owner.agent);expect(events.size).toBe(1);expect(eventCalls('POST')).toHaveLength(1)
  })

  it('syncs regular lessons created directly by ADMIN without changing conversion rules', async () => {
    const owner=await admin(),learner=await student();await connect(owner.agent)
    const startsAt=new Date(Date.now()+96*3_600_000).toISOString()
    expect((await owner.agent.post('/api/admin/lessons').send({studentId:learner.id,startsAt,type:'REGULAR'})).status).toBe(409)
    await pool.query("UPDATE leads SET status='CONVERTED' WHERE converted_user_id=$1",[learner.id])
    expect((await owner.agent.post('/api/admin/lessons').send({studentId:learner.id,startsAt,type:'REGULAR'})).status).toBe(201)
    await vi.waitFor(()=>expect(events.size).toBe(1))
    expect([...events.values()][0]!.summary).toContain('regular')
  })

  it('revokes and removes local credentials, invalidates pending OAuth, and blocks new synchronization', async () => {
    const {owner,learner}=await setupBooking()
    const start=await owner.agent.post(`${base}/connect`),state=new URL(start.body.authorizationUrl).searchParams.get('state')
    expect((await owner.agent.post(`${base}/disconnect`)).body.revocationFailed).toBe(false)
    expect((await pool.query('SELECT encrypted_tokens FROM google_calendar_connection')).rows[0].encrypted_tokens).toBeNull()
    expect((await owner.agent.get(`${base}/callback`).query({state,code:'stale-code'})).status).toBe(400)
    const before=eventCalls().length
    expect((await learner.agent.post('/api/bookings').send({slotId:await slot(96)})).status).toBe(201)
    await owner.agent.post(`${base}/sync`)
    expect(eventCalls()).toHaveLength(before)
    expect((await owner.agent.get(`${base}/calendars`)).status).toBe(409)
    expect((await owner.agent.get(`${base}/status`)).body.status).toBe('DISCONNECTED')
  })

  it('disconnects locally even when Google revocation fails and records only safe audit codes', async () => {
    const {owner}=await setupBooking();failure='revoke'
    expect((await owner.agent.post(`${base}/disconnect`)).body.revocationFailed).toBe(true)
    const stored=(await pool.query('SELECT encrypted_tokens,status FROM google_calendar_connection')).rows[0]
    expect(stored).toMatchObject({encrypted_tokens:null,status:'DISCONNECTED'})
    const audit=(await pool.query('SELECT * FROM google_calendar_audit')).rows
    expect(audit.some(row=>row.failure_code==='GOOGLE_REVOCATION_FAILED')).toBe(true)
    expect(JSON.stringify(audit)).not.toMatch(/private-access|private-refresh|test-client-secret|Google secret response/)
  })

  it('waits for in-flight event creation before disconnect completes', async () => {
    const owner=await admin(),learner=await student();await connect(owner.agent)
    let release!:()=>void,entered=false
    const gate=new Promise<void>(resolve=>{release=resolve})
    holdInsert=async()=>{entered=true;await gate}
    const booking=learner.agent.post('/api/bookings').send({slotId:await slot()}).then(value=>value)
    await vi.waitFor(()=>expect(entered).toBe(true))
    let disconnected=false
    const disconnect=owner.agent.post(`${base}/disconnect`).then(value=>{disconnected=true;return value})
    await new Promise(resolve=>setTimeout(resolve,30));expect(disconnected).toBe(false)
    release();expect((await booking).status).toBe(201);expect((await disconnect).status).toBe(200)
    const before=eventCalls().length;await syncCalendar();expect(eventCalls()).toHaveLength(before)
  })

  it('reconnects with cancellations made offline and backfills only current confirmed lessons', async () => {
    const {owner,learner,bookingId}=await setupBooking()
    const original=[...events.keys()][0]
    await owner.agent.post(`${base}/disconnect`)
    expect((await learner.agent.patch(`/api/bookings/${bookingId}/reschedule`).send({newSlotId:await slot(96)})).status).toBe(200)
    expect((await learner.agent.delete(`/api/bookings/${bookingId}`)).status).toBe(204)
    expect((await learner.agent.post('/api/bookings').send({slotId:await slot(120)})).status).toBe(201)
    await connect(owner.agent)
    expect(events.size).toBe(1)
    expect(events.has(original!)).toBe(false)
    expect((await owner.agent.get(`${base}/status`)).body.pending).toBe(0)
  })

  it('does not resurrect an event when reconnect backfill races with a cancellation commit', async () => {
    const {owner,bookingId,slotId}=await setupBooking()
    const start=await owner.agent.post(`${base}/connect`),state=new URL(start.body.authorizationUrl).searchParams.get('state')
    const client=await pool.connect()
    try {
      await client.query('BEGIN')
      await client.query('SELECT id FROM lesson_bookings WHERE id=$1 FOR UPDATE',[bookingId])
      await queueCalendarBooking(client,bookingId,true)
      await client.query('DELETE FROM lesson_bookings WHERE id=$1',[bookingId])
      await client.query("UPDATE lesson_slots SET status='AVAILABLE' WHERE id=$1",[slotId])
      const before=calls.filter(call=>call.url.includes('/calendarList')).length
      const callback=owner.agent.get(`${base}/callback`).query({state,code:'new-code'}).then(value=>value)
      await vi.waitFor(()=>expect(calls.filter(call=>call.url.includes('/calendarList')).length).toBeGreaterThan(before))
      await client.query('COMMIT')
      expect((await callback).headers.location).toContain('calendar=connected')
      expect(events.size).toBe(0)
      expect((await pool.query('SELECT desired_status FROM google_calendar_events WHERE booking_id=$1',[bookingId])).rows[0].desired_status).toBe('CANCELLED')
    } finally {await client.query('ROLLBACK');client.release()}
  })
})
