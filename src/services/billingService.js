import { apiRequest } from './apiClient'
export const getBillingSettings=()=>apiRequest('/admin/billing/settings')
export const getBillingStudents=()=>apiRequest('/admin/billing/students')
export const getOwnBilling=beforeId=>apiRequest(`/billing/me${beforeId?`?beforeId=${beforeId}`:''}`)
export function getInvoices(userId='',beforeId='') {
  const params=new URLSearchParams()
  if(userId)params.set('userId',userId)
  if(beforeId)params.set('beforeId',beforeId)
  return apiRequest(`/admin/billing/invoices?${params}`)
}
export const saveBillingSettings=input=>apiRequest('/admin/billing/settings',{method:'PATCH',body:JSON.stringify(input)})
export const createInvoice=input=>apiRequest('/admin/billing/invoices',{method:'POST',body:JSON.stringify(input)})
export const payInvoice=(id,note)=>apiRequest(`/admin/billing/invoices/${id}/pay`,{method:'POST',body:JSON.stringify({note})})
export const processBilling=()=>apiRequest('/admin/billing/process',{method:'POST'})
