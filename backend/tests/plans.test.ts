import bcrypt from 'bcryptjs'
import request from 'supertest'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app.js'
import { config } from '../src/config.js'
import { pool } from '../src/db/client.js'
import { dispatchLeadStageMessages, recordMessageConsent } from '../src/leads/automations.js'
import { resetRateLimitsForTests } from '../src/security/rateLimit.js'

const app=createApp(), base='/api/admin/plans'
const input={name:'Plano teste',kind:'TERM',periodMonths:3,lessonsPerWeek:2,hoursPerWeek:2,maxLessonMinutes:60,priceCents:35000,active:true}
let admin:request.SuperAgentTest, student:request.SuperAgentTest, adminId:number, userId:number, leadId:number, planId:number
let emails:Record<string,unknown>[]
beforeAll(()=>{
  const url=new URL(config.DATABASE_URL)
  if(config.NODE_ENV!=='test'||url.hostname!=='postgres-test'||url.pathname!=='/learn_to_learn_test') throw new Error('Use only the isolated Docker Compose profile test database.')
})
beforeEach(async()=>{
  resetRateLimitsForTests();emails=[]
  await pool.query('TRUNCATE users,lesson_slots,plans RESTART IDENTITY CASCADE')
  await pool.query("INSERT INTO plans(name,kind,period_months) VALUES('Aula avulsa','SINGLE',NULL),('Trimestral','TERM',3),('Semestral','TERM',6),('Anual','TERM',12)")
  await pool.query('INSERT INTO lead_stage_automations(stage) SELECT code FROM lead_stages ON CONFLICT DO NOTHING')
  await pool.query("UPDATE lead_stage_automations SET enabled=false,subject='',body=''")
  vi.stubGlobal('fetch',vi.fn(async(resource:string|URL|Request,options?:RequestInit)=>{
    if(String(resource).includes('challenges.cloudflare.com/turnstile')) return Response.json({success:true})
    if(String(resource)==='https://api.resend.com/emails'){emails.push(JSON.parse(String(options?.body)));return Response.json({id:'mock-plan-email'})}
    throw new Error('External calls forbidden in isolated plan tests')
  }))
  adminId=(await pool.query("INSERT INTO users(name,email,password_hash,role) VALUES('Admin','plan-admin@example.test',$1,'ADMIN') RETURNING id",[await bcrypt.hash('test-password',4)])).rows[0].id
  admin=request.agent(app);student=request.agent(app)
  expect((await admin.post('/api/auth/login').send({email:'plan-admin@example.test',password:'test-password',turnstileToken:'test'})).status).toBe(200)
  const registration=await student.post('/api/auth/register').send({name:'Aluno planos',email:'plan-student@example.test',phone:'11999999999',password:'test-password',turnstileToken:'test'})
  expect(registration.status).toBe(201);userId=registration.body.user.id
  leadId=(await pool.query('SELECT id FROM leads WHERE converted_user_id=$1',[userId])).rows[0].id
  planId=(await pool.query("SELECT id FROM plans WHERE name='Trimestral'")).rows[0].id
})
afterEach(async()=>{await dispatchLeadStageMessages();vi.unstubAllGlobals()})
afterAll(()=>pool.end())
async function enroll(){await pool.query("UPDATE leads SET status='CONVERTED' WHERE id=$1",[leadId])}
async function select(assignToStudent=false,id:number|null=planId){return admin.patch(`/api/admin/leads/${leadId}/plan`).send({planId:id,assignToStudent})}

