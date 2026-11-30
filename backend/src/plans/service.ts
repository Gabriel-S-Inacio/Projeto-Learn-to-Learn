import { pool } from '../db/client.js'
import { AppError } from '../http/errors.js'

export type Plan = { id:number; name:string; kind:'SINGLE'|'TERM'; periodMonths:number|null; lessonsPerWeek:number|null; hoursPerWeek:number|null; maxLessonMinutes:number; priceCents:number|null; active:boolean }
export type PlanInput = Omit<Plan,'id'>
export const planProjection = `id,name,kind,period_months AS "periodMonths",lessons_per_week AS "lessonsPerWeek",
  hours_per_week::float AS "hoursPerWeek",max_lesson_minutes AS "maxLessonMinutes",price_cents AS "priceCents",active`

export async function listPlans(publicOnly=false) {
  return (await pool.query<Plan>(`SELECT ${planProjection} FROM plans ${publicOnly?'WHERE active':''} ORDER BY CASE WHEN kind='SINGLE' THEN 0 ELSE period_months END,id`)).rows
}

export async function savePlan(adminId:number,input:PlanInput,id?:number) {
  const client=await pool.connect()
  try {
    await client.query('BEGIN')
    const previous=id ? (await client.query<Plan>(`SELECT ${planProjection} FROM plans WHERE id=$1 FOR UPDATE`,[id])).rows[0] : null
    if(id&&!previous) throw new AppError(404,'PLAN_NOT_FOUND','Plano não encontrado.')
    const values=[input.name,input.kind,input.periodMonths,input.lessonsPerWeek,input.hoursPerWeek,input.maxLessonMinutes,input.priceCents,input.active]
    const result=await client.query<Plan>(id
      ? `UPDATE plans SET name=$1,kind=$2,period_months=$3,lessons_per_week=$4,hours_per_week=$5,max_lesson_minutes=$6,price_cents=$7,active=$8,updated_at=now() WHERE id=$9 RETURNING ${planProjection}`
      : `INSERT INTO plans(name,kind,period_months,lessons_per_week,hours_per_week,max_lesson_minutes,price_cents,active) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING ${planProjection}`,id?[...values,id]:values)
    const plan=result.rows[0]!
    await client.query('INSERT INTO plan_audit(plan_id,admin_id,previous_data,new_data) VALUES($1,$2,$3,$4)',[plan.id,adminId,previous,plan])
    await client.query('COMMIT');return plan
  }catch(error){await client.query('ROLLBACK');throw error}finally{client.release()}
}

export async function selectLeadPlan(adminId:number,leadId:number,planId:number|null,assignToStudent:boolean) {
  const client=await pool.connect()
  try {
    await client.query('BEGIN')
    const result=await client.query<{selected_plan_id:number|null;converted_user_id:number|null;enrolled:boolean;role:string|null}>(
      `SELECT l.selected_plan_id,l.converted_user_id,s.enrolled,u.role FROM leads l JOIN lead_stages s ON s.code=l.status
       LEFT JOIN users u ON u.id=l.converted_user_id WHERE l.id=$1 FOR UPDATE OF l`,[leadId])
    const lead=result.rows[0]
    if(!lead) throw new AppError(404,'LEAD_NOT_FOUND','Contato não encontrado.')
    const plan=planId ? (await client.query<Plan>(`SELECT ${planProjection} FROM plans WHERE id=$1 FOR SHARE`,[planId])).rows[0] : null
    if(planId&&(!plan||!plan.active)) throw new AppError(409,'PLAN_UNAVAILABLE','Selecione um plano ativo.')
    if(assignToStudent&&(!plan||!lead.enrolled||lead.role!=='STUDENT')) throw new AppError(409,'ENROLLED_STUDENT_REQUIRED','O vínculo exige plano ativo e conta de aluno matriculado.')
    await client.query('UPDATE leads SET selected_plan_id=$2,updated_at=now() WHERE id=$1',[leadId,planId])
    let assigned=false
    if(assignToStudent) {
      const changed=await client.query(`INSERT INTO student_plans(user_id,plan_id,snapshot,assigned_by) VALUES($1,$2,$3,$4)
        ON CONFLICT(user_id) DO UPDATE SET plan_id=EXCLUDED.plan_id,snapshot=EXCLUDED.snapshot,assigned_by=EXCLUDED.assigned_by,assigned_at=now()
        WHERE (student_plans.plan_id,student_plans.snapshot) IS DISTINCT FROM (EXCLUDED.plan_id,EXCLUDED.snapshot) RETURNING user_id`,[lead.converted_user_id,planId,plan,adminId])
      assigned=Boolean(changed.rowCount)
    }
    if(lead.selected_plan_id!==planId||assigned) await client.query(`INSERT INTO lead_plan_history(lead_id,previous_plan_id,new_plan_id,plan_name,assigned_to_student,admin_id) VALUES($1,$2,$3,$4,$5,$6)`,[leadId,lead.selected_plan_id,planId,plan?.name??null,assignToStudent,adminId])
    await client.query('COMMIT')
  }catch(error){await client.query('ROLLBACK');throw error}finally{client.release()}
}

export async function ownPlan(userId:number) {
  const result=await pool.query<{snapshot:Plan;assigned_at:Date}>('SELECT snapshot,assigned_at FROM student_plans WHERE user_id=$1',[userId])
  const row=result.rows[0]
  return row ? {plan:row.snapshot,assignedAt:row.assigned_at.toISOString()} : null
}
