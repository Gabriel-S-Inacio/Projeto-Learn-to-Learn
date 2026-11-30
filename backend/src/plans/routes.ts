import { Router } from 'express'
import { z } from 'zod'
import { authenticate } from '../auth/middleware.js'
import { asyncHandler } from '../http/errors.js'
import { listPlans, ownPlan, savePlan, selectLeadPlan } from './service.js'

const planSchema=z.object({
  name:z.string().trim().min(2).max(120),kind:z.enum(['SINGLE','TERM']),
  periodMonths:z.union([z.literal(3),z.literal(6),z.literal(12)]).nullable(),
  lessonsPerWeek:z.number().int().min(1).max(100).nullable(),
  hoursPerWeek:z.number().positive().max(168).multipleOf(0.01).nullable(),
  maxLessonMinutes:z.number().int().min(30).max(60),
  priceCents:z.number().int().min(0).max(2147483647).nullable(),active:z.boolean(),
}).strict().superRefine((input,ctx)=>{
  if(input.kind==='SINGLE'&&(input.periodMonths!==null||input.lessonsPerWeek!==null||input.hoursPerWeek!==null)) ctx.addIssue({code:'custom',message:'Aula avulsa não tem contrato nem limite semanal.',path:['kind']})
  if(input.kind==='TERM'&&input.periodMonths===null) ctx.addIssue({code:'custom',message:'Informe a periodicidade do plano.',path:['periodMonths']})
})
const id=z.coerce.number().int().positive()
export const plansRouter=Router()
plansRouter.get('/',asyncHandler(async(_request,response)=>{response.json({plans:await listPlans(true)})}))
export const ownPlanRouter=Router()
ownPlanRouter.get('/',authenticate,asyncHandler(async(request,response)=>{
  response.setHeader('Cache-Control','no-store');response.json({assignment:await ownPlan(request.auth!.userId)})
}))
// Mounted behind the existing ADMIN middleware; authorization is not duplicated.
export const adminPlansRouter=Router()
adminPlansRouter.get('/',asyncHandler(async(_request,response)=>{response.json({plans:await listPlans()})}))
adminPlansRouter.post('/',asyncHandler(async(request,response)=>{response.status(201).json({plan:await savePlan(request.auth!.userId,planSchema.parse(request.body))})}))
adminPlansRouter.patch('/:id',asyncHandler(async(request,response)=>{response.json({plan:await savePlan(request.auth!.userId,planSchema.parse(request.body),id.parse(request.params.id))})}))
export const leadPlanRouter=Router()
leadPlanRouter.patch('/:id/plan',asyncHandler(async(request,response)=>{
  const input=z.object({planId:z.number().int().positive().nullable(),assignToStudent:z.boolean().default(false)}).strict().parse(request.body)
  await selectLeadPlan(request.auth!.userId,id.parse(request.params.id),input.planId,input.assignToStudent)
  response.json({message:'Plano registrado.'})
}))
