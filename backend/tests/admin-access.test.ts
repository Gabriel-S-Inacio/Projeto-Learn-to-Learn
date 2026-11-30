import express from 'express'
import cookieParser from 'cookie-parser'
import request from 'supertest'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The real authentication/authorization middleware runs; session storage is isolated.
vi.mock('../src/auth/session.js', () => ({ SESSION_COOKIE: 'ltl_session', findSessionUser: vi.fn() }))
import { findSessionUser } from '../src/auth/session.js'
import { authenticate, authorize } from '../src/auth/middleware.js'
import { errorHandler } from '../src/http/errors.js'

const app = express()
app.use(cookieParser())
app.use('/api/admin', authenticate, authorize('ADMIN'))
app.all('/api/admin/*path', (_request, response) => response.json({ allowed: true }))
app.use(errorHandler)

beforeEach(() => vi.resetAllMocks())

describe('administrative permissions without a database or persistent sessions', () => {
  for (const path of ['/schedule', '/leads', '/students/converted', '/bookings/1/cancel']) {
    it(`rejects anonymous access to ${path}`, async () => {
      const response = await request(app).get(`/api/admin${path}`)
      expect(response.status).toBe(401)
      expect(vi.mocked(findSessionUser)).not.toHaveBeenCalled()
    })
  }

  it('rejects an expired or invalid session', async () => {
    vi.mocked(findSessionUser).mockResolvedValue(null)
    expect((await request(app).get('/api/admin/schedule').set('Cookie', 'ltl_session=expired-test')).status).toBe(401)
  })

  for (const method of ['get', 'post', 'patch', 'delete'] as const) {
    it(`rejects STUDENT access via ${method.toUpperCase()}`, async () => {
      vi.mocked(findSessionUser).mockResolvedValue({ userId: 1, role: 'STUDENT' })
      const response = await request(app)[method]('/api/admin/schedule').set('Cookie', 'ltl_session=student-test')
      expect(response.status).toBe(403)
      expect(response.body.error.code).toBe('FORBIDDEN')
    })
  }

  it('allows a valid ADMIN session', async () => {
    vi.mocked(findSessionUser).mockResolvedValue({ userId: 2, role: 'ADMIN' })
    const response = await request(app).get('/api/admin/schedule').set('Cookie', 'ltl_session=admin-test')
    expect(response.status).toBe(200)
    expect(response.body.allowed).toBe(true)
  })
})
