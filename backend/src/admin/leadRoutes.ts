import { Router } from 'express'
import { z } from 'zod'
import { pool } from '../db/client.js'
import { leadSource, leadStatus, type LeadStatus } from '../db/schema.js'
import { AppError, asyncHandler } from '../http/errors.js'
import { getLeadStages, setLeadChangeContext } from '../leads/service.js'
import { configureStageAutomation, getStageAutomations, hasMessageConsent, dispatchLeadStageMessages, recordMessageConsent } from '../leads/automations.js'
import { hasBlockedInvoices } from '../billing/service.js'
import { recordAnalyticsEvent } from '../analytics/service.js'

const listSchema = z.object({
  status: z.enum(leadStatus.enumValues).optional(),
  source: z.enum(leadSource.enumValues).optional(),
  days: z.union([z.literal('all'), z.coerce.number().int().refine((value) => value === 7 || value === 30)]).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  beforeId: z.coerce.number().int().positive().optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
})
const idSchema = z.coerce.number().int().positive()
const statusSchema = z.object({ status: z.enum(leadStatus.enumValues) })
const correctionSchema = z.object({
  status: z.enum(leadStatus.enumValues),
  reason: z.string().trim().min(5, 'Informe um motivo com pelo menos 5 caracteres.').max(500),
})

function period(query: Pick<z.infer<typeof listSchema>, 'days' | 'from' | 'to'>) {
  const to = query.to ? new Date(query.to) : new Date()
  const from = query.from ? new Date(query.from) : new Date(to.getTime() - (typeof query.days === 'number' ? query.days : 30) * 86_400_000)
  if (from >= to) throw new AppError(422, 'INVALID_PERIOD', 'O início do período deve ser anterior ao fim.')
  return { from, to }
}

export const adminLeadRouter = Router()

const automationSchema = z.object({
  enabled: z.boolean(), channel: z.literal('EMAIL'),
  subject: z.string().trim().max(200).refine(value => !/[\r\n]/.test(value), 'Assunto inválido.'),
  body: z.string().trim().max(5000),
}).strict().superRefine((value,ctx) => {
  if (value.enabled && (!value.subject || !value.body)) ctx.addIssue({code:'custom',message:'Informe assunto e mensagem para ativar.',path:['body']})
  for (const field of ['subject','body'] as const) {
    if (/\{\{(?!nome\}\}|etapa\}\}|descadastro\}\}|plano\}\})/.test(value[field])) ctx.addIssue({code:'custom',message:'Use somente {{nome}}, {{etapa}}, {{descadastro}} ou {{plano}}.',path:[field]})
  }
})
adminLeadRouter.get('/automations', asyncHandler(async (_request,response) => { response.json(await getStageAutomations()) }))
adminLeadRouter.patch('/automations/:stage', asyncHandler(async (request,response) => {
  const stage = z.enum(leadStatus.enumValues).parse(request.params.stage)
  await configureStageAutomation(request.auth!.userId, stage, automationSchema.parse(request.body))
  response.json(await getStageAutomations())
}))
adminLeadRouter.patch('/:id/consent', asyncHandler(async (request,response) => {
  const input = z.object({consent:z.boolean(),reason:z.string().trim().min(5).max(500)}).strict().parse(request.body)
  await recordMessageConsent(request.auth!.userId,idSchema.parse(request.params.id),input.consent,input.reason)
  response.json({message:'Preferência de comunicação registrada.'})
}))

adminLeadRouter.get('/stages', asyncHandler(async (_request, response) => {
  response.json({ stages: await getLeadStages() })
}))

