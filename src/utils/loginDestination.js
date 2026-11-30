const studentDestinations = new Set(['/minhas-aulas', '/minha-conta', '/agendar'])

export function loginDestination(role, search = '') {
  if (role === 'ADMIN') return '/admin/agenda'
  const params = new URLSearchParams(search)
  const redirect = params.get('redirect')
  if (!studentDestinations.has(redirect)) return '/minhas-aulas'
  const slotId = params.get('slotId')
  return redirect === '/agendar' && slotId ? `${redirect}?slotId=${encodeURIComponent(slotId)}` : redirect
}
