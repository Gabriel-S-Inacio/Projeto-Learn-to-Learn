import { scheduleMonthKey } from './dateTime.js'

export function slotsInMonth(slots, month) {
  return slots.filter((slot) => scheduleMonthKey(slot.startsAt) === month)
}

export function slotDisplayStatus(slot) {
  return slot.booking?.cancellation ? 'CANCELLED' : slot.status
}

export function summarizeSlots(slots) {
  return slots.reduce((totals, slot) => {
    const status = slotDisplayStatus(slot)
    totals[status] = (totals[status] || 0) + 1
    return totals
  }, {})
}
