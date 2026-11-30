import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import bcrypt from 'bcryptjs'
import request from 'supertest'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app.js'
import { config } from '../src/config.js'
import { pool } from '../src/db/client.js'
import { setLeadChangeContext } from '../src/leads/service.js'
import { resetRateLimitsForTests } from '../src/security/rateLimit.js'

const app = createApp()
const base = '/api/admin/leads'
const codes = ['NEW','INTERESTED','SCHEDULED','TRIAL_COMPLETED','PROPOSAL_PRESENTED','CONVERTED','DELINQUENT','LOST']
async function admin() {
  const hash = await bcrypt.hash('test-password', 4)
  const row = await pool.query("INSERT INTO users(name,email,password_hash,role) VALUES('Admin','stage-admin@example.test',$1,'ADMIN') RETURNING id", [hash])
  const agent = request.agent(app)
  expect((await agent.post('/api/auth/login').send({email:'stage-admin@example.test',password:'test-password',turnstileToken:'test'})).status).toBe(200)
  return { agent, id: row.rows[0].id as number }
}
async function publicLead() {
  const response = await request(app).post('/api/leads').send({name:'Lead teste',email:'stage-student@example.test',phone:'11999999999'})
  expect([200,201]).toContain(response.status)
  return (await pool.query("SELECT id FROM leads WHERE email='stage-student@example.test'")).rows[0].id as number
}
async function student() {
  const agent = request.agent(app)
  const response = await agent.post('/api/auth/register').send({name:'Aluno teste',email:'stage-student@example.test',phone:'11999999999',password:'test-password',turnstileToken:'test'})
  expect(response.status).toBe(201)
  const lead = await pool.query('SELECT id FROM leads WHERE converted_user_id=$1', [response.body.user.id])
  return { agent, id: response.body.user.id as number, leadId: lead.rows[0].id as number }
}
async function slot(hours = 72) {
  return (await pool.query("INSERT INTO lesson_slots(starts_at,status,duration_minutes) VALUES($1,'AVAILABLE',60) RETURNING id",[new Date(Date.now()+hours*3_600_000)])).rows[0].id as number
}
async function history(leadId: number) {
  return (await pool.query('SELECT * FROM lead_stage_history WHERE lead_id=$1 ORDER BY id',[leadId])).rows
}
async function move(agent: request.SuperAgentTest, leadId: number, status: string) {
  const response = await agent.patch(`${base}/${leadId}/status`).send({status})
  expect(response.status).toBe(200)
  return response
}
beforeAll(() => {
  const url = new URL(config.DATABASE_URL)
  if (config.NODE_ENV !== 'test' || url.hostname !== 'postgres-test' || url.pathname !== '/learn_to_learn_test') throw new Error('Use only the Docker Compose profile test tmpfs database.')
})
beforeEach(async () => {
  resetRateLimitsForTests()
  await pool.query('TRUNCATE users,lesson_slots RESTART IDENTITY CASCADE')
  vi.stubGlobal('fetch', vi.fn(async (resource: string | URL | Request) => {
    const url = String(resource)
    if (url.includes('challenges.cloudflare.com/turnstile')) return new Response(JSON.stringify({success:true}),{status:200})
    if (url.includes('api.resend.com/emails')) return new Response(JSON.stringify({id:'local-test-email'}),{status:200})
    throw new Error('External service forbidden in stage tests')
  }))
})
afterEach(() => vi.unstubAllGlobals())
afterAll(() => pool.end())

