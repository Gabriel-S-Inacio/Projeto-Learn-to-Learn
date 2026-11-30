import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import Button from '../../components/ui/Button'
import ConfirmDialog from '../../components/ui/ConfirmDialog'
import StatePanel from '../../components/ui/StatePanel'
import { MonthNavigation, ScheduleLegend, ScheduleStatus, scheduleStatusLabels } from '../../components/shared/ScheduleControls'
import GoogleCalendarIntegration from '../../components/shared/GoogleCalendarIntegration'
import { useAuth } from '../../context/AuthContext'
import { cancelAdminBooking, createAdminSlot, createRegularLesson, getAdminSchedule, getConvertedStudents, updateAdminSlot } from '../../services/adminScheduleService'
import { formatScheduleDate, formatScheduleMonth, formatTime, scheduleMonthKey, toSaoPauloIso } from '../../utils/dateTime'
import { slotDisplayStatus, slotsInMonth, summarizeSlots } from '../../utils/scheduleView'
import './AdminSchedule.css'

const statusLabels = scheduleStatusLabels
const scheduleTabs = [
  { value: 'ALL', label: 'Todos' },
  { value: 'AVAILABLE', label: 'Livres' },
  { value: 'BOOKED', label: 'Reservados' },
]

const typeLabels = {
  TRIAL: 'Experimental',
  REGULAR: 'Regular',
}

const initialForm = {
  startsAt: '',
  durationMinutes: '60',
  status: 'AVAILABLE',
  notes: '',
}

const initialRegularForm = {
  studentId: '',
  startsAt: '',
  durationMinutes: '60',
  notes: '',
}

