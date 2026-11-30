import bcrypt from 'bcryptjs'
import request from 'supertest'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app.js'
import { config } from '../src/config.js'
import { pool } from '../src/db/client.js'
import { dispatchLeadStageMessages, recordMessageConsent, unsubscribeUrl } from '../src/leads/automations.js'
import { resetRateLimitsForTests } from '../src/security/rateLimit.js'

const app=createApp(), base='/api/admin/leads'
let owner: request.SuperAgentTest, adminId: number, leadId: number
let emails: {body: Record<string,unknown>; key: string}[]
let fail=false
const template={enabled:true,channel:'EMAIL',subject:'Olá {{nome}}',body:'Você está em {{etapa}}.'}
async function configure(stage='INTERESTED') {
  expect((await owner.patch(`${base}/automations/${stage}`).send(template)).status).toBe(200)
}
async function change(status='INTERESTED') {
  const response=await owner.patch(`${base}/${leadId}/status`).send({status})
  expect(response.status).toBe(200)
  await dispatchLeadStageMessages(leadId)
  await expect.poll(async()=> (await deliveries()).every(row=>row.status!=='PENDING')).toBe(true)
}
async function deliveries() { return (await pool.query('SELECT * FROM lead_stage_deliveries WHERE lead_id=$1 ORDER BY id',[leadId])).rows }
beforeAll(()=>{
  const url=new URL(config.DATABASE_URL)
  if(config.NODE_ENV!=='test'||url.hostname!=='postgres-test'||url.pathname!=='/learn_to_learn_test') throw new Error('Only isolated Docker Compose profile test database is allowed.')
})
beforeEach(async()=>{
  resetRateLimitsForTests();emails=[];fail=false
  await pool.query('TRUNCATE users,lesson_slots RESTART IDENTITY CASCADE')
  // TRUNCATE CASCADE also resets configuration tables referencing administrators.
  await pool.query('INSERT INTO lead_stage_automations(stage) SELECT code FROM lead_stages ON CONFLICT DO NOTHING')
  await pool.query("UPDATE lead_stage_automations SET enabled=false,subject='',body='',updated_by=NULL")
  vi.stubGlobal('fetch',vi.fn(async(resource:string|URL|Request,options?:RequestInit)=>{
    if(String(resource).includes('challenges.cloudflare.com/turnstile')) return Response.json({success:true})
    if(String(resource)==='https://api.resend.com/emails') {
      emails.push({body:JSON.parse(String(options?.body)),key:(options?.headers as Record<string,string>)['Idempotency-Key']!})
      return Response.json({id:'mock-email'},{status:fail?503:200})
    }
    throw new Error('External network prohibited in tests')
  }))
  adminId=(await pool.query("INSERT INTO users(name,email,password_hash,role) VALUES('Admin','kanban-admin@example.test',$1,'ADMIN') RETURNING id",[await bcrypt.hash('test-password',4)])).rows[0].id
  owner=request.agent(app)
  expect((await owner.post('/api/auth/login').send({email:'kanban-admin@example.test',password:'test-password',turnstileToken:'test'})).status).toBe(200)
  leadId=(await pool.query("INSERT INTO leads(name,email,phone,source) VALUES('Contato teste','kanban@example.test','11999999999','FORM') RETURNING id")).rows[0].id
})
afterEach(async()=>{ await dispatchLeadStageMessages();vi.unstubAllGlobals() })
afterAll(()=>pool.end())

