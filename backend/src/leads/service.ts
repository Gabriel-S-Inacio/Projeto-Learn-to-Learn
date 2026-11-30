import type { PoolClient } from 'pg'
import { pool } from '../db/client.js'
import type { LeadSource, LeadStatus } from '../db/schema.js'
import { AppError } from '../http/errors.js'

export type LeadStage = { code: LeadStatus; name: string; position: number; description: string; enrolled: boolean; allowedTransitions: LeadStatus[]; allowedCorrections: LeadStatus[] }
type ChangeOrigin = 'PUBLIC_FORM' | 'REGISTRATION' | 'BOOKING' | 'LESSON_COMPLETED' | 'MANUAL' | 'CORRECTION' | 'FINANCIAL' | 'SYSTEM'

export async function getLeadStages(client: Pick<PoolClient, 'query'> = pool): Promise<LeadStage[]> {
  const stages = await client.query<Omit<LeadStage, 'allowedTransitions' | 'allowedCorrections'>>('SELECT code,name,position,description,enrolled FROM lead_stages ORDER BY position')
  const transitions = await client.query<{ from_stage: LeadStatus; to_stage: LeadStatus; kind: string }>(
    'SELECT t.from_stage,t.to_stage,t.kind FROM lead_stage_transitions t JOIN lead_stages s ON s.code=t.to_stage ORDER BY s.position')
  return stages.rows.map((stage) => ({ ...stage,
    allowedTransitions: transitions.rows.filter((entry) => entry.from_stage === stage.code && entry.kind === 'NORMAL').map((entry) => entry.to_stage),
    allowedCorrections: transitions.rows.filter((entry) => entry.from_stage === stage.code && entry.kind === 'CORRECTION').map((entry) => entry.to_stage),
  }))
}

export async function setLeadChangeContext(client: PoolClient, origin: ChangeOrigin, actorId?: number, reason?: string) {
  await client.query("SELECT set_config('learn_to_learn.lead_origin',$1,true), set_config('learn_to_learn.lead_actor',$2,true), set_config('learn_to_learn.lead_reason',$3,true)", [origin, actorId ? String(actorId) : '', reason || ''])
}

export async function createOrMergePublicLead(input: {
  name: string
  email: string
  phone: string
  source: 'FORM'
  planId?: number
  utmSource?: string
  utmMedium?: string
  utmCampaign?: string
  sessionId?: string
}) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await setLeadChangeContext(client, 'PUBLIC_FORM')
    const selectedPlan = input.planId ? (await client.query<{id:number;name:string}>('SELECT id,name FROM plans WHERE id=$1 AND active FOR SHARE',[input.planId])).rows[0] : null
    if (input.planId && !selectedPlan) throw new AppError(409,'PLAN_UNAVAILABLE','Esse plano não está disponível. Atualize a página e selecione outro plano.')
    const result = await client.query<{ id: number; status: LeadStatus; created: boolean; selected_plan_id:number|null; converted_user_id:number|null }>(
      `INSERT INTO leads (name, email, phone, source, utm_source, utm_medium, utm_campaign, selected_plan_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (lower(email)) DO UPDATE SET
         name = CASE WHEN leads.converted_user_id IS NULL THEN EXCLUDED.name ELSE leads.name END,
         phone = CASE WHEN leads.converted_user_id IS NULL THEN EXCLUDED.phone ELSE leads.phone END,
         utm_source = COALESCE(leads.utm_source, EXCLUDED.utm_source),
         utm_medium = COALESCE(leads.utm_medium, EXCLUDED.utm_medium),
         utm_campaign = COALESCE(leads.utm_campaign, EXCLUDED.utm_campaign),
         selected_plan_id = CASE WHEN leads.converted_user_id IS NULL AND leads.status='NEW'
           THEN COALESCE(leads.selected_plan_id,EXCLUDED.selected_plan_id) ELSE leads.selected_plan_id END,
         updated_at = now()
       RETURNING id, status, (xmax = 0) AS created,selected_plan_id,converted_user_id`,
      [input.name, input.email, input.phone, input.source, input.utmSource ?? null, input.utmMedium ?? null, input.utmCampaign ?? null, selectedPlan?.id ?? null],
    )
    const lead = result.rows[0]!
    // The upsert holds the lead lock: concurrent/repeated submissions cannot duplicate its initial plan history.
    // Public email input cannot replace an existing commercial selection or an enrolled student's plan.
    if (selectedPlan && lead.selected_plan_id===selectedPlan.id && lead.status==='NEW' && !lead.converted_user_id) {
      await client.query(`INSERT INTO lead_plan_history(lead_id,new_plan_id,plan_name)
        SELECT $1,$2,$3 WHERE (SELECT new_plan_id FROM lead_plan_history WHERE lead_id=$1 ORDER BY id DESC LIMIT 1)
          IS DISTINCT FROM $2::integer`,[lead.id,selectedPlan.id,selectedPlan.name])
    }
    if (input.sessionId) {
      await client.query('UPDATE analytics_events SET lead_id = $1 WHERE session_id = $2 AND lead_id IS NULL', [lead.id, input.sessionId])
    }
    await client.query('COMMIT')
    return lead
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