describe('#031 plans, lead context and private enrollment',()=>{
  it('captures anonymous plan interest as a new lead without an account, booking, subscription or consent',async()=>{
    const input={name:'Visitante',email:'visitor-plan@example.test',phone:'11988888888',planId}
    const response=await request(app).post('/api/leads').send(input)
    expect(response.status).toBe(201);expect(response.body).toEqual({lead:{created:true}})
    expect(response.headers['set-cookie']).toBeUndefined()
    const lead=(await pool.query('SELECT * FROM leads WHERE email=$1',[input.email])).rows[0]
    expect(lead).toMatchObject({status:'NEW',source:'FORM',selected_plan_id:planId,converted_user_id:null,message_consent:false})
    expect((await pool.query('SELECT count(*)::int AS n FROM users')).rows[0].n).toBe(2)
    expect((await pool.query('SELECT count(*)::int AS n FROM lesson_bookings')).rows[0].n).toBe(0)
    expect((await pool.query('SELECT count(*)::int AS n FROM student_plans')).rows[0].n).toBe(0)
    const card=(await admin.get('/api/admin/leads?days=all')).body.leads.find((item:{id:number})=>item.id===lead.id)
    expect(card).toMatchObject({planName:'Trimestral',status:'NEW',convertedUserId:null})
    const history=(await admin.get(`/api/admin/leads/${lead.id}/history`)).body
    expect(history.history).toHaveLength(1);expect(history.history[0]).toMatchObject({newStatus:'NEW',origin:'PUBLIC_FORM'})
    expect(history.planHistory[0]).toMatchObject({planName:'Trimestral',assignedToStudent:false,adminId:null})
    expect(emails).toHaveLength(0)
    expect((await request(app).post('/api/bookings').send({slotId:1})).status).toBe(401)
  })
  it('accepts a conversation without a plan and deduplicates repeated or concurrent anonymous submissions',async()=>{
    const input={name:'Contato novo',email:'visitor-repeat@example.test',phone:'11988888888'}
    expect((await request(app).post('/api/leads').send(input)).status).toBe(201)
    const responses=await Promise.all([1,2].map(()=>request(app).post('/api/leads').send({...input,planId})))
    expect(responses.map(row=>row.status)).toEqual([200,200])
    const lead=(await pool.query('SELECT id,status,selected_plan_id FROM leads WHERE email=$1',[input.email])).rows[0]
    expect(lead).toMatchObject({status:'NEW',selected_plan_id:planId})
    expect((await pool.query('SELECT count(*)::int AS n FROM lead_plan_history WHERE lead_id=$1',[lead.id])).rows[0].n).toBe(1)
    expect((await pool.query('SELECT count(*)::int AS n FROM lead_stage_history WHERE lead_id=$1',[lead.id])).rows[0].n).toBe(1)
    expect((await admin.patch(`/api/admin/leads/${lead.id}/plan`).send({planId:null})).status).toBe(200)
    await request(app).post('/api/leads').send({...input,planId})
    await request(app).post('/api/leads').send({...input,planId})
    expect((await pool.query('SELECT count(*)::int AS n FROM lead_plan_history WHERE lead_id=$1',[lead.id])).rows[0].n).toBe(3)
  })
  it('rejects unavailable public plan choices without persisting partial leads',async()=>{
    const input={name:'Visitante',email:'visitor-invalid@example.test',phone:'11988888888'}
    for(const invalid of [0,-1,1.5,'2']) expect((await request(app).post('/api/leads').send({...input,planId:invalid})).status).toBe(422)
    expect((await request(app).post('/api/leads').send({...input,planId:999999})).status).toBe(409)
    await pool.query('UPDATE plans SET active=false WHERE id=$1',[planId])
    expect((await request(app).post('/api/leads').send({...input,planId})).status).toBe(409)
    expect((await pool.query('SELECT 1 FROM leads WHERE email=$1',[input.email])).rowCount).toBe(0)
  })
  it('preserves commercial selections and enrolled plans against anonymous email-based overwrites',async()=>{
    await enroll();await select(true)
    const otherId=(await pool.query("SELECT id FROM plans WHERE name='Anual'")).rows[0].id
    const response=await request(app).post('/api/leads').send({name:'Outro nome',email:'plan-student@example.test',phone:'11988888888',planId:otherId,status:'NEW',assignToStudent:true})
    expect(response.status).toBe(200);expect(response.body).toEqual({lead:{created:false}})
    expect((await pool.query('SELECT status,selected_plan_id FROM leads WHERE id=$1',[leadId])).rows[0]).toMatchObject({status:'CONVERTED',selected_plan_id:planId})
    expect((await student.get('/api/account/plan')).body.assignment.plan.id).toBe(planId)
    const input={name:'Visitante',email:'visitor-protected@example.test',phone:'11988888888',planId}
    await request(app).post('/api/leads').send(input)
    await request(app).post('/api/leads').send({...input,planId:otherId})
    expect((await pool.query('SELECT selected_plan_id FROM leads WHERE email=$1',[input.email])).rows[0].selected_plan_id).toBe(planId)
  })
  it('associates a later registration with the same lead and preserves the initial plan interest',async()=>{
    const input={name:'Visitante',email:'visitor-register@example.test',phone:'11988888888',planId}
    await request(app).post('/api/leads').send(input)
    const initial=(await pool.query('SELECT id FROM leads WHERE email=$1',[input.email])).rows[0].id
    const agent=request.agent(app)
    const response=await agent.post('/api/auth/register').send({name:input.name,email:input.email,phone:input.phone,password:'test-password',turnstileToken:'test'})
    expect(response.status).toBe(201)
    const rows=(await pool.query('SELECT id,selected_plan_id,converted_user_id FROM leads WHERE email=$1',[input.email])).rows
    expect(rows).toHaveLength(1);expect(rows[0]).toMatchObject({id:initial,selected_plan_id:planId,converted_user_id:response.body.user.id})
  })
  it('publishes four configurable modalities without fabricated prices or student information',async()=>{
    const response=await request(app).get('/api/plans')
    expect(response.status).toBe(200)
    expect(response.body.plans.map((p:{name:string})=>p.name)).toEqual(['Aula avulsa','Trimestral','Semestral','Anual'])
    expect(response.body.plans.map((p:{periodMonths:number|null})=>p.periodMonths)).toEqual([null,3,6,12])
    for(const plan of response.body.plans){expect(plan.priceCents).toBeNull();expect(plan.maxLessonMinutes).toBe(60);expect(Object.keys(plan).sort()).toEqual(['id','name','kind','periodMonths','lessonsPerWeek','hoursPerWeek','maxLessonMinutes','priceCents','active'].sort())}
  })
  it('creates and edits plans with exact cent amounts and an administrator audit',async()=>{
    const created=await admin.post(base).send(input)
    expect(created.status).toBe(201);expect(created.body.plan).toMatchObject(input)
    const updated=await admin.patch(`${base}/${created.body.plan.id}`).send({...input,name:'Plano personalizado',priceCents:35199,periodMonths:6})
    expect(updated.status).toBe(200)
    expect((await request(app).get('/api/plans')).body.plans.find((p:{id:number})=>p.id===created.body.plan.id)).toMatchObject({name:'Plano personalizado',priceCents:35199,periodMonths:6})
    const audit=(await pool.query('SELECT * FROM plan_audit ORDER BY id')).rows
    expect(audit).toHaveLength(2);expect(audit[0].admin_id).toBe(adminId);expect(audit[1].previous_data.name).toBe('Plano teste')
  })
  it('restricts writes, private listings and lead selection to the existing ADMIN role',async()=>{
    for(const agent of [request(app),student]) {
      const code=agent===student?403:401
      expect((await agent.get(base)).status).toBe(code)
      expect((await agent.post(base).send(input)).status).toBe(code)
      expect((await agent.patch(`${base}/${planId}`).send(input)).status).toBe(code)
      expect((await agent.patch(`/api/admin/leads/${leadId}/plan`).send({planId})).status).toBe(code)
    }
    expect((await request(app).post('/api/plans').send(input)).status).toBe(404)
    expect((await request(app).get('/api/account/plan')).status).toBe(401)
  })
  it('validates modalities, weekly parameters, amounts, duration and unexpected fields',async()=>{
    for(const invalid of [{...input,periodMonths:null},{...input,periodMonths:1},{...input,kind:'SINGLE'}, {...input,lessonsPerWeek:0},{...input,hoursPerWeek:0.001},{...input,maxLessonMinutes:61},{...input,maxLessonMinutes:29},{...input,priceCents:1.5},{...input,priceCents:-1},{...input,studentId:userId}]) expect((await admin.post(base).send(invalid)).status).toBe(422)
    expect((await admin.patch(`${base}/99999`).send(input)).status).toBe(404)
    expect((await admin.post(base).send({...input,name:' Trimestral '})).status).toBe(409)
  })
  it('keeps single lessons contract-free with no weekly limit',async()=>{
    const response=await admin.post(base).send({...input,name:'Avulsa personalizada',kind:'SINGLE',periodMonths:null,lessonsPerWeek:null,hoursPerWeek:null,priceCents:8000})
    expect(response.status).toBe(201);expect(response.body.plan).toMatchObject({kind:'SINGLE',periodMonths:null,lessonsPerWeek:null,hoursPerWeek:null})
  })
  it('hides inactive plans publicly while retaining their administrative visibility',async()=>{
    expect((await admin.patch(`${base}/${planId}`).send({...input,name:'Trimestral',active:false})).status).toBe(200)
    expect((await request(app).get('/api/plans')).body.plans.some((p:{id:number})=>p.id===planId)).toBe(false)
    expect((await admin.get(base)).body.plans.find((p:{id:number})=>p.id===planId).active).toBe(false)
    expect((await select()).status).toBe(409)
  })
  it('records a commercial interest on the card without enrolling, moving stages or sending a message',async()=>{
    const before=(await admin.get(`/api/admin/leads/${leadId}/history`)).body.history.length
    expect((await select()).status).toBe(200)
    const lead=(await admin.get('/api/admin/leads?days=all')).body.leads.find((l:{id:number})=>l.id===leadId)
    expect(lead).toMatchObject({selectedPlanId:planId,planName:'Trimestral',status:'INTERESTED',assignedPlan:null})
    expect((await student.get('/api/account/plan')).body.assignment).toBeNull()
    const history=(await admin.get(`/api/admin/leads/${leadId}/history`)).body
    expect(history.history).toHaveLength(before);expect(history.planHistory[0]).toMatchObject({planName:'Trimestral',assignedToStudent:false,adminId})
    expect(emails).toHaveLength(0)
  })
  it('requires an enrolled STUDENT account before assigning a plan',async()=>{
    expect((await select(true)).status).toBe(409)
    const id=(await pool.query("INSERT INTO leads(name,email,phone,source,status) VALUES('Sem conta','no-account@example.test','11999999999','FORM','CONVERTED') RETURNING id")).rows[0].id
    expect((await admin.patch(`/api/admin/leads/${id}/plan`).send({planId,assignToStudent:true})).status).toBe(409)
    expect((await admin.patch(`/api/admin/leads/999999/plan`).send({planId})).status).toBe(404)
    expect((await select(true,null)).status).toBe(409)
  })
  it('assigns an enrolled plan idempotently and isolates each student’s private conditions',async()=>{
    await enroll();expect((await select(true)).status).toBe(200);expect((await select(true)).status).toBe(200)
    const own=await student.get('/api/account/plan?userId=999999')
    expect(own.body.assignment.plan).toMatchObject({id:planId,name:'Trimestral'})
    expect(own.headers['cache-control']).toBe('no-store')
    const another=request.agent(app)
    await another.post('/api/auth/register').send({name:'Outro aluno',email:'other-plan@example.test',phone:'11999999999',password:'test-password',turnstileToken:'test'})
    expect((await another.get(`/api/account/plan?userId=${userId}`)).body.assignment).toBeNull()
    expect((await pool.query('SELECT count(*)::int AS n FROM lead_plan_history')).rows[0].n).toBe(1)
  })
  it('preserves assigned conditions after catalog edits or commercial interest removal',async()=>{
    await enroll();await select(true)
    await admin.patch(`${base}/${planId}`).send({...input,name:'Trimestral atualizado',priceCents:42000})
    expect((await student.get('/api/account/plan')).body.assignment.plan).toMatchObject({name:'Trimestral',priceCents:null})
    expect((await select(false,null)).status).toBe(200)
    expect((await student.get('/api/account/plan')).body.assignment.plan.name).toBe('Trimestral')
    expect((await select(true)).status).toBe(200)
    expect((await student.get('/api/account/plan')).body.assignment.plan).toMatchObject({name:'Trimestral atualizado',priceCents:42000})
  })
  it('retains current subscriptions when their catalog plan is deactivated',async()=>{
    await enroll();await select(true)
    await admin.patch(`${base}/${planId}`).send({...input,name:'Trimestral',active:false})
    expect((await student.get('/api/account/plan')).body.assignment.plan.name).toBe('Trimestral')
    expect((await select(true)).status).toBe(409)
  })
  it('freezes the selected plan at the stage transition for delayed template rendering',async()=>{
    await select();await recordMessageConsent(adminId,leadId,true,'Autorização documentada')
    const template={enabled:true,channel:'EMAIL',subject:'Seu plano {{plano}}',body:'Olá {{nome}}, plano {{plano}} na etapa {{etapa}}.'}
    expect((await admin.patch('/api/admin/leads/automations/SCHEDULED').send(template)).status).toBe(200)
    await pool.query("UPDATE leads SET status='SCHEDULED' WHERE id=$1",[leadId])
    await admin.patch(`${base}/${planId}`).send({...input,name:'Nome alterado depois'})
    await select(false,null);await dispatchLeadStageMessages()
    expect(emails).toHaveLength(1);expect(emails[0].subject).toBe('Seu plano Trimestral');expect(String(emails[0].text)).toContain('plano Trimestral')
  })
  it('renders a clear fallback when a message has no selected or assigned plan',async()=>{
    await recordMessageConsent(adminId,leadId,true,'Autorização documentada')
    await admin.patch('/api/admin/leads/automations/SCHEDULED').send({enabled:true,channel:'EMAIL',subject:'Olá',body:'{{plano}}'})
    await pool.query("UPDATE leads SET status='SCHEDULED' WHERE id=$1",[leadId]);await dispatchLeadStageMessages()
    expect(String(emails[0].text)).toContain('Plano ainda não definido')
  })
  it('does not impose weekly booking quotas or change regular lesson eligibility',async()=>{
    await enroll()
    await admin.patch(`${base}/${planId}`).send({...input,name:'Trimestral',lessonsPerWeek:1,hoursPerWeek:1})
    await select(true)
    for(const hours of [72,96]){
      const slot=(await pool.query("INSERT INTO lesson_slots(starts_at,status,duration_minutes) VALUES($1,'AVAILABLE',60) RETURNING id",[new Date(Date.now()+hours*3600000)])).rows[0].id
      const response=await student.post('/api/bookings').send({slotId:slot})
      expect(response.status).toBe(201)
      expect((await pool.query('SELECT type FROM lesson_bookings WHERE slot_id=$1',[slot])).rows[0].type).toBe('REGULAR')
    }
  })
})
