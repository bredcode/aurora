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
import { ChatPage } from '../features/chat/ChatPage'
import { WorkspacesPage } from '../features/workspaces/WorkspacesPage'
import { AgentsPage } from '../features/agents/AgentsPage'
import { MeetingRoomPage } from '../features/meeting/MeetingRoomPage'
import { TasksPage } from '../features/tasks/TasksPage'
import { GoalsPage } from '../features/goals/GoalsPage'
import { CollaborationPage } from '../features/collaboration/CollaborationPage'
import { ReportsPage } from '../features/reports/ReportsPage'
import { ApprovalsPage } from '../features/approvals/ApprovalsPage'
import { NotificationsPage } from '../features/notifications/NotificationsPage'
import { OpsPage } from '../features/ops/OpsPage'
import { DevelopmentPage } from '../features/development/DevelopmentPage'
import { SettingsPage } from '../features/settings/SettingsPage'
import { MigrationPage } from '../features/migration/MigrationPage'
import { NoticesPage } from '../features/notices/NoticesPage'

/**
 * Route table for the 15 admin menus (§12.1) plus the pages that already
 * existed. `/planning`, `/learning` and `/agent` keep their own screens; no
 * route redirects away from a page that still has work to do.
 */
export function App() {
  return (
    <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Routes>
        <Route element={<AppShell />}>
          <Route index element={<HomePage />} />
          <Route path="home" element={<HomePage />} />
          <Route path="chat" element={<ChatPage />} />
          <Route path="workspaces" element={<WorkspacesPage />} />
          <Route path="agents" element={<AgentsPage />} />
          <Route path="meeting-room" element={<MeetingRoomPage />} />
          <Route path="apps" element={<AppsPage />} />
          <Route path="tasks" element={<TasksPage />} />
          <Route path="goals" element={<GoalsPage />} />
          <Route path="collaboration" element={<CollaborationPage />} />
          <Route path="reports" element={<ReportsPage />} />
          <Route path="memory" element={<MemoryPage />} />
          <Route path="approvals" element={<ApprovalsPage />} />
          <Route path="notifications" element={<NotificationsPage />} />
          <Route path="ops" element={<OpsPage />} />
          <Route path="development" element={<DevelopmentPage />} />
          <Route path="settings" element={<SettingsPage />} />
          {/* Existing AI-facing and P4/P5 screens, unchanged. */}
          <Route path="login" element={<LoginPage />} />
          <Route path="agent" element={<AgentPage />} />
          <Route path="planning" element={<PlanningPage />} />
          <Route path="learning" element={<LearningPage />} />
          <Route path="migration" element={<MigrationPage />} />
          <Route path="notices" element={<NoticesPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Routes>
    </BrowserRouter>
  )
}
