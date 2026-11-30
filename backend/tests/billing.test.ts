import bcrypt from 'bcryptjs'
import request from 'supertest'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app.js'
import { config } from '../src/config.js'
import { pool } from '../src/db/client.js'
import { processBilling } from '../src/billing/service.js'
import { recordMessageConsent } from '../src/leads/automations.js'
import { resetRateLimitsForTests } from '../src/security/rateLimit.js'

const app=createApp(),base='/api/admin/billing',at=(date:string)=>new Date(`${date}T15:00:00Z`)
let admin:request.SuperAgentTest,student:request.SuperAgentTest,userId:number,leadId:number,adminId:number
let emails:{key:string;body:Record<string,unknown>}[],fail:boolean
const billingEmails=()=>emails.filter(item=>item.key.startsWith('billing/'))
async function enable(){expect((await admin.patch(`${base}/settings`).send({enabled:true,pixKey:'pix-tests@example.test',followupIntervalDays:2})).status).toBe(200)}
async function invoice(dueDate='2027-01-10'){
  const response=await admin.post(`${base}/invoices`).send({userId,dueDate,amountCents:35099})
  expect(response.status).toBe(201);return response.body.invoiceId as number
}
async function events(id:number){return (await pool.query('SELECT *,event_date::text AS day FROM billing_events WHERE invoice_id=$1 ORDER BY id',[id])).rows}
async function stage(){return (await pool.query('SELECT status FROM leads WHERE id=$1',[leadId])).rows[0].status}
async function overdue(){for(const date of ['2027-01-12','2027-01-14','2027-01-16']) await processBilling(at(date))}
async function slot(hours=72){return (await pool.query("INSERT INTO lesson_slots(starts_at,status,duration_minutes) VALUES($1,'AVAILABLE',60) RETURNING id",[new Date(Date.now()+hours*3600000)])).rows[0].id as number}
beforeAll(()=>{
  const url=new URL(config.DATABASE_URL)
  if(config.NODE_ENV!=='test'||url.hostname!=='postgres-test'||url.pathname!=='/learn_to_learn_test') throw new Error('Billing tests require only the isolated Docker Compose profile test database.')
})
beforeEach(async()=>{
  resetRateLimitsForTests();emails=[];fail=false
  await pool.query('TRUNCATE users,lesson_slots,plans RESTART IDENTITY CASCADE')
  await pool.query("INSERT INTO plans(name,kind,period_months,price_cents) VALUES('Trimestral','TERM',3,35099)")
  await pool.query('INSERT INTO billing_settings(id) VALUES(1) ON CONFLICT DO NOTHING')
  await pool.query('INSERT INTO lead_stage_automations(stage) SELECT code FROM lead_stages ON CONFLICT DO NOTHING')
  await pool.query("UPDATE lead_stage_automations SET enabled=false,subject='',body=''")
  vi.stubGlobal('fetch',vi.fn(async(resource:string|URL|Request,options?:RequestInit)=>{
    if(String(resource).includes('challenges.cloudflare.com/turnstile')) return Response.json({success:true})
    if(String(resource)==='https://api.resend.com/emails'){
      emails.push({key:(options?.headers as Record<string,string>)['Idempotency-Key']!,body:JSON.parse(String(options?.body))})
      return Response.json({id:'mock-billing-email'},{status:fail?503:200})
    }
    throw new Error('External calls forbidden in isolated billing tests')
  }))
  adminId=(await pool.query("INSERT INTO users(name,email,password_hash,role) VALUES('Admin','billing-admin@example.test',$1,'ADMIN') RETURNING id",[await bcrypt.hash('test-password',4)])).rows[0].id
  admin=request.agent(app);student=request.agent(app)
  expect((await admin.post('/api/auth/login').send({email:'billing-admin@example.test',password:'test-password',turnstileToken:'test'})).status).toBe(200)
  const registered=await student.post('/api/auth/register').send({name:'Aluno financeiro',email:'billing-student@example.test',phone:'11999999999',password:'test-password',turnstileToken:'test'})
  expect(registered.status).toBe(201);userId=registered.body.user.id
  leadId=(await pool.query("UPDATE leads SET status='CONVERTED' WHERE converted_user_id=$1 RETURNING id",[userId])).rows[0].id
  expect((await admin.patch(`/api/admin/leads/${leadId}/plan`).send({planId:1,assignToStudent:true})).status).toBe(200)
  await recordMessageConsent(adminId,leadId,true,'Autorização de mensagens registrada em teste')
})
afterEach(()=>vi.unstubAllGlobals())
afterAll(()=>pool.end())

