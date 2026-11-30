import { useState } from 'react'
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom'
import Eyebrow from '../../components/ui/Eyebrow'
import Button from '../../components/ui/Button'
import { useAuth } from '../../context/AuthContext'
import TurnstileWidget from '../../components/security/TurnstileWidget'
import StatePanel from '../../components/ui/StatePanel'
import { loginDestination } from '../../utils/loginDestination'
import './AuthPage.css'

export default function Login({ administrative = false }) {
  const [form, setForm] = useState({ email: '', password: '' })
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [turnstileToken, setTurnstileToken] = useState('')
  const [challengeKey, setChallengeKey] = useState(0)
  const { signIn, status, user } = useAuth()
  const location = useLocation()
  const navigate = useNavigate()
  const params = new URLSearchParams(location.search)

  async function handleSubmit(event) {
    event.preventDefault()
    setError('')
    setSubmitting(true)
    try {
      const user = await signIn({ ...form, turnstileToken })
      navigate(loginDestination(user.role, location.search), { replace: true })
    } catch (requestError) {
      setError(requestError.message)
      setTurnstileToken('')
      setChallengeKey((current) => current + 1)
    } finally {
      setSubmitting(false)
    }
  }

  const registerSearch = new URLSearchParams()
  for (const key of ['redirect', 'slotId']) if (params.get(key)) registerSearch.set(key, params.get(key))

  if (status === 'loading') return <main className="auth-page"><StatePanel title="Verificando acesso..." /></main>
  if (status === 'authenticated') return <Navigate replace to={loginDestination(user.role, location.search)} />

  return (
    <main className="auth-page">
      <div className="auth-shell">
        <section className="auth-intro">
          <Eyebrow>{administrative ? 'Área administrativa' : 'Área do aluno'}</Eyebrow>
          <h1>{administrative ? 'Acesse o painel do professor.' : 'Entre para continuar sua jornada.'}</h1>
          <p>{administrative ? 'Entre com sua conta administrativa para gerenciar a agenda e os leads.' : 'Acesse suas aulas e reserve seu próximo horário.'}</p>
        </section>
        <section className="auth-card" aria-labelledby="login-title">
          <h2 id="login-title">{administrative ? 'Entrada administrativa' : 'Entrar'}</h2>
          <form className="auth-form" onSubmit={handleSubmit}>
            <div className="form-field"><label htmlFor="login-email">E-mail</label><input autoComplete="email" id="login-email" name="email" onChange={(event) => setForm({ ...form, email: event.target.value })} required type="email" value={form.email} /></div>
            <div className="form-field"><label htmlFor="login-password">Senha</label><input autoComplete="current-password" id="login-password" minLength="8" name="password" onChange={(event) => setForm({ ...form, password: event.target.value })} required type="password" value={form.password} /></div>
            <Link className="auth-form__forgot" to="/forgot-password">Esqueci minha senha</Link>
            <TurnstileWidget action="login" key={challengeKey} onError={() => setError('Não foi possível validar a proteção antibot.')} onVerify={setTurnstileToken} />
            {error && <p className="form-error" role="alert">{error}</p>}
            <Button disabled={submitting || !turnstileToken} type="submit">{submitting ? 'Entrando...' : 'Entrar'}</Button>
          </form>
          {administrative ? <p className="auth-card__alternate"><Link to="/">Voltar ao site</Link></p> : <p className="auth-card__alternate">Ainda não tem uma conta? <Link to={`/cadastro${registerSearch.size ? `?${registerSearch}` : ''}`}>Cadastre-se</Link></p>}
        </section>
      </div>
    </main>
  )
}

