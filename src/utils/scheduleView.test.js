import assert from 'node:assert/strict'
import test from 'node:test'
import { formatScheduleMonth, scheduleMonthKey, shiftScheduleMonth } from './dateTime.js'
import { slotDisplayStatus, slotsInMonth, summarizeSlots } from './scheduleView.js'

test('monthly navigation crosses years and handles February', () => {
  assert.equal(shiftScheduleMonth('2026-12', 1), '2027-01')
  assert.equal(shiftScheduleMonth('2026-01', -1), '2025-12')
  assert.equal(shiftScheduleMonth('2028-01', 1), '2028-02')
  assert.equal(shiftScheduleMonth('2028-02', 1), '2028-03')
  assert.equal(formatScheduleMonth('2026-11'), 'novembro de 2026')
})

test('month boundaries follow São Paulo rather than UTC or the browser timezone', () => {
  assert.equal(scheduleMonthKey('2026-12-01T02:59:59Z'), '2026-11')
  assert.equal(scheduleMonthKey('2026-12-01T03:00:00Z'), '2026-12')
  const slots = [
    { id: 1, startsAt: '2026-12-01T02:59:59Z' },
    { id: 2, startsAt: '2026-12-01T03:00:00Z' },
  ]
  assert.deepEqual(slotsInMonth(slots, '2026-11').map((slot) => slot.id), [1])
  assert.deepEqual(slotsInMonth(slots, '2026-12').map((slot) => slot.id), [2])
  assert.deepEqual(slotsInMonth(slots, '2027-01'), [])
})

test('monthly counters reflect reservations, blocking and cancellation after refresh', () => {
  const slots = ['AVAILABLE', 'BOOKED', 'BLOCKED', 'COMPLETED'].map((status, id) => ({ id, status, startsAt: '2026-11-25T15:00:00Z' }))
  const otherMonth = { status: 'AVAILABLE', startsAt: '2026-12-25T15:00:00Z' }
  assert.deepEqual(summarizeSlots(slotsInMonth([...slots, otherMonth], '2026-11')), {
    AVAILABLE: 1, BOOKED: 1, BLOCKED: 1, COMPLETED: 1,
  })
  const cancelled = { ...slots[1], status: 'BLOCKED', booking: { cancellation: { reason: 'Cancelamento administrativo' } } }
  assert.equal(slotDisplayStatus(cancelled), 'CANCELLED')
  assert.deepEqual(summarizeSlots([slots[0], cancelled]), { AVAILABLE: 1, CANCELLED: 1 })
  assert.deepEqual(summarizeSlots([{ ...slots[0], status: 'BOOKED' }, cancelled]), { BOOKED: 1, CANCELLED: 1 })
  assert.deepEqual(summarizeSlots([{ ...slots[0], status: 'BLOCKED' }, cancelled]), { BLOCKED: 1, CANCELLED: 1 })
  assert.deepEqual(summarizeSlots([]), {})
})
