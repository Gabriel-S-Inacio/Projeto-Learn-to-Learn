import { Router } from 'express'
import { z } from 'zod'
import { authenticate, authorize } from '../auth/middleware.js'
import { asyncHandler } from '../http/errors.js'
import { billingStudents, createInvoice, getBillingSettings, isBillingBlocked, listInvoices, payInvoice, processBilling, saveBillingSettings } from './service.js'

const id=z.coerce.number().int().positive()
const page=z.object({beforeId:id.optional()})
const settingsSchema=z.object({enabled:z.boolean(),pixKey:z.string().trim().min(1).max(200).nullable(),followupIntervalDays:z.number().int().min(1).max(30).nullable()}).strict().superRefine((value,ctx)=>{
  if(value.enabled&&(!value.pixKey||!value.followupIntervalDays)) ctx.addIssue({code:'custom',path:['enabled'],message:'Informe a chave PIX e o intervalo das tentativas antes de ativar.'})
})
export const billingRouter=Router()
billingRouter.use(authenticate,authorize('STUDENT'))
billingRouter.get('/me',asyncHandler(async(request,response)=>{
  const query=page.parse(request.query),userId=request.auth!.userId
  const result=await listInvoices(userId,query.beforeId)
  response.setHeader('Cache-Control','no-store')
  response.json({...result,blocked:await isBillingBlocked(userId),pixKey:result.invoices.some(invoice=>!invoice.paidAt)?(await getBillingSettings()).pixKey:null})
}))
// Mounted behind the application's existing ADMIN authorization.
export const adminBillingRouter=Router()
adminBillingRouter.use((_request,response,next)=>{response.setHeader('Cache-Control','no-store');next()})
adminBillingRouter.get('/settings',asyncHandler(async(_request,response)=>{response.json({settings:await getBillingSettings()})}))
adminBillingRouter.patch('/settings',asyncHandler(async(request,response)=>{
  await saveBillingSettings(request.auth!.userId,settingsSchema.parse(request.body));response.json({settings:await getBillingSettings()})
}))
adminBillingRouter.get('/students',asyncHandler(async(_request,response)=>{response.json({students:await billingStudents()})}))
adminBillingRouter.get('/invoices',asyncHandler(async(request,response)=>{
  const query=page.extend({userId:id.optional()}).parse(request.query)
  response.json(await listInvoices(query.userId,query.beforeId))
}))
adminBillingRouter.post('/invoices',asyncHandler(async(request,response)=>{
  const input=z.object({userId:z.number().int().positive(),dueDate:z.iso.date().refine(value=>!value.startsWith('0000-')),amountCents:z.number().int().positive().max(2147483647)}).strict().parse(request.body)
  response.status(201).json({invoiceId:await createInvoice(request.auth!.userId,input)})
}))
adminBillingRouter.post('/invoices/:id/pay',asyncHandler(async(request,response)=>{
  const input=z.object({note:z.string().trim().min(5).max(500)}).strict().parse(request.body)
  await payInvoice(request.auth!.userId,id.parse(request.params.id),input.note);response.json({message:'Pagamento registrado.'})
}))
adminBillingRouter.post('/process',asyncHandler(async(_request,response)=>{await processBilling();response.json({message:'Rotina processada conforme a configuração e as datas de vencimento.'})}))
