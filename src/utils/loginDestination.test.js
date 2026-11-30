import assert from 'node:assert/strict'
import test from 'node:test'
import { loginDestination } from './loginDestination.js'

test('login sends each role to its own area', () => {
  assert.equal(loginDestination('STUDENT'), '/minhas-aulas')
  assert.equal(loginDestination('ADMIN'), '/admin/agenda')
  assert.equal(loginDestination('ADMIN', '?redirect=/minhas-aulas'), '/admin/agenda')
})

test('students cannot use the login redirect to enter administrative routes or external URLs', () => {
  for (const target of ['/admin/agenda', '/admin/leads', '/admin/login', '//example.test', '/\\example.test', 'https://example.test', '/agendar/../admin/agenda', '/%61dmin/agenda', '/login', '/cadastro']) {
    assert.equal(loginDestination('STUDENT', new URLSearchParams({ redirect: target }).toString()), '/minhas-aulas', target)
  }
})

test('student booking and account return paths are preserved without redirect injection', () => {
  assert.equal(loginDestination('STUDENT', '?redirect=/agendar&slotId=42'), '/agendar?slotId=42')
  assert.equal(loginDestination('STUDENT', '?redirect=/minha-conta'), '/minha-conta')
  assert.equal(loginDestination('STUDENT', '?redirect=/minhas-aulas&slotId=42'), '/minhas-aulas')
  assert.equal(loginDestination('STUDENT', '?redirect=/agendar&slotId=42%26redirect%3D%2Fadmin'), '/agendar?slotId=42%26redirect%3D%2Fadmin')
})