describe('#028 stage catalog and complete history', () => {
  it('returns the eight ordered stages with descriptions and the persisted transition matrix', async () => {
    const {agent} = await admin()
    const response = await agent.get(`${base}/stages`)
    expect(response.status).toBe(200)
    expect(response.body.stages.map((stage:{code:string})=>stage.code)).toEqual(codes)
    for (const stage of response.body.stages) {
      expect(stage.name.length).toBeGreaterThan(2)
      expect(stage.description.length).toBeGreaterThan(5)
      expect(stage.position).toBeGreaterThan(0)
    }
    expect(response.body.stages.find((stage:{code:string})=>stage.code==='LOST')).toMatchObject({allowedTransitions:[],allowedCorrections:expect.arrayContaining(['NEW','TRIAL_COMPLETED'])})
    expect(response.body.stages.find((stage:{code:string})=>stage.code==='CONVERTED')).toMatchObject({enrolled:true,allowedTransitions:['DELINQUENT'],allowedCorrections:['TRIAL_COMPLETED']})
    expect(response.body.stages.find((stage:{code:string})=>stage.code==='TRIAL_COMPLETED').allowedTransitions).toEqual(['PROPOSAL_PRESENTED','CONVERTED','LOST'])
  })

  it('reads names from the catalog rather than a duplicated server or frontend constant', async () => {
    const {agent} = await admin()
    const original = (await pool.query("SELECT name FROM lead_stages WHERE code='NEW'")).rows[0].name
    try {
      await pool.query("UPDATE lead_stages SET name='Nome de catálogo para teste' WHERE code='NEW'")
      expect((await agent.get(`${base}/stages`)).body.stages[0].name).toBe('Nome de catálogo para teste')
    } finally { await pool.query("UPDATE lead_stages SET name=$1 WHERE code='NEW'",[original]) }
  })

  it('records a manual change atomically, with its prior stage, administrator and origin', async () => {
    const owner = await admin(), id = await publicLead()
    await move(owner.agent,id,'INTERESTED')
    const entries = await history(id)
    expect(entries).toHaveLength(2)
    expect(entries[0]).toMatchObject({previous_status:null,new_status:'NEW',origin:'PUBLIC_FORM'})
    expect(entries[1]).toMatchObject({previous_status:'NEW',new_status:'INTERESTED',origin:'MANUAL',changed_by:owner.id})
    expect(entries[1].changed_at).toBeInstanceOf(Date)
    expect((await owner.agent.patch(`${base}/${id}/status`).send({status:'INTERESTED'})).status).toBe(409)
    expect(await history(id)).toHaveLength(2)
  })

  it('rejects invalid transitions and preserves correction reasons and the legacy correction audit', async () => {
    const {agent} = await admin(), id = await publicLead()
    expect((await agent.patch(`${base}/${id}/status`).send({status:'CONVERTED'})).status).toBe(409)
    expect(await history(id)).toHaveLength(1)
    await move(agent,id,'LOST')
    expect((await agent.patch(`${base}/${id}/status`).send({status:'SCHEDULED'})).status).toBe(409)
    expect((await agent.patch(`${base}/${id}/reopen`).send({status:'NEW'})).status).toBe(422)
    expect((await agent.patch(`${base}/${id}/reopen`).send({status:'NEW',reason:'Contato retomado pelo administrador'})).status).toBe(200)
    expect((await history(id)).at(-1)).toMatchObject({previous_status:'LOST',new_status:'NEW',origin:'CORRECTION',reason:'Contato retomado pelo administrador'})
    expect((await pool.query('SELECT count(*)::int AS count FROM lead_status_changes')).rows[0].count).toBe(1)
  })

  it('records registration once and merges repeated forms without leaking internal stage information', async () => {
    const id = await publicLead(), learner = await student()
    expect(learner.leadId).toBe(id)
    expect((await history(id)).map(row=>[row.new_status,row.origin])).toEqual([['NEW','PUBLIC_FORM'],['INTERESTED','REGISTRATION']])
    const response = await request(app).post('/api/leads').send({name:'Outro nome',email:'stage-student@example.test',phone:'11999999999'})
    expect(response.body).toEqual({lead:{created:false}})
    expect(await history(id)).toHaveLength(2)
    expect((await learner.agent.get('/api/auth/me')).body.user).not.toHaveProperty('status')
  })

  it('moves a trial booking automatically and records completion with the ADMIN actor', async () => {
    const owner = await admin(), learner = await student()
    const first = await slot(), second = await slot(96)
    const booking = await learner.agent.post('/api/bookings').send({slotId:first})
    expect(booking.status).toBe(201)
    expect((await history(learner.leadId)).at(-1)).toMatchObject({previous_status:'INTERESTED',new_status:'SCHEDULED',origin:'BOOKING',changed_by:learner.id})
    expect((await learner.agent.post('/api/bookings').send({slotId:second})).status).toBe(201)
    expect(await history(learner.leadId)).toHaveLength(2)
    expect((await learner.agent.delete(`/api/bookings/${booking.body.booking.bookingId}`)).status).toBe(204)
    expect(await history(learner.leadId)).toHaveLength(2)
    expect((await owner.agent.patch(`/api/admin/schedule/${second}`).send({status:'COMPLETED'})).status).toBe(200)
    expect((await history(learner.leadId)).at(-1)).toMatchObject({new_status:'TRIAL_COMPLETED',origin:'LESSON_COMPLETED',changed_by:owner.id})
  })

  it('preserves the stage when rescheduling and when a failed reservation rolls back', async () => {
    const learner = await student(), first = await slot(), second = await slot(96)
    const booking = await learner.agent.post('/api/bookings').send({slotId:first})
    expect((await learner.agent.patch(`/api/bookings/${booking.body.booking.bookingId}/reschedule`).send({newSlotId:second})).status).toBe(200)
    expect((await learner.agent.post('/api/bookings').send({slotId:second})).status).toBe(409)
    expect(await history(learner.leadId)).toHaveLength(2)
  })

  it('supports the funnel and financial booking block without duplicating conversion', async () => {
    const {agent} = await admin(), learner = await student()
    for (const stage of ['SCHEDULED','TRIAL_COMPLETED','PROPOSAL_PRESENTED','CONVERTED']) await move(agent,learner.leadId,stage)
    const convertedAt = (await pool.query('SELECT converted_at FROM leads WHERE id=$1',[learner.leadId])).rows[0].converted_at
    await move(agent,learner.leadId,'DELINQUENT')
    expect((await learner.agent.get('/api/bookings/eligibility')).body).toMatchObject({canBook:false,nextLessonType:null})
    expect((await agent.get('/api/admin/students/converted')).body.students.some((user:{id:number})=>user.id===learner.id)).toBe(true)
    const booked = await learner.agent.post('/api/bookings').send({slotId:await slot()})
    expect(booked.status).toBe(409)
    expect(booked.body.error.code).toBe('PAYMENT_REQUIRED')
    expect((await pool.query('SELECT status FROM leads WHERE id=$1',[learner.leadId])).rows[0].status).toBe('DELINQUENT')
    await move(agent,learner.leadId,'CONVERTED')
    expect((await pool.query('SELECT converted_at FROM leads WHERE id=$1',[learner.leadId])).rows[0].converted_at).toEqual(convertedAt)
    expect((await pool.query("SELECT count(*)::int AS count FROM analytics_events WHERE event_name='lead_converted'")).rows[0].count).toBe(1)
    expect((await agent.get(`${base}/metrics`)).body.funnel.converted).toBe(1)
  })

  it('retains the existing direct conversion path after a completed trial', async () => {
    const {agent} = await admin(), learner = await student()
    for (const stage of ['SCHEDULED','TRIAL_COMPLETED','CONVERTED']) await move(agent,learner.leadId,stage)
    expect((await pool.query('SELECT status FROM leads WHERE id=$1',[learner.leadId])).rows[0].status).toBe('CONVERTED')
  })

  it('restricts catalog, history and changes to ADMIN, including direct requests', async () => {
    const learner = await student(), owner = await admin()
    for (const path of ['/stages',`/${learner.leadId}/history`]) {
      expect((await request(app).get(`${base}${path}`)).status).toBe(401)
      expect((await learner.agent.get(`${base}${path}`)).status).toBe(403)
      expect((await owner.agent.get(`${base}${path}`)).status).toBe(200)
    }
    expect((await learner.agent.patch(`${base}/${learner.leadId}/status`).send({status:'SCHEDULED'})).status).toBe(403)
    expect((await learner.agent.get(`/api/leads/${learner.leadId}/history`)).status).toBe(404)
    expect(await history(learner.leadId)).toHaveLength(1)
  })

  it('paginates history without omissions or duplicates and validates identifiers', async () => {
    const {agent} = await admin(), id = await publicLead()
    await move(agent,id,'INTERESTED');await move(agent,id,'SCHEDULED')
    const first = await agent.get(`${base}/${id}/history?limit=2`)
    expect(first.body.history).toHaveLength(2)
    const second = await agent.get(`${base}/${id}/history`).query({limit:2,beforeId:first.body.nextCursor})
    expect(second.body.history).toHaveLength(1)
    expect(second.body.nextCursor).toBeNull()
    expect(new Set([...first.body.history,...second.body.history].map(row=>row.id)).size).toBe(3)
    expect((await agent.get(`${base}/999999/history`)).status).toBe(404)
    expect((await agent.get(`${base}/${id}/history?limit=0`)).status).toBe(422)
    expect((await agent.get(`${base}/${id}/history?beforeId=abc`)).status).toBe(422)
  })

  it('rolls back history together with the lead change and resets transaction-local attribution', async () => {
    const owner = await admin(), id = await publicLead(), client = await pool.connect()
    try {
      await client.query('BEGIN');await setLeadChangeContext(client,'MANUAL',owner.id,'Tentativa revertida')
      await client.query("UPDATE leads SET status='INTERESTED' WHERE id=$1",[id]);await client.query('ROLLBACK')
      expect(await history(id)).toHaveLength(1)
      await client.query("UPDATE leads SET status='INTERESTED' WHERE id=$1",[id])
      expect((await history(id)).at(-1)).toMatchObject({origin:'SYSTEM',changed_by:null,reason:null})
    } finally {client.release()}
  })

  it('serializes simultaneous changes and records an unbroken stage chain', async () => {
    const {agent} = await admin(), id = await publicLead()
    const responses = await Promise.all(['INTERESTED','LOST'].map(status=>agent.patch(`${base}/${id}/status`).send({status})))
    expect(responses.every(response=>[200,409].includes(response.status))).toBe(true)
    const entries = await history(id)
    for (let index=1;index<entries.length;index++) expect(entries[index].previous_status).toBe(entries[index-1].new_status)
    expect((await pool.query('SELECT status FROM leads WHERE id=$1',[id])).rows[0].status).toBe(entries.at(-1).new_status)
  })

  it('upgrades existing leads and preserves legacy correction evidence without inventing earlier changes', async () => {
    const schema = 'lead_upgrade_test_' + randomBytes(6).toString('hex'), client = await pool.connect()
    try {
      await client.query(`CREATE SCHEMA ${schema}`)
      await client.query(`SET search_path TO ${schema}`)
      for (const file of ['0000_initial.sql','0001_leads_analytics.sql','0006_lead_status_corrections.sql']) await client.query(await readFile(`migrations/${file}`,'utf8'))
      await client.query("INSERT INTO users(name,email,password_hash,role) VALUES('Admin','legacy@example.test','test-hash','ADMIN')")
      await client.query("INSERT INTO leads(name,email,phone,source,status) VALUES('Lead','legacy-lead@example.test','11999999999','FORM','TRIAL_COMPLETED')")
      await client.query("INSERT INTO lead_status_changes(lead_id,previous_status,new_status,changed_by,reason) VALUES(1,'CONVERTED','TRIAL_COMPLETED',1,'Correção já existente')")
      for (const file of ['0008_lead_stage_values.sql','0009_lead_stage_catalog_history.sql']) await client.query(await readFile(`migrations/${file}`,'utf8'))
      await client.query(await readFile('migrations/0010_lead_stage_automations.sql','utf8'))
      expect((await client.query('SELECT count(*)::int AS count FROM lead_stage_automations WHERE NOT enabled')).rows[0].count).toBe(8)
      expect((await client.query('SELECT message_consent FROM leads')).rows[0].message_consent).toBe(false)
      expect((await client.query('SELECT count(*)::int AS count FROM lead_stage_deliveries')).rows[0].count).toBe(0)
      await client.query(await readFile('migrations/0011_plans.sql','utf8'))
      expect((await client.query('SELECT count(*)::int AS count FROM plans WHERE price_cents IS NULL')).rows[0].count).toBe(4)
      await client.query(await readFile('migrations/0012_billing.sql','utf8'))
      expect((await client.query('SELECT enabled FROM billing_settings')).rows[0].enabled).toBe(false)
      expect((await client.query('SELECT count(*)::int AS count FROM lead_status_changes')).rows[0].count).toBe(1)
      const records = (await client.query('SELECT previous_status,new_status,origin,reason FROM lead_stage_history ORDER BY id')).rows
      expect(records).toEqual([
        {previous_status:'CONVERTED',new_status:'TRIAL_COMPLETED',origin:'CORRECTION',reason:'Correção já existente'},
        {previous_status:null,new_status:'TRIAL_COMPLETED',origin:'MIGRATION',reason:'Estado existente na atualização do catálogo.'},
      ])
      await client.query("UPDATE leads SET status='PROPOSAL_PRESENTED'")
      expect((await client.query('SELECT count(*)::int AS count FROM lead_stage_history')).rows[0].count).toBe(3)
    } finally {
      await client.query('SET search_path TO public')
      await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
      client.release()
    }
  })
})
