import type { PoolClient } from 'pg'
import { pool } from '../db/client.js'
import { AppError } from '../http/errors.js'
import { getLeadStages, setLeadChangeContext } from '../leads/service.js'
import { hasMessageConsent, leadEmailConfigured, unsubscribeUrl } from '../leads/automations.js'
import { ResendEmailProvider } from '../notifications/emailProvider.js'
import type { DeliveryResult } from '../notifications/types.js'
import type { Plan } from '../plans/service.js'

export const BILLING_BLOCK_MESSAGE='Novas reservas estão bloqueadas por uma pendência financeira. Entre em contato com o professor para regularizar. Suas aulas já confirmadas foram preservadas.'
type Database=Pick<PoolClient,'query'>
type Settings={enabled:boolean;pixKey:string|null;followupIntervalDays:number|null}
type Invoice={id:number;user_id:number;plan_name:string;due_date:string;amount_cents:number;paid_at:Date|null;delinquent_at:Date|null}
const day=(now:Date)=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'}).format(now)
const addDays=(date:string,days:number)=>new Date(new Date(`${date}T12:00:00Z`).getTime()+days*86400000).toISOString().slice(0,10)
async function transaction<T>(work:(client:PoolClient)=>Promise<T>){
  const client=await pool.connect()
  try{await client.query('BEGIN');const result=await work(client);await client.query('COMMIT');return result}
  catch(error){await client.query('ROLLBACK');throw error}finally{client.release()}
}
export async function hasBlockedInvoices(db:Database,userId:number){
  return Boolean((await db.query(`SELECT 1 FROM billing_invoices i WHERE i.user_id=$1 AND i.paid_at IS NULL
    AND (i.delinquent_at IS NOT NULL OR 3=(SELECT count(*) FROM billing_events e WHERE e.invoice_id=i.id AND e.kind='FOLLOWUP' AND e.status<>'PENDING')) LIMIT 1`,[userId])).rowCount)
}
export async function isBillingBlocked(userId:number,db:Database=pool){
  return Boolean((await db.query("SELECT 1 FROM leads WHERE converted_user_id=$1 AND status='DELINQUENT'",[userId])).rowCount)||await hasBlockedInvoices(db,userId)
}
export async function assertCanBook(db:Database,userId:number){
  // Financial updates take this same lock before invoice locks, serializing payment, blocking and booking.
  await db.query('SELECT id FROM leads WHERE converted_user_id=$1 FOR UPDATE',[userId])
  if(await isBillingBlocked(userId,db)) throw new AppError(409,'PAYMENT_REQUIRED',BILLING_BLOCK_MESSAGE)
}
export async function getBillingSettings(db:Database=pool){
  const result=await db.query<Settings>('SELECT enabled,pix_key AS "pixKey",followup_interval_days AS "followupIntervalDays" FROM billing_settings WHERE id=1 FOR SHARE')
  return {...(result.rows[0]??{enabled:false,pixKey:null,followupIntervalDays:null}),providerConfigured:leadEmailConfigured()}
}
export async function saveBillingSettings(adminId:number,input:Settings){
  await transaction(async client=>{
    await client.query('UPDATE billing_settings SET enabled=$1,pix_key=$2,followup_interval_days=$3,updated_by=$4,updated_at=now() WHERE id=1',[input.enabled,input.pixKey,input.followupIntervalDays,adminId])
    await client.query("INSERT INTO billing_audit(admin_id,action,details) VALUES($1,'SETTINGS',$2)",[adminId,input])
  })
}
export async function billingStudents(){
  return (await pool.query(`SELECT u.id,u.name,u.email,sp.snapshot AS plan FROM users u JOIN student_plans sp ON sp.user_id=u.id
    JOIN leads l ON l.converted_user_id=u.id JOIN lead_stages s ON s.code=l.status WHERE u.role='STUDENT' AND s.enrolled ORDER BY u.name,u.id`)).rows
}
export async function createInvoice(adminId:number,input:{userId:number;dueDate:string;amountCents:number}){
  return transaction(async client=>{
    const lead=await client.query<{enrolled:boolean}>(`SELECT s.enrolled FROM leads l JOIN lead_stages s ON s.code=l.status
      JOIN users u ON u.id=l.converted_user_id WHERE u.id=$1 AND u.role='STUDENT' FOR UPDATE OF l`,[input.userId])
    const subscription=(await client.query<{snapshot:Plan;plan_id:number}>('SELECT snapshot,plan_id FROM student_plans WHERE user_id=$1 FOR SHARE',[input.userId])).rows[0]
    if(!lead.rows[0]?.enrolled||!subscription||subscription.snapshot.kind!=='TERM') throw new AppError(409,'MONTHLY_PLAN_REQUIRED','Selecione um aluno matriculado com plano por período vinculado.')
    const row=(await client.query<{id:number}>(`INSERT INTO billing_invoices(user_id,plan_id,plan_name,due_date,amount_cents,created_by)
      VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,[input.userId,subscription.plan_id,subscription.snapshot.name,input.dueDate,input.amountCents,adminId])).rows[0]!
    await client.query("INSERT INTO billing_audit(invoice_id,admin_id,action,details) VALUES($1,$2,'CREATE',$3)",[row.id,adminId,input])
    return row.id
  })
}
async function lockInvoice(client:PoolClient,id:number){
  const owner=(await client.query<{user_id:number}>('SELECT user_id FROM billing_invoices WHERE id=$1',[id])).rows[0]
  if(!owner) throw new AppError(404,'INVOICE_NOT_FOUND','Mensalidade não encontrada.')
  await client.query('SELECT id FROM leads WHERE converted_user_id=$1 FOR UPDATE',[owner.user_id])
  return (await client.query<Invoice>('SELECT *,due_date::text FROM billing_invoices WHERE id=$1 FOR UPDATE',[id])).rows[0]!
}
async function financialStage(client:PoolClient,userId:number,target:'CONVERTED'|'DELINQUENT',reason:string,actor?:number){
  const lead=(await client.query<{id:number;status:'CONVERTED'|'DELINQUENT'}>('SELECT id,status FROM leads WHERE converted_user_id=$1',[userId])).rows[0]
  if(!lead||lead.status===target) return
  if(lead.status!==(target==='CONVERTED'?'DELINQUENT':'CONVERTED')) return
  const stages=await getLeadStages(client)
  if(!stages.find(stage=>stage.code===lead.status)?.allowedTransitions.includes(target)) return
  await setLeadChangeContext(client,'FINANCIAL',actor,reason)
  await client.query('UPDATE leads SET status=$2,updated_at=now() WHERE id=$1',[lead.id,target])
}
export async function payInvoice(adminId:number,id:number,note:string){
  await transaction(async client=>{
    const invoice=await lockInvoice(client,id)
    if(invoice.paid_at) return
    await client.query('UPDATE billing_invoices SET paid_at=now(),paid_by=$2,payment_note=$3 WHERE id=$1',[id,adminId,note])
    await client.query("INSERT INTO billing_audit(invoice_id,admin_id,action,details) VALUES($1,$2,'PAY',$3)",[id,adminId,{note}])
    await client.query("UPDATE billing_events SET status='SKIPPED',failure_code='INVOICE_PAID',processed_at=now() WHERE invoice_id=$1 AND status='PENDING'",[id])
    if(!await hasBlockedInvoices(client,invoice.user_id)) await financialStage(client,invoice.user_id,'CONVERTED',`Pagamento registrado para mensalidade ${id}: ${note}`,adminId)
  })
}
export async function listInvoices(userId?:number,beforeId?:number){
  const rows=(await pool.query(`SELECT i.id,i.user_id AS "userId",u.name AS "studentName",u.email AS "studentEmail",i.plan_name AS "planName",
    i.due_date::text AS "dueDate",i.amount_cents AS "amountCents",i.paid_at AS "paidAt",i.delinquent_at AS "delinquentAt",
    CASE WHEN i.paid_at IS NOT NULL THEN 'PAID' WHEN i.delinquent_at IS NOT NULL THEN 'DELINQUENT'
      WHEN i.due_date<(now() AT TIME ZONE 'America/Sao_Paulo')::date THEN 'OVERDUE' ELSE 'OPEN' END AS status,
    COALESCE((SELECT json_agg(json_build_object('id',e.id::text,'kind',e.kind,'attempt',e.attempt,'date',e.event_date::text,'channel',e.channel,
      'status',e.status,'failureCode',e.failure_code,'processedAt',e.processed_at) ORDER BY e.id) FROM billing_events e WHERE e.invoice_id=i.id),'[]') AS events
    FROM billing_invoices i JOIN users u ON u.id=i.user_id WHERE ($1::integer IS NULL OR i.user_id=$1) AND ($2::integer IS NULL OR i.id<$2)
    ORDER BY i.id DESC LIMIT 51`,[userId??null,beforeId??null])).rows
  return {invoices:rows.slice(0,50).map(({studentName,studentEmail,...invoice})=>userId ? invoice : {...invoice,studentName,studentEmail}),nextCursor:rows.length>50?rows[49]!.id:null}
}
async function queueInvoice(id:number,today:string){
  await transaction(async client=>{
    const invoice=await lockInvoice(client,id),settings=await getBillingSettings(client)
    if(invoice.paid_at||!settings.enabled||!settings.followupIntervalDays) return
    const queue=async(kind:string,attempt=0)=>client.query(`INSERT INTO billing_events(invoice_id,kind,attempt,event_date) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`,[id,kind,attempt,today])
    if(today===addDays(invoice.due_date,-7)) await queue('REMINDER')
    if(today===invoice.due_date) await queue('DUE')
    if(today>invoice.due_date){
      const last=(await client.query<{attempt:number;date:string;status:string}>("SELECT attempt,event_date::text AS date,status FROM billing_events WHERE invoice_id=$1 AND kind='FOLLOWUP' ORDER BY attempt DESC LIMIT 1",[id])).rows[0]
      const attempt=(last?.attempt??0)+1
      if(attempt<=3&&last?.status!=='PENDING'&&today>=addDays(last?.date??invoice.due_date,settings.followupIntervalDays)) await queue('FOLLOWUP',attempt)
    }
  })
}
async function reconcileInvoice(id:number,now:Date){
  await transaction(async client=>{
    const invoice=await lockInvoice(client,id)
    if(invoice.paid_at||invoice.delinquent_at||!(await getBillingSettings(client)).enabled) return
    const attempts=await client.query("SELECT 1 FROM billing_events WHERE invoice_id=$1 AND kind='FOLLOWUP' AND status<>'PENDING'",[id])
    if(attempts.rowCount!==3) return
    await client.query('UPDATE billing_invoices SET delinquent_at=$2 WHERE id=$1',[id,now])
    await financialStage(client,invoice.user_id,'DELINQUENT',`Mensalidade ${id} sem pagamento após três tentativas de cobrança.`)
  })
}
async function sendEvent(eventId:string){
  await transaction(async client=>{
    const found=(await client.query<{invoice_id:number}>('SELECT invoice_id FROM billing_events WHERE id=$1',[eventId])).rows[0]
    if(!found) return
    const invoice=await lockInvoice(client,found.invoice_id)
    const event=(await client.query<{kind:string;attempt:number;status:string}>('SELECT kind,attempt,status FROM billing_events WHERE id=$1 FOR UPDATE',[eventId])).rows[0]!
    if(event.status!=='PENDING') return
    const settings=await getBillingSettings(client)
    const contact=(await client.query<{id:number;name:string;email:string;message_consent:boolean;message_consent_email_hash:string|null;message_unsubscribed_at:Date|null}>(
      'SELECT id,name,email,message_consent,message_consent_email_hash,message_unsubscribed_at FROM leads WHERE converted_user_id=$1',[invoice.user_id])).rows[0]
    let result:DeliveryResult
    if(invoice.paid_at) result={status:'SKIPPED',provider:'resend',failureCode:'INVOICE_PAID'}
    else if(!settings.enabled) result={status:'SKIPPED',provider:'resend',failureCode:'AUTOMATION_DISABLED'}
    else if(!contact||!hasMessageConsent(contact)) result={status:'SKIPPED',provider:'resend',failureCode:'CONSENT_REQUIRED'}
    else if(!leadEmailConfigured()) result={status:'SKIPPED',provider:'resend',failureCode:'PROVIDER_DISABLED'}
    else {
      const amount=new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(invoice.amount_cents/100)
      const due=invoice.due_date.split('-').reverse().join('/')
      const title=event.kind==='REMINDER'?'Lembrete de mensalidade':event.kind==='DUE'?'Mensalidade com vencimento hoje':`Mensalidade em atraso — contato ${event.attempt} de 3`
      const text=`Olá, ${contact.name}.\n${title}.\nPlano: ${invoice.plan_name}\nValor: ${amount}\nVencimento: ${due}\nChave PIX: ${settings.pixKey}\nSe já pagou, fale com o professor para registrar a baixa.\n\nDescadastro de mensagens: ${unsubscribeUrl(contact.id)}`
      try{result=await new ResendEmailProvider().send({to:contact.email,subject:title,text,idempotencyKey:`billing/${eventId}`})}
      catch{result={status:'FAILED',provider:'resend',failureCode:'PROVIDER_ERROR'}}
    }
    await client.query('UPDATE billing_events SET status=$2,failure_code=$3,processed_at=now() WHERE id=$1',[eventId,result.status,result.failureCode??null])
  })
}
export async function processBilling(now=new Date()){
  if(!(await getBillingSettings()).enabled) return
  const today=day(now)
  const ids=(await pool.query<{id:number}>('SELECT id FROM billing_invoices WHERE paid_at IS NULL AND due_date<=$1::date+7 ORDER BY id',[today])).rows
  for(const {id} of ids) await queueInvoice(id,today)
  const events=(await pool.query<{id:string}>("SELECT id FROM billing_events WHERE status='PENDING' ORDER BY id LIMIT 100")).rows
  for(const event of events) await sendEvent(event.id)
  for(const {id} of ids) await reconcileInvoice(id,now)
}
export function startBillingWorker(){
  let running=false
  const tick=async()=>{if(running)return;running=true;try{await processBilling()}catch{ /* Retry durable pending work on the next tick; never log contact or PIX data. */ }finally{running=false}}
  const timer=setInterval(()=>void tick(),60_000);timer.unref();void tick()
  return ()=>clearInterval(timer)
}
