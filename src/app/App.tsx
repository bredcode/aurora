import { lazy } from 'react'
import { BrowserRouter, Route, Routes } from 'react-router-dom'
import { AppShell } from './AppShell'
import { NotFoundPage } from './NotFoundPage'
import { Providers } from './Providers'
import { HomePage } from '../features/home/HomePage'

// The home is what a phone opens; every other screen arrives when it is visited (A45).
const LoginPage = lazy(() => import('../features/auth/LoginPage').then((m) => ({ default: m.LoginPage })))
const AgentPage = lazy(() => import('../features/agent/AgentPage').then((m) => ({ default: m.AgentPage })))
const AppsPage = lazy(() => import('../features/apps/AppsPage').then((m) => ({ default: m.AppsPage })))
const PlanningPage = lazy(() => import('../features/planning/PlanningPage').then((m) => ({ default: m.PlanningPage })))
const MemoryPage = lazy(() => import('../features/memory/MemoryPage').then((m) => ({ default: m.MemoryPage })))
const LearningPage = lazy(() => import('../features/learning/LearningPage').then((m) => ({ default: m.LearningPage })))
const ChatPage = lazy(() => import('../features/chat/ChatPage').then((m) => ({ default: m.ChatPage })))
const WorkspacesPage = lazy(() => import('../features/workspaces/WorkspacesPage').then((m) => ({ default: m.WorkspacesPage })))
const AgentsPage = lazy(() => import('../features/agents/AgentsPage').then((m) => ({ default: m.AgentsPage })))
const MeetingRoomPage = lazy(() => import('../features/meeting/MeetingRoomPage').then((m) => ({ default: m.MeetingRoomPage })))
const TasksPage = lazy(() => import('../features/tasks/TasksPage').then((m) => ({ default: m.TasksPage })))
const GoalsPage = lazy(() => import('../features/goals/GoalsPage').then((m) => ({ default: m.GoalsPage })))
const CollaborationPage = lazy(() => import('../features/collaboration/CollaborationPage').then((m) => ({ default: m.CollaborationPage })))
const ReportsPage = lazy(() => import('../features/reports/ReportsPage').then((m) => ({ default: m.ReportsPage })))
const ApprovalsPage = lazy(() => import('../features/approvals/ApprovalsPage').then((m) => ({ default: m.ApprovalsPage })))
const NotificationsPage = lazy(() => import('../features/notifications/NotificationsPage').then((m) => ({ default: m.NotificationsPage })))
const OpsPage = lazy(() => import('../features/ops/OpsPage').then((m) => ({ default: m.OpsPage })))
const DevelopmentPage = lazy(() => import('../features/development/DevelopmentPage').then((m) => ({ default: m.DevelopmentPage })))
const SettingsPage = lazy(() => import('../features/settings/SettingsPage').then((m) => ({ default: m.SettingsPage })))
const MigrationPage = lazy(() => import('../features/migration/MigrationPage').then((m) => ({ default: m.MigrationPage })))
const NoticesPage = lazy(() => import('../features/notices/NoticesPage').then((m) => ({ default: m.NoticesPage })))
const EntriesPage = lazy(() => import('../features/entries/EntriesPage').then((m) => ({ default: m.EntriesPage })))

/**
 * Route table for the 15 admin menus (§12.1) plus the pages that already
 * existed. `/planning`, `/learning` and `/agent` keep their own screens; no
 * route redirects away from a page that still has work to do.
 */
export function App() {
  return (
    <BrowserRouter>
      <Providers>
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
            {/* AI-facing and P4/P5 screens. */}
            <Route path="login" element={<LoginPage />} />
            <Route path="agent" element={<AgentPage />} />
            <Route path="planning" element={<PlanningPage />} />
            <Route path="learning" element={<LearningPage />} />
            <Route path="migration" element={<MigrationPage />} />
            <Route path="notices" element={<NoticesPage />} />
            <Route path="entries" element={<EntriesPage />} />
            <Route path="*" element={<NotFoundPage />} />
          </Route>
        </Routes>
      </Providers>
    </BrowserRouter>
  )
}
