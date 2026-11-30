import { useEffect, useState } from 'react'
import Button from '../ui/Button'
import BillingInvoice from './BillingInvoice'
import { getOwnBilling } from '../../services/billingService'
import '../../pages/Billing/Billing.css'
export default function StudentFinance(){
  const [state,setState]=useState({loading:true,invoices:[],error:null,blocked:false,nextCursor:null,pixKey:null})
  async function load(beforeId){
    setState(current=>({...current,loading:true,error:null}))
    try{const result=await getOwnBilling(beforeId);setState(current=>({...result,loading:false,error:null,invoices:beforeId?[...current.invoices,...result.invoices]:result.invoices}))}
    catch(error){setState(current=>({...current,loading:false,error}))}
  }
  useEffect(()=>{void load()},[])
  return <section aria-label="Minhas mensalidades" className="billing-student">
    <div className="billing-heading"><h2>Minhas mensalidades</h2><Button variant="outline" disabled={state.loading} onClick={()=>void load()}>Atualizar financeiro</Button></div>
    {state.blocked && <p className="form-error" role="status">Novas reservas bloqueadas por pendência financeira. Fale com o professor para regularizar; suas aulas já confirmadas foram preservadas.</p>}
    {state.loading && <p>Carregando mensalidades...</p>}
    {state.error && <p role="alert">{state.error.message}</p>}
    {!state.loading&&!state.error&&!state.invoices.length && <p>Nenhuma mensalidade registrada.</p>}
    {state.pixKey && <p className="billing-pix">Chave PIX para pagamento: <strong>{state.pixKey}</strong>. Após pagar, solicite a confirmação ao professor.</p>}
    <div className="billing-list">{state.invoices.map(invoice=><BillingInvoice key={invoice.id} invoice={invoice} />)}</div>
    {state.nextCursor && <Button variant="outline" disabled={state.loading} onClick={()=>void load(state.nextCursor)}>Mais mensalidades</Button>}
  </section>
}
