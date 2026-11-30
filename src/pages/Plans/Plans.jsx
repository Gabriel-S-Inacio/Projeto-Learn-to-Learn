import { useEffect, useState } from 'react'
import PageHero from '../../components/shared/PageHero'
import PlanDetails from '../../components/shared/PlanDetails'
import LeadCapture from '../../components/shared/LeadCapture'
import Button from '../../components/ui/Button'
import StatePanel from '../../components/ui/StatePanel'
import { getPlans } from '../../services/planService'
import './Plans.css'

export default function Plans() {
  const [state,setState]=useState({plans:[],loading:true,error:null})
  const [interest,setInterest]=useState({planId:'',version:0})
  function load() {
    setState(current=>({...current,loading:true,error:null}))
    getPlans().then(plans=>setState({plans,loading:false,error:null})).catch(error=>setState({plans:[],loading:false,error}))
  }
  useEffect(()=>{load()},[])
  return <main className="site-main">
    <PageHero align="center" eyebrow="Planos" title="Um ritmo que cabe na sua jornada." description="Conheça as modalidades e converse com o professor para encontrar a melhor opção para você." />
    <section aria-label="Modalidades de aulas" className="plans-section container">
      {state.loading && <StatePanel title="Carregando planos..." />}
      {state.error && <StatePanel title="Não foi possível carregar os planos." tone="error"><p>{state.error.message}</p><Button onClick={load}>Tentar novamente</Button></StatePanel>}
      {!state.loading && !state.error && !state.plans.length && <StatePanel title="Nenhum plano disponível no momento." tone="dashed" />}
      <div className="plans-grid">{state.plans.map(plan=><article className="plan-card" key={plan.id}><h2>{plan.name}</h2><PlanDetails plan={plan} /><Button onClick={()=>setInterest(current=>({planId:plan.id,version:current.version+1}))} variant="outline">Tenho interesse em {plan.name}</Button></article>)}</div>
      <p className="plans-note">As aulas dependem da disponibilidade da agenda. Parâmetros em definição serão combinados com o professor antes da contratação.</p>
    </section>
    <LeadCapture plans={state.plans} selectedPlanId={interest.planId} selectionVersion={interest.version} />
  </main>
}
