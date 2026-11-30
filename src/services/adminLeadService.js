import { apiRequest } from './apiClient'

export async function getLeadStages() {
  return (await apiRequest('/admin/leads/stages')).stages
}

export function getLeadHistory(leadId, beforeId) {
  const params = new URLSearchParams({ limit: '20' })
  if (beforeId) params.set('beforeId', beforeId)
  return apiRequest(`/admin/leads/${leadId}/history?${params}`)
}

function queryString(filters) {
  const params = new URLSearchParams()
  Object.entries(filters).forEach(([key, value]) => { if (value) params.set(key, value) })
  return params.toString()
}

export async function getAdminLeads(filters = {}) {
  const response = await apiRequest(`/admin/leads?${queryString(filters)}`)
  return response.leads
}

export function getLeadMetrics(filters = {}) {
  return apiRequest(`/admin/leads/metrics?${queryString(filters)}`)
}

export function updateLeadStatus(leadId, status) {
  return apiRequest(`/admin/leads/${leadId}/status`, { method: 'PATCH', body: JSON.stringify({ status }) })
}

export function reopenLead(leadId, status, reason) {
  return apiRequest(`/admin/leads/${leadId}/reopen`, {
    method: 'PATCH',
    body: JSON.stringify({ status, reason }),
  })
}

export function getLeadPage(filters = {}) {
  return apiRequest(`/admin/leads?${queryString(filters)}`)
}
export function getStageAutomations() { return apiRequest('/admin/leads/automations') }
export function saveStageAutomation(stage, input) {
  return apiRequest(`/admin/leads/automations/${stage}`, {method:'PATCH',body:JSON.stringify(input)})
}
export function saveLeadConsent(id, consent, reason) {
  return apiRequest(`/admin/leads/${id}/consent`, {method:'PATCH',body:JSON.stringify({consent,reason})})
}
