import { useEffect, useRef, useState } from 'react'
import Button from '../ui/Button'
import Eyebrow from '../ui/Eyebrow'
import { createLead } from '../../services/leadService'
import { getPlans } from '../../services/planService'

const initialForm = { name: '', email: '', phone: '', planId: '' }

export default function LeadCapture({ plans: suppliedPlans, selectedPlanId = '', selectionVersion = 0 }) {
  const [form, setForm] = useState(initialForm)
  const [state, setState] = useState({ status: 'idle', message: '' })
  const [catalog, setCatalog] = useState({plans:[],status:'loading'})
  const selectRef = useRef(null)
  useEffect(() => {
    if (suppliedPlans) return
    let active = true
    getPlans().then(plans => {if(active) setCatalog({plans,status:'ready'})}).catch(() => {if(active) setCatalog({plans:[],status:'error'})})
    return () => { active = false }
  }, [suppliedPlans])
  useEffect(() => {
    if (!selectedPlanId) return
    setForm(current => ({...current,planId:String(selectedPlanId)}))
    setState({status:'idle',message:''})
    if (selectionVersion) { selectRef.current?.focus();selectRef.current?.scrollIntoView({block:'center',behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'}) }
  }, [selectedPlanId,selectionVersion])
  const plans = suppliedPlans || catalog.plans

  function updateField(event) {
    setForm((current) => ({ ...current, [event.target.name]: event.target.value }))
  }

  async function submit(event) {
    event.preventDefault()
    setState({ status: 'loading', message: '' })
    try {
      await createLead(form)
      setForm(initialForm)
      setState({ status: 'success', message: 'Interesse registrado. Vamos entrar em contato com você.' })
    } catch (error) {
      setState({ status: 'error', message: error.message })
    }
  }

  return (
    <section className="lead-capture container" aria-labelledby="lead-capture-title" id="interesse">
      <div className="lead-capture__copy">
        <Eyebrow>Comece uma conversa</Eyebrow>
        <h2 id="lead-capture-title">Quer entender qual é o seu próximo passo?</h2>
        <p>Deixe seus dados para um primeiro contato. Você pode escolher um plano de interesse sem criar conta e sem agendar uma aula.</p>
      </div>
      <form className="lead-capture__form" onSubmit={submit}>
        <div className="form-field"><label htmlFor="lead-name">Nome</label><input autoComplete="name" id="lead-name" name="name" minLength={2} maxLength={120} disabled={state.status==='loading'} onChange={updateField} required value={form.name} /></div>
        <div className="form-field"><label htmlFor="lead-email">E-mail</label><input autoComplete="email" id="lead-email" name="email" maxLength={320} disabled={state.status==='loading'} onChange={updateField} required type="email" value={form.email} /></div>
        <div className="form-field"><label htmlFor="lead-phone">Telefone</label><input autoComplete="tel" id="lead-phone" name="phone" minLength={8} maxLength={32} disabled={state.status==='loading'} onChange={updateField} required type="tel" value={form.phone} /></div>
        <div className="form-field"><label htmlFor="lead-plan">Plano de interesse (opcional)</label><select ref={selectRef} id="lead-plan" name="planId" onChange={updateField} disabled={state.status==='loading'} value={form.planId}>
          <option value="">Quero conversar antes de escolher</option>{plans.map(plan=><option key={plan.id} value={plan.id}>{plan.name}</option>)}
        </select></div>
        {!suppliedPlans && catalog.status==='error' && <p>Os planos estão indisponíveis agora. Você ainda pode enviar seus dados para conversar com o professor.</p>}
        {state.message && <p className={state.status === 'success' ? 'form-success' : 'form-error'} role="status">{state.message}</p>}
        <Button disabled={state.status === 'loading'} type="submit">{state.status === 'loading' ? 'Enviando...' : 'Quero saber mais'}</Button>
      </form>
    </section>
  )
}