adminLeadRouter.get('/:id/history', asyncHandler(async (request, response) => {
  const leadId = idSchema.parse(request.params.id)
  const query = z.object({ limit: z.coerce.number().int().min(1).max(100).default(50), beforeId: z.string().regex(/^[1-9][0-9]{0,17}$/).optional() }).parse(request.query)
  if (!(await pool.query('SELECT 1 FROM leads WHERE id=$1', [leadId])).rowCount) throw new AppError(404, 'LEAD_NOT_FOUND', 'Lead não encontrado.')
  const result = await pool.query<{ id: string; previous_status: LeadStatus | null; new_status: LeadStatus; origin: string; changed_by: number | null; reason: string | null; changed_at: Date; delivery_status: string | null; channel: string | null; failure_code: string | null; processed_at: Date | null }>(
    `SELECT h.id,h.previous_status,h.new_status,h.origin,h.changed_by,h.reason,h.changed_at,d.status AS delivery_status,d.channel,d.failure_code,d.processed_at FROM lead_stage_history h
     LEFT JOIN lead_stage_deliveries d ON d.history_id=h.id
     WHERE h.lead_id=$1 AND ($2::bigint IS NULL OR h.id<$2::bigint) ORDER BY h.id DESC LIMIT $3`, [leadId, query.beforeId ?? null, query.limit + 1])
  const items = result.rows.slice(0, query.limit)
  response.json({ history: items.map((entry) => ({ id: entry.id, previousStatus: entry.previous_status, newStatus: entry.new_status,
    origin: entry.origin, changedBy: entry.changed_by, reason: entry.reason, changedAt: entry.changed_at.toISOString(), delivery: entry.delivery_status ? {status:entry.delivery_status,channel:entry.channel,failureCode:entry.failure_code,processedAt:entry.processed_at?.toISOString() ?? null} : null })),
  planHistory: query.beforeId ? [] : (await pool.query(`SELECT id,previous_plan_id AS "previousPlanId",new_plan_id AS "newPlanId",plan_name AS "planName",assigned_to_student AS "assignedToStudent",admin_id AS "adminId",created_at AS "createdAt" FROM lead_plan_history WHERE lead_id=$1 ORDER BY id DESC LIMIT 50`,[leadId])).rows,
  nextCursor: result.rows.length > query.limit ? items.at(-1)!.id : null })
}))

adminLeadRouter.get('/metrics', asyncHandler(async (request, response) => {
  const query = listSchema.pick({ days: true, from: true, to: true }).parse(request.query)
  const { from, to } = period(query)
  const result = await pool.query<{
    leads: number; bookings: number; trials: number; conversions: number
    funnel_scheduled: number; funnel_trials: number; funnel_converted: number
  }>(
    `WITH cohort AS (
       SELECT * FROM leads WHERE created_at >= $1 AND created_at < $2
     )
     SELECT
       (SELECT count(*)::int FROM cohort) AS leads,
       (SELECT count(*)::int FROM lesson_bookings b
         WHERE b.type = 'TRIAL' AND b.created_at >= $1 AND b.created_at < $2) AS bookings,
       (SELECT count(*)::int FROM lesson_bookings b JOIN lesson_slots s ON s.id = b.slot_id
         WHERE b.type = 'TRIAL' AND s.status = 'COMPLETED' AND s.updated_at >= $1 AND s.updated_at < $2) AS trials,
       (SELECT count(*)::int FROM leads
         WHERE status IN (SELECT code FROM lead_stages WHERE enrolled) AND converted_at >= $1 AND converted_at < $2) AS conversions,
       (SELECT count(*)::int FROM cohort WHERE scheduled_at IS NOT NULL) AS funnel_scheduled,
       (SELECT count(*)::int FROM cohort WHERE trial_completed_at IS NOT NULL) AS funnel_trials,
       (SELECT count(*)::int FROM cohort WHERE status IN (SELECT code FROM lead_stages WHERE enrolled)) AS funnel_converted`,
    [from, to],
  )
  const values = result.rows[0]!
  response.json({
    period: { from: from.toISOString(), to: to.toISOString() },
    metrics: { leads: values.leads, bookings: values.bookings, trials: values.trials, conversions: values.conversions },
    funnel: {
      leads: values.leads,
      scheduled: values.funnel_scheduled,
      trialCompleted: values.funnel_trials,
      converted: values.funnel_converted,
      conversionRate: values.leads ? Number(((values.funnel_converted / values.leads) * 100).toFixed(1)) : 0,
    },
  })
}))

