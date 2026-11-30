import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import type { PoolClient } from 'pg'
import { config } from '../config.js'
import { pool } from '../db/client.js'
import type { LeadStatus } from '../db/schema.js'
import { AppError } from '../http/errors.js'
import { ResendEmailProvider } from '../notifications/emailProvider.js'
import type { DeliveryResult } from '../notifications/types.js'

type ConsentRecord = { email: string; message_consent: boolean; message_consent_email_hash: string | null; message_unsubscribed_at: Date | null }
const emailHash = (email: string) => createHash('sha256').update(email.trim().toLowerCase()).digest('hex')
export const hasMessageConsent = (lead: ConsentRecord) => lead.message_consent && !lead.message_unsubscribed_at && lead.message_consent_email_hash === emailHash(lead.email)
export const leadEmailConfigured = () => Boolean(config.RESEND_API_KEY && config.EMAIL_FROM)

function unsubscribeToken(leadId: number) {
  return createHmac('sha256', config.AUTH_SECRET).update(`lead-messages/unsubscribe/v1/${leadId}`).digest('base64url')
}

export function unsubscribeUrl(leadId: number) {
  // Fragments stay out of HTTP access logs and referrer headers.
  const fragment = new URLSearchParams({ lead: String(leadId), token: unsubscribeToken(leadId) })
  return `${config.FRONTEND_ORIGIN.replace(/\/$/, '')}/descadastro#${fragment}`
}

async function transaction<T>(operation: (client: PoolClient) => Promise<T>) {
  const client = await pool.connect()
  try { await client.query('BEGIN'); const result = await operation(client); await client.query('COMMIT'); return result }
  catch (error) { await client.query('ROLLBACK'); throw error }
  finally { client.release() }
}

export async function getStageAutomations() {
  const result = await pool.query<{ stage: LeadStatus; enabled: boolean; channel: string; subject: string; body: string; updated_at: Date }>(
    'SELECT a.stage,a.enabled,a.channel,a.subject,a.body,a.updated_at FROM lead_stage_automations a JOIN lead_stages s ON s.code=a.stage ORDER BY s.position')
  return { providerConfigured: leadEmailConfigured(), automations: result.rows.map(({ updated_at, ...row }) => ({ ...row, updatedAt: updated_at.toISOString() })) }
}

export async function configureStageAutomation(adminId: number, stage: LeadStatus, input: { enabled: boolean; channel: 'EMAIL'; subject: string; body: string }) {
  await transaction(async (client) => {
    const result = await client.query(`UPDATE lead_stage_automations SET enabled=$2,channel=$3,subject=$4,body=$5,updated_by=$6,updated_at=now()
      WHERE stage=$1 AND (enabled,channel,subject,body) IS DISTINCT FROM ($2::boolean,$3::varchar,$4::varchar,$5::text) RETURNING stage`, [stage,input.enabled,input.channel,input.subject,input.body,adminId])
    if (result.rowCount) await client.query('INSERT INTO lead_automation_audit(stage,admin_id,enabled) VALUES($1,$2,$3)', [stage,adminId,input.enabled])
  })
}

export async function recordMessageConsent(adminId: number, leadId: number, consent: boolean, reason: string) {
  await transaction(async (client) => {
    const found = await client.query<ConsentRecord>('SELECT email,message_consent,message_consent_email_hash,message_unsubscribed_at FROM leads WHERE id=$1 FOR UPDATE', [leadId])
    const lead = found.rows[0]
    if (!lead) throw new AppError(404, 'LEAD_NOT_FOUND', 'Contato não encontrado.')
    if (consent ? hasMessageConsent(lead) : (!lead.message_consent && Boolean(lead.message_unsubscribed_at))) return
    await client.query(`UPDATE leads SET message_consent=$2,message_consent_email_hash=$3,message_consent_at=now(),message_consent_by=$4,
      message_consent_reason=$5,message_unsubscribed_at=CASE WHEN $2::boolean THEN NULL ELSE now() END WHERE id=$1`, [leadId,consent,consent ? emailHash(lead.email) : null,adminId,reason])
    await client.query("INSERT INTO lead_message_consent_audit(lead_id,actor_id,consent,source,reason) VALUES($1,$2,$3,'ADMIN',$4)", [leadId,adminId,consent,reason])
  })
}

