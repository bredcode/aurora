/**
 * 확인 시각 입력 — D-076
 *
 * 기존 `input type="datetime-local"`은 사람이 세그먼트를 클릭해야 하고, 자동화·키보드
 * 입력으로는 값이 들어가지 않는 사례가 확인됐다(2026-12-13). 그래서 /agent에서는
 * 텍스트 입력(`YYYY-MM-DD HH:MM` 또는 `YYYYMMDDHHMM`)과 `지금` 버튼을 함께 제공하고,
 * 넘겨주는 값은 서버 계약과 같은 `YYYY-MM-DDTHH:MM`으로 정규화한다.
 */
import { useEffect, useRef, useState } from 'react'
import { formatObservedAtInput, normalizeObservedAt, toObservedAtValue } from './observedAt'

interface Props {
  id: string
  name: string
  value: string
  onChange: (next: string) => void
  describedBy?: string
}

export function ObservedAtField({ id, name, value, onChange, describedBy }: Props) {
  const [text, setText] = useState(() => formatObservedAtInput(value))
  const lastValue = useRef(value)

  // 바깥(임시 저장 복원·초안 초기화·다른 화면)에서 값이 바뀌면 표시를 따라간다.
  useEffect(() => {
    if (value !== lastValue.current) {
      lastValue.current = value
      setText(formatObservedAtInput(value))
    }
  }, [value])

  function handleChange(raw: string) {
    setText(raw)
    const canonical = normalizeObservedAt(raw)
    if (canonical) {
      lastValue.current = canonical
      onChange(canonical)
    } else if (!raw.trim()) {
      lastValue.current = ''
      onChange('')
    }
  }

  function handleBlur() {
    const canonical = normalizeObservedAt(text)
    if (!canonical) {
      // 알아볼 수 없는 값은 마지막으로 유효했던 값으로 되돌린다(초안은 그대로).
      setText(formatObservedAtInput(value))
      return
    }
    lastValue.current = canonical
    setText(formatObservedAtInput(canonical))
    if (canonical !== value) onChange(canonical)
  }

  function handleNow() {
    const now = toObservedAtValue(new Date())
    lastValue.current = now
    setText(formatObservedAtInput(now))
    onChange(now)
  }

  return (
    <div className="btn-row">
      <input
        id={id}
        name={name}
        className="input"
        type="text"
        inputMode="numeric"
        autoComplete="off"
        spellCheck={false}
        placeholder="YYYY-MM-DD HH:MM"
        value={text}
        onChange={(event) => handleChange(event.target.value)}
        onBlur={handleBlur}
        aria-describedby={describedBy}
      />
      <button type="button" className="btn" onClick={handleNow}>
        지금
      </button>
    </div>
  )
}
