import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../../context/AuthContext'
import Button from '../../components/ui/Button'
import ConfirmDialog from '../../components/ui/ConfirmDialog'
import StatePanel from '../../components/ui/StatePanel'
import BillingInvoice from '../../components/shared/BillingInvoice'
import { createInvoice, getBillingSettings, getBillingStudents, getInvoices, payInvoice, processBilling, saveBillingSettings } from '../../services/billingService'
import './Billing.css'

export default function AdminBilling(){
  const {user,signOut}=useAuth()
  const [state,setState]=useState({loading:true,error:null,students:[],invoices:[],settings:null,nextCursor:null})
  const [filter,setFilter]=useState('')
  const [config,setConfig]=useState({enabled:false,pixKey:'',followupIntervalDays:''})
  const [form,setForm]=useState({userId:'',dueDate:'',amount:''})
  const [payment,setPayment]=useState(null)
  const [busy,setBusy]=useState(false)
  const [feedback,setFeedback]=useState(null)
  const load=useCallback(async()=>{
    setState(current=>({...current,loading:true,error:null}))
    try{
      const [settings,students,page]=await Promise.all([getBillingSettings(),getBillingStudents(),getInvoices(filter)])
      setState({settings:settings.settings,students:students.students,...page,loading:false,error:null})
      setConfig({enabled:settings.settings.enabled,pixKey:settings.settings.pixKey||'',followupIntervalDays:settings.settings.followupIntervalDays??''})
    }catch(error){setState(current=>({...current,loading:false,error}))}
  },[filter])
  useEffect(()=>{void load()},[load])
  async function run(work,message){
    setBusy(true);setFeedback(null)
    try{await work();await load();setFeedback({tone:'success',message})}catch(error){setFeedback({tone:'error',message:error.message})}finally{setBusy(false)}
  }
  return <main className="admin-page">
    <header className="admin-header"><div><Link className="admin-brand" to="/">Learn to Learn</Link><nav className="admin-nav"><Link to="/admin/agenda">Agenda</Link><Link to="/admin/leads">Funil</Link><Link to="/admin/planos">Planos</Link><Link className="is-active" to="/admin/financeiro">Financeiro</Link><Link to="/minha-conta">Minha conta</Link></nav></div><div className="admin-header__account"><span>{user.name}</span><button type="button" onClick={()=>void signOut()}>Sair</button></div></header>
    <div className="admin-shell">
      <section className="admin-intro"><div><span className="admin-kicker">Gestão financeira</span><h1>Mensalidades e pagamentos</h1><p>Registre os vencimentos dos planos vinculados e confirme a baixa após conferir o pagamento. Aulas já confirmadas permanecem preservadas.</p></div></section>
      {feedback && <p className={`admin-feedback admin-feedback--${feedback.tone}`} role={feedback.tone==='error'?'alert':'status'}>{feedback.message}</p>}
      {state.loading && <p role="status">Carregando financeiro...</p>}
      {state.error && <StatePanel title="Não foi possível carregar o financeiro." tone="error"><p>{state.error.message}</p><Button onClick={()=>void load()}>Tentar novamente</Button></StatePanel>}
      {state.settings && <div className="billing-layout">
        <section className="billing-panel"><h2>Rotina de cobrança</h2>
          <p>{state.settings.enabled?'Rotina automática ativa':'Rotina automática desativada'} · {state.settings.providerConfigured?'E-mail configurado':'Envio de e-mail indisponível (configuração pendente)'}</p>
          <p>Lembrete 7 dias antes e mensagem no vencimento. A primeira tentativa em atraso ocorre após o intervalo definido; as seguintes respeitam o mesmo intervalo desde a tentativa anterior. São no máximo três, sem acumular disparos atrasados no mesmo dia.</p>
          <p>Após três tentativas registradas sem baixa, novas reservas ficam bloqueadas. Falhas e envios indisponíveis ficam no histórico. Os envios respeitam autorização e descadastro.</p>
          <form className="billing-form" onSubmit={event=>{event.preventDefault();void run(()=>saveBillingSettings({enabled:config.enabled,pixKey:config.pixKey.trim()||null,followupIntervalDays:config.followupIntervalDays===''?null:Number(config.followupIntervalDays)}),'Configuração salva.')}}>
            <label>Chave PIX de recebimento<input value={config.pixKey} maxLength={200} required={config.enabled} disabled={busy} onChange={event=>setConfig(current=>({...current,pixKey:event.target.value}))} /></label>
            <label>Intervalo entre tentativas (dias)<input type="number" min="1" max="30" step="1" value={config.followupIntervalDays} required={config.enabled} disabled={busy} onChange={event=>setConfig(current=>({...current,followupIntervalDays:event.target.value}))} /></label>
            <label className="billing-form__check"><input type="checkbox" checked={config.enabled} disabled={busy} onChange={event=>setConfig(current=>({...current,enabled:event.target.checked}))} /> Ativar rotina automática</label>
            <Button type="submit" disabled={busy}>Salvar configuração</Button>
          </form>
          <Button variant="outline" disabled={busy||!state.settings.enabled} onClick={()=>void run(processBilling,'Rotina processada. Consulte os resultados no histórico das mensalidades.')}>Processar vencimentos agora</Button>
        </section>
        <section className="billing-panel"><h2>Registrar vencimento</h2><p>Escolha um aluno com plano por período vinculado. O valor informado vale para esta mensalidade e não altera o catálogo.</p>
          <form className="billing-form" onSubmit={event=>{event.preventDefault();void run(async()=>{await createInvoice({userId:Number(form.userId),dueDate:form.dueDate,amountCents:Math.round(Number(form.amount)*100)});setForm({userId:'',dueDate:'',amount:''})},'Mensalidade registrada.')}}>
            <label>Aluno<select required value={form.userId} disabled={busy} onChange={event=>{const selected=state.students.find(item=>item.id===Number(event.target.value));setForm(current=>({...current,userId:event.target.value,amount:selected?.plan.priceCents===null?'':selected?String(selected.plan.priceCents/100):''}))}}>
              <option value="">Selecione</option>{state.students.filter(item=>item.plan.kind==='TERM').map(item=><option key={item.id} value={item.id}>{item.name} · {item.plan.name}</option>)}
            </select></label>
            <label>Vencimento<input type="date" required value={form.dueDate} disabled={busy} onChange={event=>setForm(current=>({...current,dueDate:event.target.value}))} /></label>
            <label>Valor desta mensalidade (R$)<input type="number" min="0.01" max="21474836.47" step="0.01" required value={form.amount} disabled={busy} onChange={event=>setForm(current=>({...current,amount:event.target.value}))} /></label>
            <Button type="submit" disabled={busy}>Registrar mensalidade</Button>
          </form>
        </section>
      </div>}
      <section className="billing-panel"><div className="billing-heading"><h2>Vencimentos</h2><label>Filtrar por aluno <select aria-label="Filtrar mensalidades por aluno" disabled={busy} value={filter} onChange={event=>setFilter(event.target.value)}><option value="">Todos</option>{state.students.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label></div>
        {!state.loading&&!state.error&&!state.invoices.length && <p>Nenhuma mensalidade registrada para este filtro.</p>}
        <div className="billing-list">{state.invoices.map(invoice=><BillingInvoice key={invoice.id} invoice={invoice}>{!invoice.paidAt && <Button disabled={busy} variant="outline" onClick={()=>{setFeedback(null);setPayment({invoice,note:''})}}>Registrar pagamento</Button>}</BillingInvoice>)}</div>
        {state.nextCursor && <Button disabled={busy} variant="outline" onClick={async()=>{setBusy(true);try{const page=await getInvoices(filter,state.nextCursor);setState(current=>({...current,invoices:[...current.invoices,...page.invoices],nextCursor:page.nextCursor}))}catch(error){setFeedback({tone:'error',message:error.message})}finally{setBusy(false)}}}>Carregar mais mensalidades</Button>}
      </section>
    </div>
    {payment && <ConfirmDialog title="Registrar baixa manual" confirmLabel="Confirmar pagamento" busy={busy} confirmDisabled={payment.note.trim().length<5} onCancel={()=>setPayment(null)} onConfirm={()=>void run(async()=>{await payInvoice(payment.invoice.id,payment.note.trim());setPayment(null)},'Pagamento registrado. O bloqueio será removido quando não houver outra mensalidade bloqueada.')}>
      <p>Confirme o recebimento antes de registrar a baixa de {payment.invoice.studentName}. Esta ação ficará no histórico.</p>
      {feedback?.tone==='error' && <p role="alert">{feedback.message}</p>}
      <label className="billing-form">Comprovante ou observação<textarea rows={4} maxLength={500} value={payment.note} onChange={event=>setPayment(current=>({...current,note:event.target.value}))} /></label>
    </ConfirmDialog>}
  </main>
}