export async function ensureLeadForUser(client: PoolClient, userId: number, source: LeadSource, targetStatus: LeadStatus, change?: { origin: ChangeOrigin; actorId?: number }) {
  const origin = change?.origin ?? (source === 'REGISTER' ? 'REGISTRATION' : targetStatus === 'TRIAL_COMPLETED' ? 'LESSON_COMPLETED' : targetStatus === 'SCHEDULED' ? 'BOOKING' : 'SYSTEM')
  await setLeadChangeContext(client, origin, change?.actorId ?? userId)
  const userResult = await client.query<{ name: string; email: string; phone: string | null }>('SELECT name, email, phone FROM users WHERE id = $1', [userId])
  const user = userResult.rows[0]
  if (!user?.phone) throw new AppError(409, 'USER_CONTACT_INCOMPLETE', 'O usuário não possui contato suficiente para associação ao lead.')

  let leadResult = await client.query<{ id: number; status: LeadStatus; converted_user_id: number | null }>(
    `SELECT id, status, converted_user_id FROM leads
     WHERE converted_user_id = $1 OR lower(email) = lower($2)
     ORDER BY (converted_user_id = $1) DESC
     LIMIT 1 FOR UPDATE`,
    [userId, user.email],
  )
  if (!leadResult.rowCount) {
    leadResult = await client.query(
      `INSERT INTO leads (name, email, phone, source, status, converted_user_id,
        scheduled_at, trial_completed_at, converted_at)
       VALUES ($1, lower($2), $3, $4, $5::lead_status, $6,
        CASE WHEN $5::lead_status IN ('SCHEDULED', 'TRIAL_COMPLETED', 'CONVERTED') THEN now() END,
        CASE WHEN $5::lead_status IN ('TRIAL_COMPLETED', 'CONVERTED') THEN now() END,
        CASE WHEN $5::lead_status = 'CONVERTED' THEN now() END)
       RETURNING id, status, converted_user_id`,
      [user.name, user.email, user.phone, source, targetStatus, userId],
    )
  }

  const lead = leadResult.rows[0]!
  if (lead.converted_user_id && lead.converted_user_id !== userId) throw new AppError(409, 'LEAD_ALREADY_ASSOCIATED', 'Este lead já está associado a outra conta.')
  await client.query(
    `UPDATE leads SET converted_user_id = $2,
       status = CASE WHEN status = ANY($3::lead_status[]) THEN $4::lead_status ELSE status END,
       scheduled_at = CASE WHEN $4::lead_status IN ('SCHEDULED', 'TRIAL_COMPLETED', 'CONVERTED') THEN COALESCE(scheduled_at, now()) ELSE scheduled_at END,
       trial_completed_at = CASE WHEN $4::lead_status IN ('TRIAL_COMPLETED', 'CONVERTED') THEN COALESCE(trial_completed_at, now()) ELSE trial_completed_at END,
       converted_at = CASE WHEN $4::lead_status = 'CONVERTED' THEN COALESCE(converted_at, now()) ELSE converted_at END,
       updated_at = now()
     WHERE id = $1`,
    [lead.id, userId, targetStatus === 'INTERESTED' ? ['NEW'] : targetStatus === 'SCHEDULED' ? ['NEW', 'INTERESTED'] : targetStatus === 'TRIAL_COMPLETED' ? ['SCHEDULED'] : [], targetStatus],
  )
  return lead.id
}
