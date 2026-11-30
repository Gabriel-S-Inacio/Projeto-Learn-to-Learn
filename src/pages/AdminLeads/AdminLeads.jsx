import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import Button from '../../components/ui/Button'
import ConfirmDialog from '../../components/ui/ConfirmDialog'
import StatePanel from '../../components/ui/StatePanel'
import { useAuth } from '../../context/AuthContext'
import { getLeadPage, getStageAutomations, saveStageAutomation, saveLeadConsent, getLeadHistory, getLeadMetrics, getLeadStages, reopenLead, updateLeadStatus } from '../../services/adminLeadService'
import { getPlans, selectLeadPlan } from '../../services/planService'
import './AdminLeads.css'

const sourceLabels = { FORM: 'Formulário', REGISTER: 'Cadastro', SCHEDULE: 'Agenda', MANUAL: 'Manual' }
const historyOrigins = { PUBLIC_FORM: 'Formulário público', REGISTRATION: 'Cadastro', BOOKING: 'Reserva', LESSON_COMPLETED: 'Conclusão da aula', MANUAL: 'Alteração administrativa', CORRECTION: 'Correção administrativa', FINANCIAL: 'Gestão financeira', SYSTEM: 'Sistema', MIGRATION: 'Estado existente na atualização' }

export default function AdminLeads() {
  const { status: authStatus, user, signOut } = useAuth()
  const [filters, setFilters] = useState({ days: 'all', status: '', source: '' })
  const [state, setState] = useState({ leads: [], stages: [], metrics: null, status: 'loading', error: null })
  const [planSelection, setPlanSelection] = useState(null)
  const [automation, setAutomation] = useState(null)
  const [consent, setConsent] = useState(null)
  const [targets, setTargets] = useState({})
  const [dragged, setDragged] = useState(null)
  const [busy, setBusy] = useState(null)
  const [feedback, setFeedback] = useState(null)
  const [correction, setCorrection] = useState(null)
  const [history, setHistory] = useState(null)
  const statusLabels = Object.fromEntries(state.stages.map((stage) => [stage.code, stage.name]))

  const load = useCallback(async () => {
    if (authStatus !== 'authenticated' || user.role !== 'ADMIN') return
    setState((current) => ({ ...current, status: 'loading', error: null }))
    try {
      const [page, metrics, stages, automations, plans] = await Promise.all([getLeadPage(filters), getLeadMetrics({ days: filters.days === 'all' ? '30' : filters.days }), getLeadStages(), getStageAutomations(), getPlans(true)])
      setState({ leads:page.leads, nextCursor:page.nextCursor, metrics, stages, automations, plans, status: 'ready', error: null })
    } catch (error) {
      setState((current) => ({ ...current, leads: [], metrics: null, status: 'error', error }))
    }
  }, [authStatus, filters, user])

  useEffect(() => { void load() }, [load])

  async function loadHistory(lead, beforeId) {
    setBusy(lead.id)
    try {
      const result = await getLeadHistory(lead.id, beforeId)
      setHistory((current) => ({ lead, entries: beforeId && current?.lead.id === lead.id ? [...current.entries, ...result.history] : result.history, nextCursor: result.nextCursor, planHistory: beforeId && current?.lead.id === lead.id ? current.planHistory : result.planHistory || [] }))
    } catch (error) { setFeedback({ tone: 'error', message: error.message }) }
    finally { setBusy(null) }
  }

  async function changeStatus(lead, status) {
    setBusy(lead.id)
    setFeedback(null)
    try {
      await updateLeadStatus(lead.id, status)
      setFeedback({ tone: 'success', message: `${lead.name} agora está como ${statusLabels[status].toLowerCase()}.` })
      setTargets(current => ({...current,[lead.id]:''}))
      await load()
      if (history?.lead.id === lead.id) await loadHistory(lead)
    } catch (error) {
      setFeedback({ tone: 'error', message: error.message })
    } finally {
      setBusy(null)
    }
  }

  async function correctStatus() {
    if (!correction?.status || correction.reason.trim().length < 5) return
    setBusy(correction.lead.id)
    setFeedback(null)
    try {
      await reopenLead(correction.lead.id, correction.status, correction.reason.trim())
      setFeedback({
        tone: 'success',
        message: `Status de ${correction.lead.name} corrigido para ${statusLabels[correction.status].toLowerCase()}.`,
      })
      setCorrection(null)
      await load()
      if (history?.lead.id === correction.lead.id) await loadHistory(correction.lead)
    } catch (error) {
      setFeedback({ tone: 'error', message: error.message })
    } finally {
      setBusy(null)
    }
  }

  const metrics = state.metrics?.metrics
  const funnel = state.metrics?.funnel
  return (
    <main className="admin-page">
      <header className="admin-header">
        <div><Link className="admin-brand" to="/">Learn to Learn</Link><nav className="admin-nav"><Link to="/admin/agenda">Agenda</Link><Link className="is-active" to="/admin/leads">Funil</Link><Link to="/admin/planos">Planos</Link><Link to="/admin/financeiro">Financeiro</Link><Link to="/minha-conta">Minha conta</Link></nav></div>
        <div className="admin-header__account"><span>{user.name}</span><button onClick={() => void signOut()} type="button">Sair</button></div>
      </header>

      <div className="admin-shell">
        <section className="admin-intro admin-intro--leads">
          <div><span className="admin-kicker">Funil comercial</span><h1>Leads e conversão</h1><p>Contatos, histórico e próximas ações em cada etapa. Arraste um cartão ou selecione a etapa e clique em Mover.</p></div>
          <div className="lead-period"><label htmlFor="lead-period">Período</label><select id="lead-period" onChange={(event) => setFilters((current) => ({ ...current, days: event.target.value }))} value={filters.days}><option value="7">Últimos 7 dias</option><option value="30">Últimos 30 dias</option></select></div>
        </section>

        <details className="lead-indicators"><summary>Indicadores de conversão {filters.days === 'all' ? '(últimos 30 dias)' : 'do período'}</summary>
        {metrics && <section aria-label="Indicadores de conversão" className="lead-metrics">{[
          ['Novos leads', metrics.leads], ['Agendamentos', metrics.bookings], ['Aulas concluídas', metrics.trials], ['Conversões', metrics.conversions],
        ].map(([label, value]) => <article key={label}><strong>{value}</strong><span>{label}</span></article>)}</section>}

        {funnel && <section className="lead-funnel"><div><h2>Funil</h2><p>Coorte de leads que entrou no período selecionado.</p></div><div className="lead-funnel__steps">{[
          ['Leads', funnel.leads], ['Agendados', funnel.scheduled], ['Aula concluída', funnel.trialCompleted], ['Convertidos', funnel.converted],
        ].map(([label, value], index) => <article key={label}><small>0{index + 1}</small><strong>{value}</strong><span>{label}</span></article>)}</div><p className="lead-funnel__rate"><strong>{funnel.conversionRate}%</strong> de conversão sobre os leads da coorte.</p></section>}

        </details>
        <section className="lead-panel">
          <div className="lead-panel__heading"><div><h2>Quadro de contatos</h2><p>{state.leads.length} registros no período</p></div><div className="lead-filters"><select aria-label="Filtrar por status" onChange={(event) => setFilters((current) => ({ ...current, status: event.target.value }))} value={filters.status}><option value="">Todos os status</option>{Object.entries(statusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select><select aria-label="Filtrar por origem" onChange={(event) => setFilters((current) => ({ ...current, source: event.target.value }))} value={filters.source}><option value="">Todas as origens</option>{Object.entries(sourceLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></div></div>
          {feedback && <p className={`admin-feedback admin-feedback--${feedback.tone}`} role="status">{feedback.message}</p>}
          {state.status === 'loading' && <StatePanel title="Carregando leads..."><span className="schedule-spinner" /></StatePanel>}
          {state.status === 'error' && <StatePanel title="Não foi possível carregar os leads." tone="error"><p>{state.error?.message}</p><Button onClick={() => void load()} type="button">Tentar novamente</Button></StatePanel>}
          {state.status === 'ready' && !state.leads.length && <StatePanel title="Nenhum lead neste período." tone="dashed" />}
          {state.status === 'ready' && <>
            <p className="lead-board-hint" id="kanban-help">Role o quadro para ver todas as etapas. Para mover pelo teclado ou celular, use o seletor e o botão Mover no cartão.</p>
            <div aria-describedby="kanban-help" aria-label="Funil de contatos" className="lead-board" role="region" tabIndex={0}>
            {state.stages.filter(stage => !filters.status || filters.status === stage.code).map(stage => (
              <section aria-label={stage.name} className={`lead-column ${dragged?.allowedTransitions.includes(stage.code) ? 'lead-column--allowed' : ''}`} key={stage.code}
                onDragOver={event => { if (busy === null && dragged?.allowedTransitions.includes(stage.code)) event.preventDefault() }}
                onDrop={event => { event.preventDefault(); if (busy === null && dragged?.allowedTransitions.includes(stage.code)) void changeStatus(dragged,stage.code); setDragged(null) }}>
                <header><h3>{stage.name} <span>{state.leads.filter(lead => lead.status === stage.code).length}</span></h3><p>{stage.description}</p>
                  <button type="button" onClick={() => setAutomation({...state.automations.automations.find(item => item.stage === stage.code), name:stage.name})}>Automações · {state.automations.automations.find(item => item.stage === stage.code)?.enabled && state.automations.providerConfigured ? 'E-mail ativo' : 'Inativas'}</button>
                </header>
                {!state.leads.some(lead => lead.status === stage.code) && <p className="lead-column__empty">Nenhum contato nesta etapa.</p>}
                {state.leads.filter(lead => lead.status === stage.code).map((lead) => (
            <article className="lead-row lead-card" key={lead.id} draggable={busy === null && lead.allowedTransitions.length > 0} onDragStart={event => { setDragged(lead); event.dataTransfer.setData('text/plain', String(lead.id)); event.dataTransfer.effectAllowed='move' }} onDragEnd={() => setDragged(null)}>
              <div className="lead-row__person"><strong>{lead.name}</strong><a href={`mailto:${lead.email}`}>{lead.email}</a><a href={`tel:${lead.phone}`}>{lead.phone}</a></div>
              <div className="lead-row__source"><span>{sourceLabels[lead.source]}</span>{lead.utmSource && <small>{[lead.utmSource, lead.utmMedium, lead.utmCampaign].filter(Boolean).join(' / ')}</small>}</div>
              <div><span className={`lead-status lead-status--${lead.status.toLowerCase()}`} title={state.stages.find((stage) => stage.code === lead.status)?.description}>{statusLabels[lead.status]}</span><small className="lead-row__date">{new Intl.DateTimeFormat('pt-BR').format(new Date(lead.createdAt))}</small></div>
              <div className="lead-row__user">{lead.userName ? <><strong>{lead.userName}</strong><span>Conta associada</span></> : <span>Sem conta</span>}</div>
              <div className="lead-row__plan">
                <p>Plano de interesse: <strong>{lead.planName || 'Ainda não selecionado'}</strong></p>
                {lead.assignedPlan && <p>Vínculo do aluno: <strong>{lead.assignedPlan.name}</strong></p>}
                <Button variant="outline" disabled={busy !== null} onClick={() => {setFeedback(null);setPlanSelection({lead,planId:String(lead.selectedPlanId || ''),assignToStudent:false})}}>Selecionar plano</Button>
              </div>
              <div className="lead-row__action">
                {lead.allowedTransitions.length > 0 && <select aria-label={`Alterar status de ${lead.name}`} disabled={busy !== null} onChange={(event) => setTargets(current => ({...current,[lead.id]:event.target.value}))} value={targets[lead.id] || ''}><option value="">Alterar status</option>{lead.allowedTransitions.map((status) => <option key={status} value={status}>{statusLabels[status]}</option>)}</select>}
                {lead.allowedTransitions.length > 0 && <Button disabled={busy !== null || !targets[lead.id]} onClick={() => void changeStatus(lead,targets[lead.id])}>Mover</Button>}
                <Button variant="outline" disabled={busy !== null} onClick={() => setConsent({lead,consent:lead.messageConsent || false,reason:''})}>Comunicações: {lead.messageConsent ? 'autorizadas' : lead.unsubscribedAt ? 'descadastradas' : 'sem consentimento'}</Button>
                {lead.allowedCorrections?.length > 0 && <Button className="lead-row__correction" disabled={busy !== null} onClick={() => setCorrection({ lead, status: lead.allowedCorrections[0], reason: '' })} type="button" variant="outline">Corrigir status</Button>}
                <Button aria-expanded={history?.lead.id === lead.id} className="lead-row__correction" disabled={busy !== null} onClick={() => { if (history?.lead.id === lead.id) setHistory(null); else void loadHistory(lead) }} variant="outline">Histórico</Button>
              </div>
            </article>
                ))}
              </section>
            ))}</div>
            {state.nextCursor && <Button disabled={busy !== null} variant="outline" onClick={async () => {
              setBusy('page');try { const page=await getLeadPage({...filters,beforeId:state.nextCursor});setState(current=>({...current,leads:[...current.leads,...page.leads],nextCursor:page.nextCursor})) }
              catch(error){setFeedback({tone:'error',message:error.message})}finally{setBusy(null)}
            }}>Carregar mais contatos</Button>}
          </>}
          {history && <section aria-label={`Histórico de ${history.lead.name}`} className="lead-history">
            <h3>Histórico de {history.lead.name}</h3>
            {!history.entries.length && <p>Nenhuma alteração registrada.</p>}
            <ol>{history.entries.map((entry) => <li key={entry.id}>
              <strong>{entry.previousStatus ? `${statusLabels[entry.previousStatus]} → ` : ''}{statusLabels[entry.newStatus]}</strong>
              <p><time dateTime={entry.changedAt}>{new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' }).format(new Date(entry.changedAt))}</time> · {historyOrigins[entry.origin] || entry.origin}</p>
              {entry.reason && <p>{entry.reason}</p>}
              {entry.delivery && <p>E-mail · {{PENDING:'Pendente',SENT:'Enviado',FAILED:'Falhou',SKIPPED:'Não enviado'}[entry.delivery.status] || entry.delivery.status}{entry.delivery.failureCode ? ` · ${{CONSENT_REQUIRED:'Consentimento não registrado',UNSUBSCRIBED:'Contato descadastrado',AUTOMATION_DISABLED:'Automação desativada',PROVIDER_DISABLED:'Canal não configurado'}[entry.delivery.failureCode] || 'Falha no provedor'}` : ''}</p>}
            </li>)}</ol>
            {history.planHistory?.length > 0 && <><h4>Planos registrados (últimos 50)</h4><ol>{history.planHistory.map(entry=><li key={entry.id}><strong>{entry.planName || 'Interesse removido'}</strong><p>{entry.assignedToStudent ? 'Vinculado ao aluno' : 'Interesse comercial'} · {new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeStyle:'short',timeZone:'America/Sao_Paulo'}).format(new Date(entry.createdAt))}</p></li>)}</ol></>}
            {history.nextCursor && <Button disabled={busy !== null} onClick={() => void loadHistory(history.lead, history.nextCursor)} variant="outline">Carregar mais</Button>}
          </section>}
        </section>
      </div>
      {planSelection && <ConfirmDialog title={`Plano: ${planSelection.lead.name}`} confirmLabel="Salvar seleção" busy={busy === 'plan'} confirmDisabled={planSelection.assignToStudent && !planSelection.planId}
        onCancel={() => setPlanSelection(null)} onConfirm={async () => {
          setBusy('plan');setFeedback(null);try {
            await selectLeadPlan(planSelection.lead.id,planSelection.planId ? Number(planSelection.planId) : null,planSelection.assignToStudent)
            setPlanSelection(null);await load();if(history?.lead.id===planSelection.lead.id) await loadHistory(planSelection.lead)
            setFeedback({tone:'success',message:'Plano registrado. A seleção não envia mensagens; a automação é acionada ao mudar de etapa.'})
          }catch(error){setFeedback({tone:'error',message:error.message})}finally{setBusy(null)}
        }}>
        {feedback?.tone === 'error' && <p role="alert">{feedback.message}</p>}
        <div className="lead-correction-form">
          <label><span>Plano de interesse</span><select value={planSelection.planId} onChange={event=>setPlanSelection(current=>({...current,planId:event.target.value}))}>
            <option value="">Sem plano de interesse</option>
            {state.plans.filter(plan=>plan.active || plan.id===planSelection.lead.selectedPlanId).map(plan=><option key={plan.id} value={plan.id} disabled={!plan.active}>{plan.name}{plan.active?'':' (inativo)'}</option>)}
          </select></label>
          {planSelection.lead.enrolled && planSelection.lead.convertedUserId ? <label><span><input type="checkbox" checked={planSelection.assignToStudent} onChange={event=>setPlanSelection(current=>({...current,assignToStudent:event.target.checked}))} /> Vincular ao aluno matriculado</span></label> : <p>O interesse pode ser registrado agora. O vínculo efetivo exige uma conta de aluno matriculado.</p>}
          <p>Selecionar um interesse não altera o vínculo atual do aluno. Para atualizar o vínculo, marque a opção acima. As condições serão registradas sem impor limite de reservas nesta etapa.</p>
        </div>
      </ConfirmDialog>}
      {automation && <ConfirmDialog title={`Automação: ${automation.name}`} confirmLabel="Salvar automação" busy={busy === 'automation'}
        confirmDisabled={automation.enabled && (!automation.subject.trim() || !automation.body.trim())}
        onCancel={() => setAutomation(null)} onConfirm={async () => {
          setBusy('automation');try { await saveStageAutomation(automation.stage,{enabled:automation.enabled,channel:'EMAIL',subject:automation.subject,body:automation.body});setAutomation(null);await load();setFeedback({tone:'success',message:'Automação salva.'}) }
          catch(error){setFeedback({tone:'error',message:error.message})}finally{setBusy(null)}
        }}>
        {feedback?.tone === 'error' && <p role="alert">{feedback.message}</p>}
        <p>{state.automations.providerConfigured ? 'Canal de e-mail configurado.' : 'E-mail indisponível: a configuração do serviço de envio está pendente. Nenhuma mensagem será enviada.'}</p>
        <p>Envio após entrada na etapa, somente com consentimento registrado. Falhas não desfazem a movimentação. Ativar não envia mensagens retroativas.</p>
        <div className="lead-correction-form">
          <label><span><input type="checkbox" checked={automation.enabled} onChange={event => setAutomation(current=>({...current,enabled:event.target.checked}))} /> Habilitar mensagem de e-mail</span></label>
          <label><span>Assunto</span><input maxLength={200} value={automation.subject} onChange={event => setAutomation(current=>({...current,subject:event.target.value}))} /></label>
          <label><span>Mensagem</span><textarea maxLength={5000} rows={6} value={automation.body} onChange={event => setAutomation(current=>({...current,body:event.target.value}))} /></label>
          <small>Variáveis: {'{{nome}}, {{etapa}}, {{plano}} e {{descadastro}}'}. O link de descadastro sempre será incluído. Selecione o plano no cartão antes de mover para a etapa; a mensagem usa o plano registrado no momento da mudança.</small>
        </div>
      </ConfirmDialog>}
      {consent && <ConfirmDialog title={`Comunicações: ${consent.lead.name}`} confirmLabel="Registrar preferência" busy={busy === 'consent'} confirmDisabled={consent.reason.trim().length < 5}
        onCancel={() => setConsent(null)} onConfirm={async () => {
          setBusy('consent');try {await saveLeadConsent(consent.lead.id,consent.consent,consent.reason);setConsent(null);await load();setFeedback({tone:'success',message:'Preferência registrada.'})}
          catch(error){setFeedback({tone:'error',message:error.message})}finally{setBusy(null)}
        }}>
        {feedback?.tone === 'error' && <p role="alert">{feedback.message}</p>}
        <p>O cadastro ou uma reserva não autoriza mensagens comerciais. Registre a evidência da autorização do contato para {consent.lead.email}.</p>
        <div className="lead-correction-form">
          <label><span><input type="checkbox" checked={consent.consent} onChange={event=>setConsent(current=>({...current,consent:event.target.checked}))} /> Contato autorizou mensagens por e-mail</span></label>
          <label><span>Evidência ou motivo</span><textarea maxLength={500} rows={4} value={consent.reason} onChange={event=>setConsent(current=>({...current,reason:event.target.value}))} /></label>
        </div>
      </ConfirmDialog>}
      {correction && <ConfirmDialog
        busy={busy === correction.lead.id}
        confirmDisabled={!correction.status || correction.reason.trim().length < 5}
        confirmLabel="Confirmar correção"
        onCancel={() => setCorrection(null)}
        onConfirm={() => void correctStatus()}
        title="Corrigir status final"
      >
        <p>Registre a correção de <strong>{correction.lead.name}</strong>. Esta ação ficará no histórico de auditoria.</p>
        <div className="lead-correction-form">
          <label>
            <span>Novo status</span>
            <select onChange={(event) => setCorrection((current) => ({ ...current, status: event.target.value }))} value={correction.status}>
              {correction.lead.allowedCorrections.map((status) => <option key={status} value={status}>{statusLabels[status]}</option>)}
            </select>
          </label>
          <label>
            <span>Motivo da correção</span>
            <textarea
              maxLength={500}
              onChange={(event) => setCorrection((current) => ({ ...current, reason: event.target.value }))}
              placeholder="Explique por que o status precisa ser corrigido"
              rows={4}
              value={correction.reason}
            />
          </label>
          <small>Mínimo de 5 caracteres.</small>
        </div>
      </ConfirmDialog>}
    </main>
  )
}