describe('#032 financial management',()=>{
  it('starts disabled and requires explicit PIX and interval configuration',async()=>{
    expect((await admin.get(`${base}/settings`)).body.settings).toMatchObject({enabled:false,pixKey:null,followupIntervalDays:null})
    const id=await invoice();await processBilling(at('2027-02-01'))
    expect(await events(id)).toHaveLength(0);expect(await stage()).toBe('CONVERTED')
    for(const input of [{enabled:true,pixKey:null,followupIntervalDays:2},{enabled:true,pixKey:'pix',followupIntervalDays:null},{enabled:true,pixKey:'pix',followupIntervalDays:0}]) expect((await admin.patch(`${base}/settings`).send(input)).status).toBe(422)
    await enable();expect((await pool.query("SELECT count(*)::int AS n FROM billing_audit WHERE action='SETTINGS'")).rows[0].n).toBe(1)
  })
  it('enforces ADMIN authorization on all configuration, invoice, payment and process endpoints',async()=>{
    const id=await invoice()
    for(const agent of [request(app),student]){
      const expected=agent===student?403:401
      for(const path of ['/settings','/students','/invoices'])expect((await agent.get(base+path)).status).toBe(expected)
      expect((await agent.patch(`${base}/settings`).send({enabled:false,pixKey:null,followupIntervalDays:null})).status).toBe(expected)
      expect((await agent.post(`${base}/invoices`).send({userId,dueDate:'2027-01-12',amountCents:100})).status).toBe(expected)
      expect((await agent.post(`${base}/invoices/${id}/pay`).send({note:'Pagamento conferido'})).status).toBe(expected)
      expect((await agent.post(`${base}/process`)).status).toBe(expected)
    }
  })
  it('records exact cents and due dates, prevents duplicates and validates input',async()=>{
    const id=await invoice()
    const item=(await admin.get(`${base}/invoices`)).body.invoices[0]
    expect(item).toMatchObject({id,userId,planName:'Trimestral',dueDate:'2027-01-10',amountCents:35099,studentName:'Aluno financeiro'})
    expect((await admin.post(`${base}/invoices`).send({userId,dueDate:'2027-01-10',amountCents:35099})).status).toBe(409)
    for(const input of [{userId,dueDate:'2027-02-30',amountCents:100},{userId,dueDate:'2027-02-10',amountCents:0},{userId,dueDate:'2027-02-10',amountCents:1.1}]) expect((await admin.post(`${base}/invoices`).send(input)).status).toBe(422)
    expect((await admin.post(`${base}/invoices/999999/pay`).send({note:'Conferido'})).status).toBe(404)
    expect((await admin.post(`${base}/invoices/${id}/pay`).send({note:'ok'})).status).toBe(422)
  })
  it('requires a linked monthly plan and preserves the invoice conditions after catalog edits',async()=>{
    const id=await invoice()
    await pool.query("UPDATE plans SET name='Novo catálogo',price_cents=99999,active=false")
    expect((await admin.get(`${base}/invoices`)).body.invoices[0]).toMatchObject({id,planName:'Trimestral',amountCents:35099})
    await pool.query("UPDATE leads SET status='INTERESTED' WHERE id=$1",[leadId])
    expect((await admin.post(`${base}/invoices`).send({userId,dueDate:'2027-02-10',amountCents:35099})).status).toBe(409)
  })
  it('sends a single reminder exactly seven days before the due date, including concurrent ticks',async()=>{
    await enable();const id=await invoice()
    await processBilling(at('2027-01-02'));expect(await events(id)).toHaveLength(0)
    await Promise.all([processBilling(at('2027-01-03')),processBilling(at('2027-01-03'))])
    expect(await events(id)).toHaveLength(1);expect((await events(id))[0]).toMatchObject({kind:'REMINDER',attempt:0,day:'2027-01-03',status:'SENT',channel:'EMAIL'})
    expect(billingEmails()).toHaveLength(1);expect(billingEmails()[0].key).toMatch(/^billing\/\d+$/)
  })
  it('includes the PIX key, plan, exact amount and due date in the due-day message',async()=>{
    await enable();const id=await invoice()
    await processBilling(at('2027-01-09'));expect(await events(id)).toHaveLength(0)
    await processBilling(at('2027-01-10'));await processBilling(at('2027-01-10'))
    expect((await events(id))[0]).toMatchObject({kind:'DUE',status:'SENT'})
    const text=String(billingEmails()[0].body.text)
    for(const value of ['pix-tests@example.test','Trimestral','350,99','10/01/2027','Descadastro'])expect(text).toContain(value)
  })
  it('records at most three spaced attempts, then blocks new reservations on the server',async()=>{
    await enable();const id=await invoice();await overdue()
    await Promise.all([processBilling(at('2027-02-01')),processBilling(at('2027-02-01'))])
    const rows=await events(id)
    expect(rows.map(row=>row.attempt)).toEqual([1,2,3]);expect(rows.map(row=>row.day)).toEqual(['2027-01-12','2027-01-14','2027-01-16'])
    expect(await stage()).toBe('DELINQUENT')
    const slotId=await slot(),response=await student.post('/api/bookings').send({slotId})
    expect(response.status).toBe(409);expect(response.body.error.code).toBe('PAYMENT_REQUIRED')
    expect((await pool.query('SELECT status FROM lesson_slots WHERE id=$1',[slotId])).rows[0].status).toBe('AVAILABLE')
    expect((await student.get('/api/bookings/eligibility')).body).toMatchObject({canBook:false,nextLessonType:null})
    expect((await admin.post('/api/admin/lessons').send({studentId:userId,startsAt:new Date(Date.now()+150*3600000).toISOString(),type:'REGULAR'})).status).toBe(409)
  })
  it('preserves confirmed lessons, cancellation and rescheduling while new bookings are blocked',async()=>{
    const first=await slot(),second=await slot(96),booked=await student.post('/api/bookings').send({slotId:first})
    expect(booked.status).toBe(201)
    await enable();await invoice();await overdue()
    expect((await student.get('/api/bookings/me')).body.lessons[0].status).toBe('BOOKED')
    expect((await student.patch(`/api/bookings/${booked.body.booking.bookingId}/reschedule`).send({newSlotId:second})).status).toBe(200)
    expect((await student.delete(`/api/bookings/${booked.body.booking.bookingId}`)).status).toBe(204)
  })
  it('keeps invoices and bookings when every message fails and audits each failure',async()=>{
    const booked=await student.post('/api/bookings').send({slotId:await slot()});expect(booked.status).toBe(201)
    await enable();const id=await invoice();fail=true;await overdue()
    expect((await events(id)).every(row=>row.status==='FAILED'&&row.failure_code==='HTTP_503'&&row.processed_at)).toBe(true)
    expect((await student.get('/api/bookings/me')).body.lessons[0].status).toBe('BOOKED')
    expect((await pool.query('SELECT paid_at FROM billing_invoices WHERE id=$1',[id])).rows[0].paid_at).toBeNull()
    expect(await stage()).toBe('DELINQUENT')
  })
  it('registers payment idempotently, restores the stage and allows new reservations',async()=>{
    await enable();const id=await invoice();await overdue()
    for(let i=0;i<2;i++)expect((await admin.post(`${base}/invoices/${id}/pay`).send({note:'PIX recebido e conferido'})).status).toBe(200)
    expect(await stage()).toBe('CONVERTED')
    expect((await pool.query("SELECT count(*)::int AS n FROM billing_audit WHERE invoice_id=$1 AND action='PAY'",[id])).rows[0].n).toBe(1)
    expect((await pool.query("SELECT origin,changed_by FROM lead_stage_history WHERE lead_id=$1 ORDER BY id DESC LIMIT 1",[leadId])).rows[0]).toMatchObject({origin:'FINANCIAL',changed_by:adminId})
    expect((await student.get('/api/bookings/eligibility')).body.canBook).toBe(true)
    expect((await student.post('/api/bookings').send({slotId:await slot()})).status).toBe(201)
  })
  it('keeps the block until all delinquent invoices are paid',async()=>{
    await enable();const first=await invoice(),second=await invoice('2027-01-11')
    await overdue();await processBilling(at('2027-01-18'))
    expect(await stage()).toBe('DELINQUENT')
    await admin.post(`${base}/invoices/${first}/pay`).send({note:'Primeiro PIX conferido'})
    expect((await student.get('/api/bookings/eligibility')).body.canBook).toBe(false)
    await admin.post(`${base}/invoices/${second}/pay`).send({note:'Segundo PIX conferido'})
    expect((await student.get('/api/bookings/eligibility')).body.canBook).toBe(true)
  })
  it('prevents bypass through manual funnel movements or inconsistent stage data',async()=>{
    await enable();await invoice();await overdue()
    expect((await admin.patch(`/api/admin/leads/${leadId}/status`).send({status:'CONVERTED'})).status).toBe(409)
    await pool.query("UPDATE leads SET status='CONVERTED' WHERE id=$1",[leadId])
    await pool.query('UPDATE billing_invoices SET delinquent_at=NULL WHERE user_id=$1',[userId])
    expect((await student.post('/api/bookings').send({slotId:await slot()})).body.error.code).toBe('PAYMENT_REQUIRED')
  })
  it('shows only the authenticated student’s financial data and payment key',async()=>{
    await enable();const id=await invoice()
    const own=await student.get('/api/billing/me?userId=99999')
    expect(own.body.invoices[0]).toMatchObject({id,amountCents:35099});expect(own.body.pixKey).toBe('pix-tests@example.test')
    expect(JSON.stringify(own.body)).not.toContain('billing-student@example.test');expect(own.headers['cache-control']).toBe('no-store')
    const other=request.agent(app)
    await other.post('/api/auth/register').send({name:'Outro aluno',email:'billing-other@example.test',phone:'11999999999',password:'test-password',turnstileToken:'test'})
    expect((await other.get(`/api/billing/me?userId=${userId}`)).body).toMatchObject({invoices:[],pixKey:null,blocked:false})
    expect((await request(app).get('/api/billing/me')).status).toBe(401)
  })
  it('does not send without consent or a configured provider, and records skipped attempts',async()=>{
    await enable();const id=await invoice();await recordMessageConsent(adminId,leadId,false,'Contato retirou a autorização')
    await processBilling(at('2027-01-12'));expect((await events(id))[0].failure_code).toBe('CONSENT_REQUIRED')
    await recordMessageConsent(adminId,leadId,true,'Contato autorizou novamente')
    const original=config.RESEND_API_KEY
    try{config.RESEND_API_KEY=undefined;await processBilling(at('2027-01-14'));expect((await events(id))[1].failure_code).toBe('PROVIDER_DISABLED')}
    finally{config.RESEND_API_KEY=original}
    expect(billingEmails()).toHaveLength(0);expect(await stage()).toBe('CONVERTED')
  })
  it('suppresses queued and future collections after payment',async()=>{
    await enable();const id=await invoice()
    await pool.query("INSERT INTO billing_events(invoice_id,kind,attempt,event_date) VALUES($1,'FOLLOWUP',1,'2027-01-12')",[id])
    await admin.post(`${base}/invoices/${id}/pay`).send({note:'PIX recebido antes do disparo'})
    await processBilling(at('2027-01-20'))
    expect(billingEmails()).toHaveLength(0);expect((await events(id))[0]).toMatchObject({status:'SKIPPED',failure_code:'INVOICE_PAID'})
  })
  it('does not accumulate missed followups on one day and observes intervals from actual attempts',async()=>{
    await enable();const id=await invoice()
    for(const date of ['2027-01-30','2027-01-30','2027-01-31'])await processBilling(at(date))
    expect(await events(id)).toHaveLength(1)
    await processBilling(at('2027-02-01'));expect(await events(id)).toHaveLength(2)
    await processBilling(at('2027-02-03'));expect(await stage()).toBe('DELINQUENT')
  })
  it('uses São Paulo midnight for scheduled dates',async()=>{
    await enable();const id=await invoice()
    await processBilling(new Date('2027-01-03T02:59:59Z'));expect(await events(id)).toHaveLength(0)
    await processBilling(new Date('2027-01-03T03:00:00Z'));expect((await events(id))[0].kind).toBe('REMINDER')
  })
  it('serializes payment with the final collection without reblocking a paid invoice',async()=>{
    await enable();const id=await invoice()
    await processBilling(at('2027-01-12'));await processBilling(at('2027-01-14'))
    await Promise.all([processBilling(at('2027-01-16')),admin.post(`${base}/invoices/${id}/pay`).send({note:'PIX recebido e confirmado'})])
    expect((await student.get('/api/bookings/eligibility')).body.canBook).toBe(true)
    expect(await stage()).toBe('CONVERTED')
    expect((await events(id)).length).toBeLessThanOrEqual(3)
  })
})
