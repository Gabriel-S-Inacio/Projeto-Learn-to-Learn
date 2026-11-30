import Button from '../ui/Button'
import { formatScheduleMonth, shiftScheduleMonth } from '../../utils/dateTime'
import './ScheduleControls.css'

export const scheduleStatusLabels = {
  AVAILABLE: 'Disponível',
  BOOKED: 'Reservado',
  BLOCKED: 'Bloqueado',
  COMPLETED: 'Concluído',
  CANCELLED: 'Cancelado',
}

export function MonthNavigation({ month, onChange }) {
  return (
    <nav aria-label="Navegação mensal da agenda" className="schedule-month">
      <Button aria-label="Mês anterior" onClick={() => onChange(shiftScheduleMonth(month, -1))} variant="outline">← Anterior</Button>
      <strong aria-live="polite" aria-atomic="true">{formatScheduleMonth(month)}</strong>
      <Button aria-label="Próximo mês" onClick={() => onChange(shiftScheduleMonth(month, 1))} variant="outline">Próximo →</Button>
    </nav>
  )
}

export function ScheduleStatus({ status }) {
  return <span className={`schedule-status schedule-status--${status.toLowerCase()}`}>{scheduleStatusLabels[status]}</span>
}

export function ScheduleLegend({ publicOnly = false }) {
  return (
    <div className="schedule-legend" role="group" aria-label="Legenda dos estados dos horários">
      <strong>Legenda:</strong>
      {Object.keys(scheduleStatusLabels).filter((status) => !publicOnly || status === 'AVAILABLE').map((status) => <ScheduleStatus key={status} status={status} />)}
      {publicOnly && <span>Somente horários disponíveis para reserva são exibidos.</span>}
    </div>
  )
}
