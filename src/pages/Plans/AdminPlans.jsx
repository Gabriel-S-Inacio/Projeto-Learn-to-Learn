import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../../context/AuthContext'
import Button from '../../components/ui/Button'
import StatePanel from '../../components/ui/StatePanel'
import PlanDetails from '../../components/shared/PlanDetails'
import { getPlans, savePlan } from '../../services/planService'
import './Plans.css'

const emptyPlan=()=>({name:'',kind:'TERM',periodMonths:'3',lessonsPerWeek:'',hoursPerWeek:'',maxLessonMinutes:'60',price:'',active:true})
export default function AdminPlans() {
  const {user,signOut}=useAuth()
  const [state,setState]=useState({plans:[],loading:true,error:null})
  const [form,setForm]=useState(null)
  const [busy,setBusy]=useState(false)
  const [feedback,setFeedback]=useState(null)
  function load() {
    setState(current=>({...current,loading:true,error:null}))
    return getPlans(true).then(plans=>setState({plans,loading:false,error:null})).catch(error=>setState({plans:[],loading:false,error}))
  }
  useEffect(()=>{void load()},[])
  function edit(plan) {
    setFeedback(null)
    setForm({...plan,periodMonths:String(plan.periodMonths||3),lessonsPerWeek:plan.lessonsPerWeek??'',hoursPerWeek:plan.hoursPerWeek??'',price:plan.priceCents===null?'':(plan.priceCents/100).toFixed(2)})
  }
  const field=(name,value)=>setForm(current=>({...current,[name]:value}))
  async function submit(event) {
    event.preventDefault();setBusy(true);setFeedback(null)
    try {
      await savePlan({name:form.name.trim(),kind:form.kind,periodMonths:form.kind==='SINGLE'?null:Number(form.periodMonths),
        lessonsPerWeek:form.kind==='SINGLE'||form.lessonsPerWeek===''?null:Number(form.lessonsPerWeek),
        hoursPerWeek:form.kind==='SINGLE'||form.hoursPerWeek===''?null:Number(form.hoursPerWeek),
        maxLessonMinutes:Number(form.maxLessonMinutes),priceCents:form.price===''?null:Math.round(Number(form.price)*100),active:form.active},form.id)
      setForm(null);await load();setFeedback({tone:'success',message:'Plano salvo. O catálogo foi atualizado; vínculos anteriores mantêm as condições registradas.'})
    }catch(error){setFeedback({tone:'error',message:error.message})}finally{setBusy(false)}
  }
  return <main className="admin-page">
    <header className="admin-header"><div><Link className="admin-brand" to="/">Learn to Learn</Link><nav className="admin-nav"><Link to="/admin/agenda">Agenda</Link><Link to="/admin/leads">Funil</Link><Link className="is-active" to="/admin/planos">Planos</Link><Link to="/admin/financeiro">Financeiro</Link><Link to="/minha-conta">Minha conta</Link></nav></div><div className="admin-header__account"><span>{user.name}</span><button type="button" onClick={()=>void signOut()}>Sair</button></div></header>
    <div className="admin-shell">
      <section className="admin-intro"><div><span className="admin-kicker">Gestão de planos</span><h1>Modalidades e mensalidades</h1><p>Cadastre as condições aprovadas. Campos ainda não definidos podem ficar vazios. Vincule o plano ao aluno pelo Funil.</p></div></section>
      {feedback && <p className={`admin-feedback admin-feedback--${feedback.tone}`} role={feedback.tone==='error'?'alert':'status'}>{feedback.message}</p>}
      {!form && <Button onClick={()=>{setFeedback(null);setForm(emptyPlan())}}>Novo plano</Button>}
      {form && <section className="plan-card plan-admin-section" aria-label="Editor de plano"><h2>{form.id?'Editar plano':'Novo plano'}</h2><form className="plan-form" onSubmit={submit}>
        <label>Nome<input autoFocus required maxLength={120} value={form.name} disabled={busy} onChange={event=>field('name',event.target.value)} /></label>
        <label>Modalidade<select value={form.kind} disabled={busy} onChange={event=>field('kind',event.target.value)}><option value="SINGLE">Aula avulsa</option><option value="TERM">Plano por período</option></select></label>
        {form.kind==='TERM' && <>
          <label>Periodicidade<select value={form.periodMonths} disabled={busy} onChange={event=>field('periodMonths',event.target.value)}><option value="3">3 meses</option><option value="6">6 meses</option><option value="12">12 meses</option></select></label>
          <label>Aulas por semana (opcional)<input type="number" min="1" max="100" step="1" value={form.lessonsPerWeek} disabled={busy} onChange={event=>field('lessonsPerWeek',event.target.value)} /></label>
          <label>Horas por semana (opcional)<input type="number" min="0.01" max="168" step="0.01" value={form.hoursPerWeek} disabled={busy} onChange={event=>field('hoursPerWeek',event.target.value)} /></label>
        </>}
        <label>Duração máxima da aula (minutos)<input type="number" min="30" max="60" step="1" required value={form.maxLessonMinutes} disabled={busy} onChange={event=>field('maxLessonMinutes',event.target.value)} /></label>
        <label>{form.kind==='SINGLE'?'Valor por aula em R$ (opcional)':'Mensalidade em R$ (opcional)'}<input type="number" min="0" max="21474836.47" step="0.01" value={form.price} disabled={busy} onChange={event=>field('price',event.target.value)} /></label>
        <label className="plan-form__check"><input type="checkbox" checked={form.active} disabled={busy} onChange={event=>field('active',event.target.checked)} /> Ativo no catálogo público</label>
        <small>Esta tarefa não impõe cotas de reserva nem gera cobranças. Aulas avulsas não têm limite semanal contratado.</small>
        <div className="plan-actions"><Button type="submit" disabled={busy}>{busy?'Salvando...':'Salvar plano'}</Button><Button type="button" variant="outline" disabled={busy} onClick={()=>setForm(null)}>Cancelar</Button></div>
      </form></section>}
      {state.loading && <StatePanel title="Carregando planos..." />}
      {state.error && <StatePanel title="Não foi possível carregar os planos." tone="error"><p>{state.error.message}</p><Button onClick={()=>void load()}>Tentar novamente</Button></StatePanel>}
      {!state.loading && !state.error && !state.plans.length && <StatePanel title="Nenhum plano cadastrado." />}
      <section aria-label="Planos cadastrados" className="plans-grid plan-admin-section">{state.plans.map(plan=><article className="plan-card" key={plan.id}><h2>{plan.name}</h2><p>{plan.active?'Ativo':'Inativo'}</p><PlanDetails plan={plan} /><Button variant="outline" disabled={busy} onClick={()=>edit(plan)}>Editar {plan.name}</Button></article>)}</section>
    </div>
  </main>
}
