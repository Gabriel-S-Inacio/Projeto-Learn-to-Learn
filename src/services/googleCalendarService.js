import { apiRequest } from './apiClient'

const path = '/admin/google-calendar'
export const getCalendarStatus = () => apiRequest(`${path}/status`)
export const getGoogleCalendars = () => apiRequest(`${path}/calendars`)
export const connectGoogleCalendar = () => apiRequest(`${path}/connect`, { method: 'POST' })
export const disconnectGoogleCalendar = () => apiRequest(`${path}/disconnect`, { method: 'POST' })
export const retryGoogleCalendar = () => apiRequest(`${path}/sync`, { method: 'POST' })
export const selectGoogleCalendar = (calendarId) => apiRequest(`${path}/calendar`, { method: 'PATCH', body: JSON.stringify({ calendarId }) })
