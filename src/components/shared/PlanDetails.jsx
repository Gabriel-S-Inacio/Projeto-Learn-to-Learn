export default function PlanDetails({ plan }) {
  return <dl className="plan-details">
    <div><dt>Modalidade</dt><dd>{plan.kind === 'SINGLE' ? 'Pagamento por aula, sem contrato' : `Compromisso de ${plan.periodMonths} meses`}</dd></div>
    <div><dt>Aulas por semana</dt><dd>{plan.kind === 'SINGLE' ? 'Conforme disponibilidade do professor' : plan.lessonsPerWeek ?? 'A definir'}</dd></div>
    <div><dt>Horas por semana</dt><dd>{plan.kind === 'SINGLE' ? 'Sem limite semanal contratado' : plan.hoursPerWeek ?? 'A definir'}</dd></div>
    <div><dt>Duração máxima da aula</dt><dd>{plan.maxLessonMinutes} minutos</dd></div>
    {plan.priceCents !== null && <div className="plan-price"><dt>{plan.kind === 'SINGLE' ? 'Valor por aula' : 'Mensalidade'}</dt><dd>{new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(plan.priceCents / 100)}</dd></div>}
  </dl>
}
