import { Navigate, Outlet } from 'react-router-dom'
import StatePanel from '../components/ui/StatePanel'
import { useAuth } from '../context/AuthContext'

export default function RequireAdmin() {
  const { status, user } = useAuth()
  if (status === 'loading') return <main className="admin-gate"><StatePanel title="Verificando acesso..." /></main>
  if (status !== 'authenticated') return <Navigate replace to="/admin/login" />
  if (user.role !== 'ADMIN') return <Navigate replace to="/minhas-aulas" />
  return <Outlet />
}
