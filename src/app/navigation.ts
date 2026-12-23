/**
 * Every screen in one place, so the shell, the menu search and the favourites list
 * cannot drift apart.
 *
 * All 15 menus of §12.1 and the tools stay reachable. Since A45 they are grouped by
 * how often a person needs them, not by subsystem: the daily screens come first and
 * the screens that exist for setup, agents or a one-time migration are folded under
 * "가끔 쓰는 화면".
 */
export interface NavItem {
  path: string
  label: string
  hint: string
  group: NavGroup
  /** True for the 15 required §12.1 menus. */
  adminMenu: boolean
}

export const NAV_GROUPS = ['매일', 'AI와 자료', '관리', '도구', '가끔 쓰는 화면'] as const
export type NavGroup = (typeof NAV_GROUPS)[number]

/** Folded until it is opened: these are setup, agent-side or one-time screens. */
export const FOLDED_GROUP: NavGroup = '가끔 쓰는 화면'

export const NAV_ITEMS: NavItem[] = [
  { path: '/home', label: '홈', hint: '할 일·새 결과·진행 상황', group: '매일', adminMenu: true },
  { path: '/chat', label: '대화', hint: '새 일 시키기·답장', group: '매일', adminMenu: true },
  { path: '/tasks', label: '업무', hint: '진행·결과·멈춘 업무', group: '매일', adminMenu: true },
  { path: '/approvals', label: '승인', hint: '결과 승인·AI 질문', group: '매일', adminMenu: true },
  { path: '/reports', label: '보고서', hint: '결과 원문·출처·내려받기', group: '매일', adminMenu: true },
  { path: '/notifications', label: '알림', hint: '실패·멈춤·긴급 소식', group: '매일', adminMenu: true },

  { path: '/agents', label: 'AI 인력', hint: '누가 무엇을 하는지', group: 'AI와 자료', adminMenu: true },
  { path: '/memory', label: '기억', hint: 'AI가 기억하는 내용', group: 'AI와 자료', adminMenu: true },
  { path: '/goals', label: '목표', hint: '목표 수치와 현재 값', group: 'AI와 자료', adminMenu: true },
  { path: '/workspaces', label: '워크스페이스', hint: '분야와 프로젝트', group: 'AI와 자료', adminMenu: true },

  { path: '/ops', label: '관제', hint: '시스템 상태·백업·용량', group: '관리', adminMenu: true },
  { path: '/apps', label: '앱 연결', hint: 'AI가 쓰는 앱과 계정', group: '관리', adminMenu: true },
  { path: '/settings', label: '설정', hint: '긴급 정지·화면·알림 시간', group: '관리', adminMenu: true },

  { path: '/collaboration', label: '협업', hint: 'AI끼리 나눈 메시지', group: '가끔 쓰는 화면', adminMenu: true },
  { path: '/development', label: '개발', hint: '배포 점검 기록', group: '가끔 쓰는 화면', adminMenu: true },
]

/** Pages that exist and stay reachable without being one of the 15 menus. */
export const TOOL_ITEMS: NavItem[] = [
  { path: '/entries', label: '응모 리스트', hint: '응모·당첨 현황', group: '도구', adminMenu: false },
  { path: '/meeting-room', label: '회의실', hint: '지금 자리에 있는 AI', group: 'AI와 자료', adminMenu: false },
  { path: '/notices', label: '공지·회신', hint: '전체 공지와 답', group: 'AI와 자료', adminMenu: false },
  { path: '/planning', label: '기획·검증', hint: '계획의 업무 순서', group: '가끔 쓰는 화면', adminMenu: false },
  { path: '/learning', label: '학습·평가', hint: '개선 제안과 평가', group: '가끔 쓰는 화면', adminMenu: false },
  { path: '/agent', label: 'AI 워커', hint: 'AI가 업무를 받는 화면', group: '가끔 쓰는 화면', adminMenu: false },
  { path: '/migration', label: '이관·전환', hint: '예전 시스템 옮기기', group: '가끔 쓰는 화면', adminMenu: false },
]

export const ALL_ITEMS: NavItem[] = [...NAV_ITEMS, ...TOOL_ITEMS]

export function menuByPath(path: string): NavItem | undefined {
  return ALL_ITEMS.find((item) => item.path === path)
}

/** Case-insensitive search over the label, hint and path of every menu. */
export function searchMenus(query: string): NavItem[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return []
  return ALL_ITEMS.filter((item) => {
    return (
      item.label.toLowerCase().includes(needle) ||
      item.hint.toLowerCase().includes(needle) ||
      item.path.toLowerCase().includes(needle)
    )
  })
}
