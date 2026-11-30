import { apiRequest } from './apiClient'

export async function getPlans(administrative = false) {
  return (await apiRequest(administrative ? '/admin/plans' : '/plans')).plans
}
export function savePlan(input, id) {
  return apiRequest(id ? `/admin/plans/${id}` : '/admin/plans', {method:id ? 'PATCH' : 'POST',body:JSON.stringify(input)})
}
export function selectLeadPlan(id, planId, assignToStudent = false) {
  return apiRequest(`/admin/leads/${id}/plan`, {method:'PATCH',body:JSON.stringify({planId,assignToStudent})})
}
export function getOwnPlan() { return apiRequest('/account/plan') }
