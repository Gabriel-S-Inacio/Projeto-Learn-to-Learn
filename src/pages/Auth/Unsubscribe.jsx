import { useState } from 'react'
import Button from '../../components/ui/Button'
import StatePanel from '../../components/ui/StatePanel'
import { apiRequest } from '../../services/apiClient'

export default function Unsubscribe() {
  const [state, setState] = useState({ busy: false, done: false, error: '' })
  async function unsubscribe() {
    setState({ busy: true, done: false, error: '' })
    try {
      const params = new URLSearchParams(window.location.hash.slice(1))
      await apiRequest('/lead-messages/unsubscribe', { method: 'POST', body: JSON.stringify({ leadId: Number(params.get('lead')), token: params.get('token') || '' }) })
      window.history.replaceState(null, '', window.location.pathname)
      setState({ busy: false, done: true, error: '' })
    } catch (error) { setState({ busy: false, done: false, error: error.message }) }
  }
  return <main className="admin-shell"><StatePanel title={state.done ? 'Descadastro concluído' : 'Preferências de comunicação'}>
    <p>{state.done ? 'Você deixará de receber mensagens automáticas do funil.' : 'Confirme para deixar de receber mensagens comerciais. Sua conta e suas aulas serão preservadas.'}</p>
    {state.error && <p role="alert">{state.error}</p>}
    {!state.done && <Button disabled={state.busy} onClick={() => void unsubscribe()}>{state.busy ? 'Aguarde...' : 'Confirmar descadastro'}</Button>}
  </StatePanel></main>
}