adminLeadRouter.get('/', asyncHandler(async (request, response) => {
  const query = listSchema.parse(request.query)
  const { from, to } = query.days === 'all' ? {from:new Date(0),to:new Date()} : period(query)
  const stages = await getLeadStages()
  const result = await pool.query<{
    id: number; name: string; email: string; phone: string; source: string; status: LeadStatus; selected_plan_id:number|null; plan_name:string|null; enrolled:boolean; assigned_plan:unknown
    utm_source: string | null; utm_medium: string | null; utm_campaign: string | null
    message_consent: boolean; message_consent_email_hash: string | null; message_unsubscribed_at: Date | null; converted_user_id: number | null; user_name: string | null; created_at: Date; updated_at: Date
  }>(
    `SELECT l.id, l.name, l.email, l.phone, l.source, l.status,
            l.utm_source, l.utm_medium, l.utm_campaign, l.converted_user_id, l.message_consent,l.message_consent_email_hash,l.message_unsubscribed_at,
            u.name AS user_name, l.created_at, l.updated_at, l.selected_plan_id, p.name AS plan_name, stage.enrolled, sp.snapshot AS assigned_plan
     FROM leads l
     LEFT JOIN users u ON u.id = l.converted_user_id
     LEFT JOIN plans p ON p.id=l.selected_plan_id
     JOIN lead_stages stage ON stage.code=l.status
     LEFT JOIN student_plans sp ON sp.user_id=l.converted_user_id
     WHERE l.created_at >= $1 AND l.created_at < $2
       AND ($3::lead_status IS NULL OR l.status = $3)
       AND ($4::lead_source IS NULL OR l.source = $4)
     AND ($5::integer IS NULL OR l.id<$5)
     ORDER BY l.id DESC
     LIMIT $6`,
    [from, to, query.status ?? null, query.source ?? null, query.beforeId ?? null, query.limit + 1],
  )
  response.json({
    nextCursor: result.rows.length > query.limit ? result.rows[query.limit - 1]!.id : null,
    leads: result.rows.slice(0,query.limit).map((lead) => ({
      id: lead.id, name: lead.name, email: lead.email, phone: lead.phone,
      source: lead.source, status: lead.status, selectedPlanId:lead.selected_plan_id, planName:lead.plan_name, enrolled:lead.enrolled, assignedPlan:lead.assigned_plan, messageConsent: hasMessageConsent(lead), unsubscribedAt: lead.message_unsubscribed_at?.toISOString() ?? null,
      utmSource: lead.utm_source, utmMedium: lead.utm_medium, utmCampaign: lead.utm_campaign,
      convertedUserId: lead.converted_user_id, userName: lead.user_name,
      createdAt: lead.created_at.toISOString(), updatedAt: lead.updated_at.toISOString(),
      allowedTransitions: stages.find((stage) => stage.code === lead.status)!.allowedTransitions,
      allowedCorrections: stages.find((stage) => stage.code === lead.status)!.allowedCorrections,
    })),
  })
}))

