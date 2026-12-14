/**
 * The 15 admin menus of §12.1, in one place so the shell, the menu search and
 * the favourites list cannot drift apart. `/planning`, `/learning` and `/agent`
 * stay reachable as tools: they are real pages, not redirects.
 */
export interface NavItem {
  path: string
  label: string
  hint: string
  group: string
  /** True for the 15 required §12.1 menus. */
  adminMenu: boolean
}

export const NAV_ITEMS: NavItem[] = [
  { path: '/home', label: '홈', hint: '브리핑·변화·실패·승인', group: '오늘', adminMenu: true },
  { path: '/chat', label: '대화', hint: '통합 비동기 채팅', group: '오늘', adminMenu: true },

  { path: '/workspaces', label: '워크스페이스', hint: '분야·프로젝트·권한', group: '일', adminMenu: true },
  { path: '/goals', label: '목표', hint: 'KPI·기준선·측정', group: '일', adminMenu: true },
  { path: '/tasks', label: '업무', hint: '대기열·선행·검수·취소', group: '일', adminMenu: true },
  { path: '/approvals', label: '승인', hint: 'payload·만료·감사', group: '일', adminMenu: true },

  { path: '/reports', label: '보고서', hint: '원본·출처·내보내기', group: '기록', adminMenu: true },
  { path: '/memory', label: '기억', hint: '스코프·사실·버전', group: '기록', adminMenu: true },

  { path: '/agents', label: 'AI 인력', hint: '인격·능력·이력', group: '연결', adminMenu: true },
  { path: '/apps', label: '앱·바인딩', hint: '연결·가용·EOS', group: '연결', adminMenu: true },
  { path: '/collaboration', label: '협업', hint: '메시지·반론·정정', group: '연결', adminMenu: true },

  { path: '/notifications', label: '알림', hint: '중요도·확인·묶음', group: '시스템', adminMenu: true },
  { path: '/ops', label: '관제', hint: '지표·장애·무료 용량', group: '시스템', adminMenu: true },
  { path: '/development', label: '개발', hint: 'PR·CI·배포·원복', group: '시스템', adminMenu: true },
  { path: '/settings', label: '설정', hint: '정책·정지·테마·즐겨찾기', group: '시스템', adminMenu: true },
]

/** Pages that exist and stay reachable without being one of the 15 menus. */
export const TOOL_ITEMS: NavItem[] = [
  { path: '/meeting-room', label: '에이전트 회의실', hint: '좌석·선점·담당 업무', group: '도구', adminMenu: false },
  { path: '/agent', label: 'AI 워커', hint: 'Pull · Claim · Submit', group: '도구', adminMenu: false },
  { path: '/planning', label: '기획·검증', hint: 'PLAN DAG·검증', group: '도구', adminMenu: false },
  { path: '/learning', label: '학습·평가', hint: '제안·원복·성과', group: '도구', adminMenu: false },
  { path: '/migration', label: '이관·전환', hint: '읽기 전용 수집·비교·단위 전환', group: '도구', adminMenu: false },
  { path: '/notices', label: '공지·회신', hint: '전체 공지·회신·재공지', group: '도구', adminMenu: false },
]

export const NAV_GROUPS = ['오늘', '일', '기록', '연결', '시스템', '도구'] as const

export function menuByPath(path: string): NavItem | undefined {
  return [...NAV_ITEMS, ...TOOL_ITEMS].find((item) => item.path === path)
}

/** Case-insensitive search over the label, hint and path of every menu. */
export function searchMenus(query: string): NavItem[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return []
  return [...NAV_ITEMS, ...TOOL_ITEMS].filter((item) => {
    return (
      item.label.toLowerCase().includes(needle) ||
      item.hint.toLowerCase().includes(needle) ||
      item.path.toLowerCase().includes(needle)
    )
  })
}
