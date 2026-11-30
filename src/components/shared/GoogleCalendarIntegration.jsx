import { useCallback, useEffect, useState } from 'react'
import Button from '../ui/Button'
import ConfirmDialog from '../ui/ConfirmDialog'
import { connectGoogleCalendar, disconnectGoogleCalendar, getCalendarStatus, getGoogleCalendars, retryGoogleCalendar, selectGoogleCalendar } from '../../services/googleCalendarService'
import './GoogleCalendarIntegration.css'

const statusLabels = { CONNECTED: 'Conectado', DISCONNECTED: 'Desconectado', ERROR: 'Erro' }

export default function GoogleCalendarIntegration({ refreshKey }) {
  const [state, setState] = useState(null)
  const [calendars, setCalendars] = useState([])
  const [selected, setSelected] = useState('primary')
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState(null)
  const [confirmDisconnect, setConfirmDisconnect] = useState(false)
  const load = useCallback(async () => {
    try {
      const data = await getCalendarStatus()
      setState(data)
      setSelected(data.calendarId || 'primary')
      if (data.configured && data.accountEmail) {
        const result = await getGoogleCalendars()
        setCalendars(result.calendars)
      } else setCalendars([])
    } catch (error) {
      setState((current) => ({ ...current, status: 'ERROR' }))
      setFeedback({ error: true, message: error.message })
    }
  }, [])

  useEffect(() => { void load() }, [load, refreshKey])
  useEffect(() => {
    const timer = setInterval(() => {
      void getCalendarStatus().then(setState).catch(() => setState((current) => ({ ...current, status: 'ERROR' })))
    }, 30_000)
    return () => clearInterval(timer)
  }, [])

  async function run(operation, message) {
    setBusy(true)
    setFeedback(null)
    try {
      if (operation) await operation()
      await load()
      if (message) setFeedback({ message })
    } catch (error) { setFeedback({ error: true, message: error.message }) }
    finally { setBusy(false) }
  }

  async function disconnect() {
    await run(async () => {
      const result = await disconnectGoogleCalendar()
      setConfirmDisconnect(false)
      setFeedback({ message: result.revocationFailed ? 'Sincronização interrompida. Revogue também o acesso nas permissões da sua Conta Google.' : 'Google Calendar desconectado.' })
    })
  }

  return (
    <aside className="admin-create calendar-integration" aria-labelledby="calendar-integration-title" aria-busy={busy}>
      <h2 id="calendar-integration-title">Google Calendar</h2>
      <p>Sincronize as aulas com o calendário do professor.</p>
      <p className={`calendar-integration__status calendar-integration__status--${(state?.status || 'DISCONNECTED').toLowerCase()}`} role="status">{state ? statusLabels[state.status] || 'Desconectado' : 'Carregando integração...'}</p>
      {state?.configured === false && <p>Configuração do Google Cloud pendente no servidor.</p>}
      {state?.accountEmail && <p className="calendar-integration__account">{state.accountEmail}</p>}
      {state?.status === 'ERROR' && <p>Não foi possível concluir a conexão ou a sincronização. As aulas continuam válidas. Tente novamente ou reconecte a conta do professor.</p>}
      {state?.configured && <p>{state.pending || 0} sincronizações pendentes. Tentativas automáticas continuam enquanto a conta estiver conectada.</p>}
      {feedback && <p className={`calendar-integration__feedback ${feedback.error ? 'form-error' : 'form-success'}`} role={feedback.error ? 'alert' : 'status'}>{feedback.message}</p>}
      {state?.configured && state.accountEmail && (
        <form onSubmit={(event) => { event.preventDefault(); void run(() => selectGoogleCalendar(selected), 'Calendário atualizado.') }}>
          <div className="form-field">
            <label htmlFor="google-calendar-selection">Calendário para novas reservas</label>
            <select disabled={busy || !calendars.length} id="google-calendar-selection" onChange={(event) => setSelected(event.target.value)} value={selected}>
              {!calendars.length && <option value={selected}>Carregando calendários...</option>}
              {calendars.map((calendar) => <option key={calendar.id} value={calendar.id}>{calendar.summary}{calendar.primary ? ' (principal)' : ''}</option>)}
            </select>
            <small>Aulas já sincronizadas permanecem no calendário original. Eventos são privados e não incluem contatos ou observações dos alunos.</small>
          </div>
          <Button disabled={busy || !calendars.length || selected === state.calendarId} type="submit">Salvar calendário</Button>
        </form>
      )}
      <div className="calendar-integration__actions">
        {state?.configured && (state.status !== 'CONNECTED') && <Button disabled={busy} onClick={() => void run(async () => { const result = await connectGoogleCalendar(); window.location.assign(result.authorizationUrl) })}>Conectar Google Calendar</Button>}
        {state?.configured && state.accountEmail && <Button disabled={busy} onClick={() => void run(retryGoogleCalendar)} variant="outline">Sincronizar pendentes</Button>}
        {state?.accountEmail && <Button disabled={busy} onClick={() => setConfirmDisconnect(true)} variant="outline">Desconectar</Button>}
        <Button disabled={busy} onClick={() => void run()} variant="outline">Atualizar integração</Button>
      </div>
      {confirmDisconnect && <ConfirmDialog busy={busy} confirmLabel="Desconectar" onCancel={() => setConfirmDisconnect(false)} onConfirm={() => void disconnect()} title="Desconectar Google Calendar?">
        <p>Novas sincronizações serão interrompidas e as credenciais serão removidas do servidor. Os eventos já existentes permanecerão no Google Calendar.</p>
      </ConfirmDialog>}
    </aside>
  )
}
