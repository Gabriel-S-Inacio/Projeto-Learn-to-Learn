export const billingStatusLabels={OPEN:'Em aberto',OVERDUE:'Em atraso',DELINQUENT:'Novas reservas bloqueadas',PAID:'Pago'}
const eventLabels={REMINDER:'Lembrete (7 dias antes)',DUE:'Mensagem do vencimento',FOLLOWUP:'Tentativa de cobrança'}
const resultLabels={PENDING:'Pendente',SENT:'Enviado',FAILED:'Falhou',SKIPPED:'Não enviado'}
const reasons={CONSENT_REQUIRED:'Sem autorização para mensagens',PROVIDER_DISABLED:'Canal não configurado',AUTOMATION_DISABLED:'Rotina desativada',INVOICE_PAID:'Pagamento registrado'}
export const money=value=>new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(value/100)
export const invoiceDate=value=>value.split('-').reverse().join('/')
export default function BillingInvoice({invoice,children}) {
  return <article className="billing-invoice">
    <h3>{invoice.studentName || invoice.planName}</h3>
    {invoice.studentName && <p>{invoice.studentEmail} · {invoice.planName}</p>}
    <p><strong>{money(invoice.amountCents)}</strong> · Vencimento: {invoiceDate(invoice.dueDate)}</p>
    <p className={`billing-status billing-status--${invoice.status.toLowerCase()}`}>{billingStatusLabels[invoice.status]}</p>
    {invoice.paidAt && <p>Baixa em {new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeStyle:'short',timeZone:'America/Sao_Paulo'}).format(new Date(invoice.paidAt))}</p>}
    <details><summary>Histórico de cobranças ({invoice.events.length})</summary>
      {!invoice.events.length && <p>Nenhuma tentativa registrada.</p>}
      <ol>{invoice.events.map(event=><li key={event.id}>{eventLabels[event.kind]}{event.kind==='FOLLOWUP'?` ${event.attempt}/3`:''} · {invoiceDate(event.date)} · E-mail · {resultLabels[event.status]}
        {event.failureCode && <span> · {reasons[event.failureCode] || 'Falha no serviço de envio'}</span>}
        {event.processedAt && <small>Processado em {new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeStyle:'short',timeZone:'America/Sao_Paulo'}).format(new Date(event.processedAt))}</small>}
      </li>)}</ol>
    </details>
    {children}
  </article>
}
