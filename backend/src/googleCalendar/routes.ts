import { Router } from 'express'
import { z } from 'zod'
import { hashSessionToken, SESSION_COOKIE } from '../auth/session.js'
import { config } from '../config.js'
import { AppError, asyncHandler } from '../http/errors.js'
import { availableCalendars, beginCalendarOAuth, calendarStatus, disconnectCalendar, finishCalendarOAuth, retryCalendarSync, selectCalendar } from './service.js'

// Mounted exclusively behind the existing authenticate + authorize('ADMIN') chain.
export const googleCalendarRouter = Router()
googleCalendarRouter.use((request, response, next) => {
  response.setHeader('Cache-Control', 'no-store')
  response.setHeader('Referrer-Policy', 'no-referrer')
  if (request.method !== 'GET' && request.headers.origin && request.headers.origin !== new URL(config.FRONTEND_ORIGIN).origin) return next(new AppError(403, 'FORBIDDEN', 'Origem não autorizada.'))
  next()
})
googleCalendarRouter.get('/status', asyncHandler(async (_request, response) => { response.json(await calendarStatus()) }))
googleCalendarRouter.post('/connect', asyncHandler(async (request, response) => {
  const authorizationUrl = await beginCalendarOAuth(request.auth!.userId, hashSessionToken(request.cookies[SESSION_COOKIE]))
  response.json({ authorizationUrl })
}))
googleCalendarRouter.get('/callback', asyncHandler(async (request, response) => {
  const { state, code, error } = z.object({ state: z.string().min(1).max(256), code: z.string().min(1).max(4096).optional(), error: z.string().max(256).optional() }).parse(request.query)
  const connected = await finishCalendarOAuth(request.auth!.userId, hashSessionToken(request.cookies[SESSION_COOKIE]), state, error ? undefined : code)
  response.redirect(303, `${config.FRONTEND_ORIGIN.replace(/\/$/, '')}/admin/agenda?calendar=${connected ? 'connected' : 'error'}`)
}))
googleCalendarRouter.get('/calendars', asyncHandler(async (_request, response) => { response.json({ calendars: await availableCalendars() }) }))
googleCalendarRouter.patch('/calendar', asyncHandler(async (request, response) => {
  const input = z.object({ calendarId: z.string().min(1).max(1024) }).strict().parse(request.body)
  await selectCalendar(request.auth!.userId, input.calendarId)
  response.json(await calendarStatus())
}))
googleCalendarRouter.post('/disconnect', asyncHandler(async (request, response) => { response.json(await disconnectCalendar(request.auth!.userId)) }))
googleCalendarRouter.post('/sync', asyncHandler(async (_request, response) => { await retryCalendarSync(); response.json(await calendarStatus()) }))