export default function AdminSchedule() {
  const { status: authStatus, user, signOut } = useAuth()
  const [schedule, setSchedule] = useState({ data: [], error: null, status: 'loading' })
  const [convertedStudents, setConvertedStudents] = useState({ data: [], error: null, status: 'loading' })
  const [form, setForm] = useState(initialForm)
  const [regularForm, setRegularForm] = useState(initialRegularForm)
  const [feedback, setFeedback] = useState(null)
  const [busyAction, setBusyAction] = useState(null)
  const [cancelDialog, setCancelDialog] = useState(null)
  const [cancellationReason, setCancellationReason] = useState('')
  const [month, setMonth] = useState(() => scheduleMonthKey())
  const [activeTab, setActiveTab] = useState('ALL')

  const loadSchedule = useCallback(async () => {
    if (authStatus !== 'authenticated' || user.role !== 'ADMIN') return
    setSchedule((current) => ({ ...current, error: null, status: 'loading' }))
    try {
      const data = await getAdminSchedule()
      setSchedule({ data, error: null, status: 'ready' })
    } catch (error) {
      setSchedule({ data: [], error, status: 'error' })
    }
  }, [authStatus, user])

  useEffect(() => { void loadSchedule() }, [loadSchedule])

  const loadConvertedStudents = useCallback(async () => {
    if (authStatus !== 'authenticated' || user.role !== 'ADMIN') return
    setConvertedStudents((current) => ({ ...current, error: null, status: 'loading' }))
    try {
      const data = await getConvertedStudents()
      setConvertedStudents({ data, error: null, status: 'ready' })
    } catch (error) {
      setConvertedStudents({ data: [], error, status: 'error' })
    }
  }, [authStatus, user])

  useEffect(() => { void loadConvertedStudents() }, [loadConvertedStudents])

  const monthSlots = useMemo(() => slotsInMonth(schedule.data, month), [schedule.data, month])
  const summary = useMemo(() => summarizeSlots(monthSlots), [monthSlots])
  const visibleSlots = useMemo(() => monthSlots.filter((slot) => activeTab === 'ALL' || slotDisplayStatus(slot) === activeTab), [monthSlots, activeTab])

  function handleTabKeyDown(event, index) {
    let nextIndex
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % scheduleTabs.length
    if (event.key === 'ArrowLeft') nextIndex = (index + scheduleTabs.length - 1) % scheduleTabs.length
    if (event.key === 'Home') nextIndex = 0
    if (event.key === 'End') nextIndex = scheduleTabs.length - 1
    if (nextIndex === undefined) return
    event.preventDefault()
    setActiveTab(scheduleTabs[nextIndex].value)
    event.currentTarget.parentElement.children[nextIndex].focus()
  }

  function updateField(event) {
    setForm((current) => ({ ...current, [event.target.name]: event.target.value }))
  }

  function updateRegularField(event) {
    setRegularForm((current) => ({ ...current, [event.target.name]: event.target.value }))
  }

  async function handleCreate(event) {
    event.preventDefault()
    setFeedback(null)
    setBusyAction('create')
    try {
      await createAdminSlot({
        startsAt: toSaoPauloIso(form.startsAt),
        durationMinutes: Number(form.durationMinutes),
        status: form.status,
        notes: form.notes.trim() || null,
      })
      setForm(initialForm)
      setFeedback({ tone: 'success', message: 'Horário criado e publicado na agenda.' })
      await loadSchedule()
    } catch (error) {
      setFeedback({ tone: 'error', message: error.message })
    } finally {
      setBusyAction(null)
    }
  }

  async function handleCreateRegular(event) {
    event.preventDefault()
    setFeedback(null)
    setBusyAction('create-regular')
    try {
      await createRegularLesson({
        studentId: Number(regularForm.studentId),
        startsAt: toSaoPauloIso(regularForm.startsAt),
        durationMinutes: Number(regularForm.durationMinutes),
        type: 'REGULAR',
        notes: regularForm.notes.trim() || null,
      })
      setRegularForm(initialRegularForm)
      setFeedback({ tone: 'success', message: 'Aula regular criada e atribuída ao aluno.' })
      await loadSchedule()
    } catch (error) {
      setFeedback({ tone: 'error', message: error.message })
    } finally {
      setBusyAction(null)
    }
  }

  async function changeStatus(slot, status) {
    setFeedback(null)
    setBusyAction(slot.id)
    try {
      await updateAdminSlot(slot.id, { status })
      setFeedback({ tone: 'success', message: `Horário atualizado para ${statusLabels[status].toLowerCase()}.` })
      await loadSchedule()
    } catch (error) {
      setFeedback({ tone: 'error', message: error.message })
    } finally {
      setBusyAction(null)
    }
  }

  function openCancellation(slot) {
    setFeedback(null)
    setCancellationReason('')
    setCancelDialog(slot)
  }

  async function confirmCancellation() {
    const reason = cancellationReason.trim()
    if (!cancelDialog?.booking || reason.length < 5) return
    setBusyAction(`cancel-${cancelDialog.booking.id}`)
    try {
      await cancelAdminBooking(cancelDialog.booking.id, reason)
      setFeedback({ tone: 'success', message: 'Reserva cancelada e notificação registrada.' })
      setCancelDialog(null)
      setCancellationReason('')
      await loadSchedule()
    } catch (error) {
      setFeedback({ tone: 'error', message: error.message })
    } finally {
      setBusyAction(null)
    }
  }

  return (
    <main className="admin-page">
      <header className="admin-header">
        <div>
          <Link className="admin-brand" to="/">Learn to Learn</Link>
          <nav className="admin-nav"><Link className="is-active" to="/admin/agenda">Agenda</Link><Link to="/admin/leads">Funil</Link><Link to="/admin/planos">Planos</Link><Link to="/admin/financeiro">Financeiro</Link><Link to="/minha-conta">Minha conta</Link></nav>
        </div>
        <div className="admin-header__account">
          <span>{user.name}</span>
          <button onClick={() => void signOut()} type="button">Sair</button>
        </div>
      </header>

      <div className="admin-shell">
        <section className="admin-intro">
          <div>
            <span className="admin-kicker">Painel do professor</span>
            <h1>Agenda de aulas</h1>
            <p>Publique novos horários e acompanhe reservas sem expor dados dos alunos na agenda pública.</p>
          </div>
          <div aria-label={`Resumo de ${formatScheduleMonth(month)}`} className="admin-summary" role="group">
            {Object.entries(statusLabels).map(([status, label]) => (
              <div key={status}><strong>{summary[status] || 0}</strong><span>{label}</span></div>
            ))}
          </div>
        </section>

        {feedback && <p className={`admin-feedback admin-feedback--${feedback.tone}`} role="status">{feedback.message}</p>}

        <section className="admin-layout">
          <div className="admin-create-column">
            <GoogleCalendarIntegration refreshKey={schedule.data} />
            <aside className="admin-create">
              <h2>Novo horário</h2>
              <p>Crie horários disponíveis para agendamento dos alunos.</p>
              <form onSubmit={handleCreate}>
              <div className="form-field">
                <label htmlFor="slot-start">Data e hora</label>
                <input id="slot-start" name="startsAt" onChange={updateField} required type="datetime-local" value={form.startsAt} />
              </div>
              <div className="form-field">
                <label htmlFor="slot-duration">Duração</label>
                <select id="slot-duration" name="durationMinutes" onChange={updateField} value={form.durationMinutes}>
                  <option value="30">30 minutos</option>
                  <option value="45">45 minutos</option>
                  <option value="60">60 minutos</option>
                </select>
              </div>
              <div className="form-field">
                <label htmlFor="slot-status">Estado inicial</label>
                <select id="slot-status" name="status" onChange={updateField} value={form.status}>
                  <option value="AVAILABLE">Disponível</option>
                  <option value="BLOCKED">Bloqueado</option>
                </select>
              </div>
              <div className="form-field">
                <label htmlFor="slot-notes">Observações (opcional)</label>
                <textarea id="slot-notes" maxLength="2000" name="notes" onChange={updateField} value={form.notes} />
              </div>
                <Button disabled={busyAction !== null} type="submit">{busyAction === 'create' ? 'Criando...' : 'Criar horário'}</Button>
              </form>
            </aside>

            <aside className="admin-create">
              <h2>Nova aula regular</h2>
              <p>Atribua diretamente a um aluno convertido.</p>
              <form onSubmit={handleCreateRegular}>
              <div className="form-field">
                <label htmlFor="regular-student">Aluno convertido</label>
                <select id="regular-student" name="studentId" onChange={updateRegularField} required value={regularForm.studentId}>
                  <option value="">Selecione um aluno</option>
                  {convertedStudents.data.map((student) => <option key={student.id} value={student.id}>{student.name} · {student.email}</option>)}
                </select>
                {convertedStudents.status === 'ready' && !convertedStudents.data.length && <small>Nenhum aluno convertido disponível.</small>}
                {convertedStudents.status === 'error' && <small>Não foi possível carregar os alunos convertidos.</small>}
              </div>
              <div className="form-field">
                <label htmlFor="regular-start">Data e hora</label>
                <input id="regular-start" name="startsAt" onChange={updateRegularField} required type="datetime-local" value={regularForm.startsAt} />
              </div>
              <div className="form-field">
                <label htmlFor="regular-duration">Duração</label>
                <select id="regular-duration" name="durationMinutes" onChange={updateRegularField} value={regularForm.durationMinutes}>
                  <option value="30">30 minutos</option>
                  <option value="45">45 minutos</option>
                  <option value="60">60 minutos</option>
                </select>
              </div>
              <div className="form-field">
                <label htmlFor="regular-notes">Observação (opcional)</label>
                <textarea id="regular-notes" maxLength="2000" name="notes" onChange={updateRegularField} value={regularForm.notes} />
              </div>
                <Button disabled={busyAction !== null || convertedStudents.status !== 'ready' || !convertedStudents.data.length} type="submit">{busyAction === 'create-regular' ? 'Criando...' : 'Criar aula regular'}</Button>
              </form>
            </aside>
          </div>

          <section className="admin-schedule" aria-labelledby="admin-schedule-title">
            <div className="admin-schedule__heading">
              <div><h2 id="admin-schedule-title">Horários</h2><p>{monthSlots.length} registros em {formatScheduleMonth(month)}</p></div>
              <Button disabled={schedule.status === 'loading'} onClick={() => void loadSchedule()} type="button" variant="outline">Atualizar</Button>
            </div>

            <MonthNavigation month={month} onChange={setMonth} />
            <ScheduleLegend />
            <div aria-label="Filtrar horários do mês" className="admin-schedule-tabs" role="tablist">
              {scheduleTabs.map((tab, index) => (
                <button aria-controls="admin-schedule-results" aria-selected={activeTab === tab.value} id={`schedule-tab-${tab.value}`} key={tab.value} onClick={() => setActiveTab(tab.value)} onKeyDown={(event) => handleTabKeyDown(event, index)} role="tab" tabIndex={activeTab === tab.value ? 0 : -1} type="button">
                  {tab.label} <span>{tab.value === 'ALL' ? monthSlots.length : summary[tab.value] || 0}</span>
                </button>
              ))}
            </div>
            <div aria-busy={schedule.status === 'loading'} aria-labelledby={`schedule-tab-${activeTab}`} id="admin-schedule-results" role="tabpanel" tabIndex={0}>
            <p className="admin-schedule__count" role="status">{visibleSlots.length} horários nesta aba em {formatScheduleMonth(month)}.</p>

            {schedule.status === 'loading' && <StatePanel title="Carregando agenda..."><span className="schedule-spinner" /></StatePanel>}
            {schedule.status === 'error' && <StatePanel title="Não foi possível carregar a agenda." tone="error"><p>{schedule.error?.message}</p><Button onClick={() => void loadSchedule()} type="button">Tentar novamente</Button></StatePanel>}
            {schedule.status === 'ready' && !visibleSlots.length && <StatePanel title={monthSlots.length ? 'Nenhum horário nesta aba.' : 'Nenhum horário neste mês.'} tone="dashed"><p>{monthSlots.length ? 'Escolha outra aba ou navegue para outro mês.' : `Não há horários em ${formatScheduleMonth(month)}. Use o formulário para criar um horário ou consulte outro mês.`}</p></StatePanel>}
            {schedule.status === 'ready' && visibleSlots.length > 0 && (
              <div className="admin-slot-list">
                {visibleSlots.map((slot) => (
                  <article className="admin-slot" key={slot.id}>
                    <div className="admin-slot__time">
                      <strong>{formatScheduleDate(slot.startsAt)}</strong>
                      <span>{formatTime(slot.startsAt)} · {slot.durationMinutes} minutos</span>
                    </div>
                    <div className="admin-slot__badges">
                      {slot.booking && slot.type && <span className={`admin-type admin-type--${slot.type.toLowerCase()}`}>{typeLabels[slot.type]}</span>}
                      <ScheduleStatus status={slotDisplayStatus(slot)} />
                    </div>
                    <div className="admin-slot__details">
                      {slot.booking ? (
                        <>
                          <strong>{slot.booking.student.name}</strong>
                          <span>{slot.booking.student.email} · {slot.booking.student.phone}</span>
                          {slot.booking.cancellation && <span>Cancelado por {slot.booking.cancellation.cancelledBy}: {slot.booking.cancellation.reason}</span>}
                        </>
                      ) : <span>{slot.notes || 'Sem observações.'}</span>}
                    </div>
                    <div className="admin-slot__actions">
                      {slot.status === 'AVAILABLE' && <Button disabled={busyAction !== null} onClick={() => void changeStatus(slot, 'BLOCKED')} type="button" variant="outline">Bloquear</Button>}
                      {slot.status === 'BLOCKED' && !slot.booking?.cancellation && <Button disabled={busyAction !== null} onClick={() => void changeStatus(slot, 'AVAILABLE')} type="button">Liberar</Button>}
                      {slot.status === 'BOOKED' && (
                        <>
                          <Button disabled={busyAction !== null} onClick={() => void changeStatus(slot, 'COMPLETED')} type="button">Concluir aula</Button>
                          <Button disabled={busyAction !== null} onClick={() => openCancellation(slot)} type="button" variant="outline">Cancelar reserva</Button>
                        </>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            )}
            </div>
          </section>
        </section>
      </div>

      {cancelDialog && (
        <ConfirmDialog
          busy={busyAction === `cancel-${cancelDialog.booking.id}`}
          confirmDisabled={cancellationReason.trim().length < 5}
          confirmLabel="Cancelar reserva"
          onCancel={() => { setCancelDialog(null); setCancellationReason('') }}
          onConfirm={() => void confirmCancellation()}
          title="Cancelar reserva administrativamente"
        >
          <p>Informe o motivo do cancelamento. Ele ficará registrado e será enviado ao aluno.</p>
          <div className="form-field">
            <label htmlFor="cancellation-reason">Motivo</label>
            <textarea
              autoFocus
              id="cancellation-reason"
              maxLength="500"
              minLength="5"
              onChange={(event) => setCancellationReason(event.target.value)}
              required
              value={cancellationReason}
            />
          </div>
        </ConfirmDialog>
      )}
    </main>
  )
}
