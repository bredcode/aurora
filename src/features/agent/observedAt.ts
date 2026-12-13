/**
 * 확인 시각(observedAt) 값 정규화 — D-079
 *
 * 서버 계약은 그대로다: `resultPayload.observedAt`은 `YYYY-MM-DDTHH:MM`(브라우저 현지 시각)
 * 문자열 또는 null. 화면 입력만 사람이 타이핑하기 쉬운 텍스트(`YYYY-MM-DD HH:MM`)로 받고,
 * 저장·전송 전에 아래 `normalizeObservedAt`으로 한 형식으로 모은다.
 */

const CANONICAL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/
const LOOSE = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})[T ](\d{1,2}):(\d{1,2})(?::\d{1,2})?$/
const COMPACT = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})$/

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function build(year: number, month: number, day: number, hour: number, minute: number): string {
  // 실재하는 날짜·시각인지 확인한다(2월 30일, 24시, 60분 거절).
  const probe = new Date(year, month - 1, day, hour, minute, 0, 0)
  if (
    probe.getFullYear() !== year ||
    probe.getMonth() !== month - 1 ||
    probe.getDate() !== day ||
    probe.getHours() !== hour ||
    probe.getMinutes() !== minute
  ) {
    return ''
  }
  return `${year}-${pad2(month)}-${pad2(day)}T${pad2(hour)}:${pad2(minute)}`
}

/** 현재 시각을 서버가 받는 형식(`YYYY-MM-DDTHH:MM`, 현지 시각)으로 만든다. */
export function toObservedAtValue(date: Date): string {
  return (
    `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}` +
    `T${pad2(date.getHours())}:${pad2(date.getMinutes())}`
  )
}

/**
 * 입력란에 보여 줄 값. 정규 형식이면 `YYYY-MM-DD HH:MM`, 아니면 받은 문자열을 그대로 둔다
 * (임시 저장소에 남아 있는 예전 값도 읽을 수 있게 한다).
 */
export function formatObservedAtInput(value: string): string {
  const match = value.trim().match(CANONICAL)
  if (!match) return value
  return `${match[1]}-${match[2]}-${match[3]} ${match[4]}:${match[5]}`
}

/**
 * 사람이 친 값을 서버 형식으로 정규화한다. 알아볼 수 없거나 실재하지 않는 값이면 빈 문자열을
 * 돌려주어 호출 쪽이 마지막으로 유효한 값을 유지하게 한다.
 */
export function normalizeObservedAt(raw: string): string {
  const text = raw.trim()
  if (!text) return ''

  const canonical = text.match(CANONICAL)
  if (canonical) {
    return build(Number(canonical[1]), Number(canonical[2]), Number(canonical[3]), Number(canonical[4]), Number(canonical[5]))
  }

  const loose = text.match(LOOSE)
  if (loose) {
    return build(Number(loose[1]), Number(loose[2]), Number(loose[3]), Number(loose[4]), Number(loose[5]))
  }

  const compact = text.match(COMPACT)
  if (compact) {
    return build(Number(compact[1]), Number(compact[2]), Number(compact[3]), Number(compact[4]), Number(compact[5]))
  }

  return ''
}