describe('#029 Kanban and stage messaging',()=>{
  it('starts with eight disabled automations and reports the configured channel',async()=>{
    const response=await owner.get(`${base}/automations`)
    expect(response.body.providerConfigured).toBe(true)
    expect(response.body.automations).toHaveLength(8)
    expect(response.body.automations.every((row:{enabled:boolean})=>!row.enabled)).toBe(true)
    await change();expect(await deliveries()).toHaveLength(0);expect(emails).toHaveLength(0)
  })
  it('protects configuration, consent and contact information with existing ADMIN authorization',async()=>{
    const student=request.agent(app)
    await student.post('/api/auth/register').send({name:'Aluno',email:'student-kanban@example.test',phone:'11999999999',password:'test-password',turnstileToken:'test'})
    for(const agent of [request(app),student]) {
      const status=agent===student?403:401
      expect((await agent.get(`${base}/automations`)).status).toBe(status)
      expect((await agent.patch(`${base}/automations/NEW`).send(template)).status).toBe(status)
      expect((await agent.patch(`${base}/${leadId}/consent`).send({consent:true,reason:'Contato autorizou'})).status).toBe(status)
    }
    expect((await request(app).get('/api/leads')).status).toBe(404)
  })
  it('rejects empty templates, unsupported channels, unknown placeholders and invalid consent evidence',async()=>{
    for(const input of [{...template,body:''},{...template,channel:'WHATSAPP'},{...template,body:'{{senha}}'},{...template,subject:'a\nb'}]) expect((await owner.patch(`${base}/automations/INTERESTED`).send(input)).status).toBe(422)
    expect((await owner.patch(`${base}/${leadId}/consent`).send({consent:true,reason:'sim'})).status).toBe(422)
    expect((await owner.patch(`${base}/automations/INVALID`).send(template)).status).toBe(422)
  })
  it('records configuration changes once and never sends retroactively on activation',async()=>{
    await change();await configure();await configure();await dispatchLeadStageMessages()
    expect(emails).toHaveLength(0)
    expect((await pool.query('SELECT count(*)::int AS n FROM lead_automation_audit')).rows[0].n).toBe(1)
  })
  it('requires explicit consent and audits the skipped result alongside the transition',async()=>{
    await configure();await change()
    expect((await deliveries())[0]).toMatchObject({status:'SKIPPED',failure_code:'CONSENT_REQUIRED'})
    expect(emails).toHaveLength(0)
    const history=(await owner.get(`${base}/${leadId}/history`)).body.history
    expect(history[0].delivery).toMatchObject({status:'SKIPPED',channel:'EMAIL',failureCode:'CONSENT_REQUIRED'})
    expect(JSON.stringify(history)).not.toContain('kanban@example.test')
  })
  it('sends the configured template once with unsubscribe and provider idempotency',async()=>{
    await configure();await recordMessageConsent(adminId,leadId,true,'Autorizou por escrito no formulário')
    await change();await Promise.all([dispatchLeadStageMessages(),dispatchLeadStageMessages()])
    expect(emails).toHaveLength(1)
    expect(emails[0]!.body).toMatchObject({to:['kanban@example.test'],subject:'Olá Contato teste'})
    expect(String(emails[0]!.body.text)).toContain('Contato realizado')
    expect(String(emails[0]!.body.text)).toContain(unsubscribeUrl(leadId))
    expect(emails[0]!.key).toMatch(/^lead-stage\/\d+$/)
    expect((await deliveries())[0].status).toBe('SENT')
    expect((await owner.patch(`${base}/${leadId}/status`).send({status:'INTERESTED'})).status).toBe(409)
    expect(await deliveries()).toHaveLength(1)
  })
  it('preserves the saved stage and complete history when the provider fails',async()=>{
    await configure();await recordMessageConsent(adminId,leadId,true,'Autorizou por escrito');fail=true
    await change();await dispatchLeadStageMessages()
    expect((await pool.query('SELECT status FROM leads WHERE id=$1',[leadId])).rows[0].status).toBe('INTERESTED')
    expect((await deliveries())[0]).toMatchObject({status:'FAILED',failure_code:'HTTP_503'})
    expect(emails).toHaveLength(1)
    expect((await owner.get(`${base}/${leadId}/history`)).body.history).toHaveLength(2)
  })
  it('supports authenticated consent updates and safe idempotent public unsubscribe',async()=>{
    expect((await owner.patch(`${base}/${leadId}/consent`).send({consent:true,reason:'Autorização por escrito'})).status).toBe(200)
    const url=new URL(unsubscribeUrl(leadId)),params=new URLSearchParams(url.hash.slice(1))
    expect(url.search).toBe('')
    expect((await request(app).get('/api/lead-messages/unsubscribe')).status).toBe(404)
    expect((await request(app).post('/api/lead-messages/unsubscribe').send({leadId,token:'x'.repeat(43)})).status).toBe(404)
    for(let n=0;n<2;n++) expect((await request(app).post('/api/lead-messages/unsubscribe').send({leadId,token:params.get('token')})).status).toBe(200)
    await configure();await change()
    expect((await deliveries())[0]).toMatchObject({status:'SKIPPED',failure_code:'UNSUBSCRIBED'})
    expect(emails).toHaveLength(0)
    expect((await pool.query("SELECT count(*)::int AS n FROM lead_message_consent_audit WHERE source='CONTACT'")).rows[0].n).toBe(1)
  })
  it('does not transfer consent to a changed email address',async()=>{
    await configure();await recordMessageConsent(adminId,leadId,true,'Autorização por escrito')
    await pool.query("UPDATE leads SET email='changed@example.test' WHERE id=$1",[leadId])
    expect((await owner.get(`${base}?days=all`)).body.leads[0].messageConsent).toBe(false)
    await change();expect(emails).toHaveLength(0)
  })
  it('queues automatic stage changes durably and rolls back their outbox together',async()=>{
    await configure();await recordMessageConsent(adminId,leadId,true,'Autorização por escrito')
    const client=await pool.connect()
    try {
      await client.query('BEGIN');await client.query("UPDATE leads SET status='INTERESTED' WHERE id=$1",[leadId]);await client.query('ROLLBACK')
      expect(await deliveries()).toHaveLength(0)
      await client.query("UPDATE leads SET status='INTERESTED' WHERE id=$1",[leadId])
    }finally{client.release()}
    await dispatchLeadStageMessages();expect(emails).toHaveLength(1)
  })
  it('honors configuration disabled before a queued message is dispatched',async()=>{
    await configure();await recordMessageConsent(adminId,leadId,true,'Autorização por escrito')
    await pool.query("UPDATE leads SET status='INTERESTED' WHERE id=$1",[leadId])
    await owner.patch(`${base}/automations/INTERESTED`).send({...template,enabled:false})
    await dispatchLeadStageMessages()
    expect((await deliveries())[0]).toMatchObject({status:'SKIPPED',failure_code:'AUTOMATION_DISABLED'})
    expect(emails).toHaveLength(0)
  })
  it('reports an unconfigured channel and skips dispatch without exposing credentials',async()=>{
    const original=config.RESEND_API_KEY
    try {
      config.RESEND_API_KEY='';await configure();await recordMessageConsent(adminId,leadId,true,'Autorização por escrito');await change()
      const response=await owner.get(`${base}/automations`)
      expect(response.body.providerConfigured).toBe(false)
      expect(JSON.stringify(response.body)).not.toContain('test-resend-key')
      expect((await deliveries())[0].failure_code).toBe('PROVIDER_DISABLED')
    }finally{config.RESEND_API_KEY=original}
  })
  it('paginates all contacts across older periods and combines stage and source filters',async()=>{
    await pool.query("UPDATE leads SET created_at=now()-interval '90 days' WHERE id=$1",[leadId])
    await pool.query("INSERT INTO leads(name,email,phone,source) VALUES('Outro','other@example.test','11999999999','MANUAL')")
    const first=(await owner.get(`${base}?days=all&limit=1`)).body
    const second=(await owner.get(`${base}?days=all&limit=1&beforeId=${first.nextCursor}`)).body
    expect(first.leads).toHaveLength(1);expect(second.leads[0].id).toBe(leadId);expect(second.nextCursor).toBeNull()
    expect((await owner.get(`${base}?days=30&source=FORM`)).body.leads).toHaveLength(0)
    expect((await owner.get(`${base}?days=all&source=FORM&status=NEW`)).body.leads[0].id).toBe(leadId)
    expect((await owner.get(`${base}?limit=0`)).status).toBe(422)
  })
})
