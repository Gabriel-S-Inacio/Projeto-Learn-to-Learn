import { Router } from 'express'
import { z } from 'zod'
import { asyncHandler } from '../http/errors.js'
import { createRateLimit } from '../security/rateLimit.js'
import { unsubscribeLead } from './automations.js'

export const leadMessageRouter = Router()
leadMessageRouter.post('/unsubscribe', createRateLimit({windowMs:60_000,max:30,code:'UNSUBSCRIBE_RATE_LIMITED',message:'Muitas solicitações. Tente novamente em instantes.'}), asyncHandler(async (request,response) => {
  const input=z.object({leadId:z.number().int().positive(),token:z.string().regex(/^[A-Za-z0-9_-]{43}$/)}).strict().parse(request.body)
  await unsubscribeLead(input.leadId,input.token)
  response.setHeader('Cache-Control','no-store')
  response.json({message:'Descadastro concluído. Você deixará de receber mensagens automáticas do funil.'})
}))
