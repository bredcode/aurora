import { BrowserRouter, Route, Routes } from 'react-router-dom'
import { AppShell } from './AppShell'
import { NotFoundPage } from './NotFoundPage'
import { HomePage } from '../features/home/HomePage'
import { LoginPage } from '../features/auth/LoginPage'
import { AgentPage } from '../features/agent/AgentPage'
import { AppsPage } from '../features/apps/AppsPage'
import { PlanningPage } from '../features/planning/PlanningPage'
import { MemoryPage } from '../features/memory/MemoryPage'
import { LearningPage } from '../features/learning/LearningPage'

export function App() {
  return (
    <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Routes>
        <Route element={<AppShell />}>
          <Route index element={<HomePage />} />
          <Route path="login" element={<LoginPage />} />
          <Route path="agent" element={<AgentPage />} />
          <Route path="apps" element={<AppsPage />} />
          <Route path="planning" element={<PlanningPage />} />
          <Route path="memory" element={<MemoryPage />} />
          <Route path="learning" element={<LearningPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Routes>
    </BrowserRouter>
  )
}
