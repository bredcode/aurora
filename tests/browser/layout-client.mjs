// Imported only by the loopback Vite server that runs the signed-in layout smoke.
const at = '2026-12-12T15:51:00Z'
const title = '[자동 수정 R2] PR #42 리뷰 지적 검토 및 수정'
const agent = {
  id: 'fixture-agent', name: '나루', handle: 'naru', kind: 'agent', role: 'agent', status: 'active',
  capabilities: [], primaryTasks: [], secondaryTasks: [],
}
const thread = {
  id: 'thread-1', title: '업무 대화: ' + title, openTasks: 1, messageCount: 8, lastMessageAt: at,
  rootTask: { id: 'task-1', title, status: 'submitted' },
}
const data = {
  v1_whoami: { entity: { id: 'fixture-admin', role: 'admin', name: '테스트 관리자' } },
  v1_list_agents: { agents: [agent], count: 1 },
  v1_list_bindings: { bindings: [], count: 0 },
  v1_get_agent_detail: {
    agent, bindings: [], recentTasks: [], evaluations: [], memory: { total: 0, active: 0, disputed: 0 },
  },
  v1_list_threads: { threads: [thread], total: 1, nextOffset: null },
  v1_list_thread_messages: { messages: Array.from({ length: 8 }, (_, index) => ({
    id: 'message-' + index, kind: 'message', authorName: '나루', createdAt: at, summary: '검토 요청',
    text: '리뷰 지적 사항 검토 및 수정\nhttps://example.invalid/reviews/' + 'a'.repeat(120),
  })) },
}
const client = {
  auth: {
    getSession: async () => ({ data: { session: { user: { id: 'fixture-user' } } } }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
  },
  rpc: async (name) => ({
    data: name in data ? { ok: true, code: 'OK', data: data[name] } : { ok: false, code: 'NOT_AVAILABLE' },
  }),
}
export function getSupabaseClient() { return client }