adminLeadRouter.patch('/:id/status', asyncHandler(async (request, response) => {
  const leadId = idSchema.parse(request.params.id)
  const input = statusSchema.parse(request.body)
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await client.query<{ status: LeadStatus; converted_user_id: number | null }>('SELECT status, converted_user_id FROM leads WHERE id = $1 FOR UPDATE', [leadId])
    const lead = result.rows[0]
    if (!lead) throw new AppError(404, 'LEAD_NOT_FOUND', 'Lead não encontrado.')
    const stages = await getLeadStages(client)
    const previousStage = stages.find((stage) => stage.code === lead.status)!
    const nextStage = stages.find((stage) => stage.code === input.status)!
    if (!previousStage.allowedTransitions.includes(input.status)) {
      throw new AppError(409, 'INVALID_LEAD_TRANSITION', `A transição ${previousStage.name} → ${nextStage.name} não é permitida.`)
    }
    if(input.status==='CONVERTED' && lead.converted_user_id && await hasBlockedInvoices(client,lead.converted_user_id)) throw new AppError(409,'FINANCIAL_PENDING','Registre a baixa das mensalidades pendentes na área Financeiro para liberar novas reservas.')
    await setLeadChangeContext(client, 'MANUAL', request.auth!.userId)
    await client.query(
      `UPDATE leads SET status = $2::lead_status,
         scheduled_at = CASE WHEN $2::lead_status IN ('SCHEDULED', 'TRIAL_COMPLETED', 'PROPOSAL_PRESENTED', 'CONVERTED', 'DELINQUENT') THEN COALESCE(scheduled_at, now()) ELSE scheduled_at END,
         trial_completed_at = CASE WHEN $2::lead_status IN ('TRIAL_COMPLETED', 'PROPOSAL_PRESENTED', 'CONVERTED', 'DELINQUENT') THEN COALESCE(trial_completed_at, now()) ELSE trial_completed_at END,
         converted_at = CASE WHEN $2::lead_status = 'CONVERTED' THEN COALESCE(converted_at, now()) ELSE converted_at END,
         updated_at = now()
       WHERE id = $1`,
      [leadId, input.status],
    )
    if (nextStage.enrolled && !previousStage.enrolled) {
      await recordAnalyticsEvent(client, { eventName: 'lead_converted', leadId, userId: lead.converted_user_id, metadata: { previousStatus: lead.status } })
    }
    await client.query('COMMIT')
    void dispatchLeadStageMessages(leadId)
    response.json({
      lead: {
        id: leadId,
        status: input.status,
        allowedTransitions: nextStage.allowedTransitions,
        allowedCorrections: nextStage.allowedCorrections,
      },
    })
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}))

adminLeadRouter.patch('/:id/reopen', asyncHandler(async (request, response) => {
  const leadId = idSchema.parse(request.params.id)
  const input = correctionSchema.parse(request.body)
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await client.query<{ status: LeadStatus }>(
      'SELECT status FROM leads WHERE id = $1 FOR UPDATE',
      [leadId],
    )
    const lead = result.rows[0]
    if (!lead) throw new AppError(404, 'LEAD_NOT_FOUND', 'Lead não encontrado.')
    const stages = await getLeadStages(client)
    const nextStage = stages.find((stage) => stage.code === input.status)!
    if (!stages.find((stage) => stage.code === lead.status)!.allowedCorrections.includes(input.status)) {
      throw new AppError(409, 'INVALID_LEAD_CORRECTION', `A correção ${stages.find((stage) => stage.code === lead.status)!.name} → ${nextStage.name} não é permitida.`)
    }
    await setLeadChangeContext(client, 'CORRECTION', request.auth!.userId, input.reason)

    await client.query(
      `UPDATE leads SET
         status = $2::lead_status,
         scheduled_at = CASE
           WHEN $2::lead_status IN ('SCHEDULED', 'TRIAL_COMPLETED', 'PROPOSAL_PRESENTED') THEN COALESCE(scheduled_at, now())
           ELSE NULL
         END,
         trial_completed_at = CASE
           WHEN $2::lead_status IN ('TRIAL_COMPLETED', 'PROPOSAL_PRESENTED') THEN COALESCE(trial_completed_at, now())
           ELSE NULL
         END,
         converted_at = NULL,
         updated_at = now()
       WHERE id = $1`,
      [leadId, input.status],
    )
    await client.query(
      `INSERT INTO lead_status_changes
         (lead_id, previous_status, new_status, changed_by, reason)
       VALUES ($1, $2::lead_status, $3::lead_status, $4, $5)`,
      [leadId, lead.status, input.status, request.auth!.userId, input.reason],
    )
    await client.query('COMMIT')
    void dispatchLeadStageMessages(leadId)
    response.json({
      lead: {
        id: leadId,
        status: input.status,
        allowedTransitions: nextStage.allowedTransitions,
        allowedCorrections: nextStage.allowedCorrections,
      },
    })
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}))