export async function unsubscribeLead(leadId: number, token: string) {
  const expected = Buffer.from(unsubscribeToken(leadId))
  const received = Buffer.from(token)
  if (expected.length !== received.length || !timingSafeEqual(expected,received)) throw new AppError(404, 'UNSUBSCRIBE_LINK_INVALID', 'Link de descadastro inválido.')
  await transaction(async (client) => {
    const result = await client.query<{ message_consent: boolean; message_unsubscribed_at: Date | null }>('SELECT message_consent,message_unsubscribed_at FROM leads WHERE id=$1 FOR UPDATE',[leadId])
    const lead = result.rows[0]
    if (!lead) throw new AppError(404, 'UNSUBSCRIBE_LINK_INVALID', 'Link de descadastro inválido.')
    if (!lead.message_consent && lead.message_unsubscribed_at) return
    await client.query("UPDATE leads SET message_consent=false,message_consent_email_hash=NULL,message_unsubscribed_at=now(),message_consent_reason='Descadastro solicitado pelo contato.' WHERE id=$1",[leadId])
    await client.query("INSERT INTO lead_message_consent_audit(lead_id,consent,source,reason) VALUES($1,false,'CONTACT','Descadastro solicitado pelo contato.')",[leadId])
  })
}

function renderTemplate(template: string, values: Record<string,string>) {
  return template.replace(/\{\{(nome|etapa|descadastro|plano)\}\}/g, (_match,key:string) => values[key]!)
}

export async function dispatchLeadStageMessages(leadId?: number) {
  // Only committed outbox records are visible to this separate connection.
  try {
    for (let index=0; index<10; index++) {
      const processed = await transaction(async (client) => {
        const result = await client.query<{ id: string; history_id: string; lead_id: number; stage: LeadStatus; subject: string; body: string; plan_name:string|null }>(
          "SELECT * FROM lead_stage_deliveries WHERE status='PENDING' AND ($1::integer IS NULL OR lead_id=$1) ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED", [leadId ?? null])
        const delivery = result.rows[0]
        if (!delivery) return false
        // Consent withdrawal waits for an in-flight delivery; after it completes no new send can start.
        const contacts = await client.query<ConsentRecord & { name: string }>('SELECT name,email,message_consent,message_consent_email_hash,message_unsubscribed_at FROM leads WHERE id=$1 FOR SHARE',[delivery.lead_id])
        const contact = contacts.rows[0]!
        const settings = await client.query<{ enabled: boolean; name: string }>('SELECT a.enabled,s.name FROM lead_stage_automations a JOIN lead_stages s ON s.code=a.stage WHERE a.stage=$1 FOR SHARE OF a',[delivery.stage])
        let outcome: DeliveryResult
        if (!settings.rows[0]?.enabled) outcome={status:'SKIPPED',provider:'resend',failureCode:'AUTOMATION_DISABLED'}
        else if (!hasMessageConsent(contact)) outcome={status:'SKIPPED',provider:'resend',failureCode:contact.message_unsubscribed_at ? 'UNSUBSCRIBED' : 'CONSENT_REQUIRED'}
        else if (!leadEmailConfigured()) outcome={status:'SKIPPED',provider:'resend',failureCode:'PROVIDER_DISABLED'}
        else {
          const url = unsubscribeUrl(delivery.lead_id)
          const values = { plano: delivery.plan_name || 'Plano ainda não definido', nome: contact.name, etapa: settings.rows[0].name, descadastro: url }
          const body = renderTemplate(delivery.body,values)
          try {
            outcome = await new ResendEmailProvider().send({to:contact.email,subject:renderTemplate(delivery.subject,values),
              text:body + (delivery.body.includes('{{descadastro}}') ? '' : `\n\nPara deixar de receber estas mensagens: ${url}`),idempotencyKey:`lead-stage/${delivery.history_id}`})
          } catch { outcome={status:'FAILED',provider:'resend',failureCode:'PROVIDER_ERROR'} }
        }
        await client.query('UPDATE lead_stage_deliveries SET status=$2,provider=$3,failure_code=$4,processed_at=now() WHERE id=$1', [delivery.id,outcome.status,outcome.provider,outcome.failureCode ?? null])
        return true
      })
      if (!processed) break
    }
  } catch { /* Messaging failures never change a committed stage or lesson transaction. */ }
}

export function startLeadMessageWorker() {
  let running = false
  const tick = async () => { if (running) return; running=true;try {await dispatchLeadStageMessages()}finally{running=false} }
  const timer=setInterval(()=>{void tick()},30_000)
  timer.unref();void tick()
  return ()=>clearInterval(timer)
}
