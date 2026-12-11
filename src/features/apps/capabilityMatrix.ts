/**
 * The 12 checks of `docs/APP_CAPABILITY_MATRIX.md` (§9.2).
 *
 * The matrix itself is a document with evidence; this page only lists what has
 * to be measured and how a verdict may be written. Nothing here marks an app as
 * verified — only an evidence row in the document can do that.
 */
export interface CapabilityCheck {
  code: string
  label: string
  meaning: string
}

export const CAPABILITY_CHECKS: CapabilityCheck[] = [
  { code: 'FREE', label: '공식 무료 정책', meaning: '공식 URL·확인일·제한·미확인을 기록' },
  { code: 'SCHED', label: '자체 반복 예약', meaning: '실제 예약 UI/실행 기록, 지원 안 함/미확인' },
  { code: 'LOGIN', label: '운영센터 로그인', meaning: '개별 인증 성공/실패, MFA 필요 여부' },
  { code: 'SESS', label: '세션 재사용', meaning: '다음 예약에서 로그인 유지·만료 처리' },
  { code: 'HTML', label: 'HTML 버튼·폼', meaning: 'claim → submit 실제 기록' },
  { code: 'TEXT', label: '텍스트/JSON 읽기', meaning: '짧은 지침·복합 지침 수행 결과' },
  { code: 'MULTI', label: '연속 업무 처리', meaning: '서로 다른 저위험 업무 2건 완료 여부' },
  { code: 'HB', label: '하트비트/체크포인트', meaning: '실제 중간 제출 성공 여부' },
  { code: 'QUOTA', label: '한도 상태 전달', meaning: '직접 확인/보고/미확인' },
  { code: 'CONC', label: '독립 동시 실행', meaning: '계정 공유·제공사 정책 확인' },
  { code: 'EXT', label: '외부 대상 권한', meaning: '읽기/작성/미지원, 대상별 확인' },
  { code: 'FAIL', label: '앱 장애·종료', meaning: '오류 코드와 재시도·대체 가능 여부' },
]

export const CAPABILITY_VERDICTS = ['verified', 'failed', 'unsupported', 'not_tested'] as const

export const BINDING_REGISTRATION_NOTE =
  '바인딩 등록은 관리자 SQL 시드(supabase/seed/0002_app_bindings.sql.example)로 한 번 수행합니다. 앱 UI는 상태 조회·변경만 하며 표를 직접 쓰지 않습니다.'
