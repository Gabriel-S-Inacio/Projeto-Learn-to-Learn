import { apiRequest } from './apiClient'
import { getTrackingContext } from './attribution'

export function createLead(input) {
  return apiRequest('/leads', {
    method: 'POST',
    body: JSON.stringify({ ...input, planId: input.planId ? Number(input.planId) : undefined, source: 'FORM', ...getTrackingContext() }),
  })
}
