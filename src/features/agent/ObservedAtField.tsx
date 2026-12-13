/**
 * 확인 시각 입력 — D-079
 *
 * 기존 `input type="datetime-local"`은 사람이 세그먼트를 클릭해야 하고, 자동화·키보드
 * 입력으로는 값이 들어가지 않는 사례가 확인됐다(2026-12-13). 그래서 /agent에서는
 * 텍스트 입력(`YYYY-MM-DD HH:MM` 또는 `YYYYMMDDHHMM`)과 `지금` 버튼을 함께 제공하고,
 * 넘겨주는 값은 서버 계약과 같은 `YYYY-MM-DDTHH:MM`으로 정규화한다.
 *
 * R1 리뷰(PR #46, 큐 풀 P2): 알아볼 수 없는 값을 blur 때 조용히 이전 값으로 되돌리면
 * 사용자는 자기가 친 값이 남았다고 오해하고, 제출은 예전 시각으로 나간다. 그래서
 * 지금은 친 글자를 그대로 두고 화면에 경고를 보이며, 초안 값은 비워(전송하지 않음) 둔다.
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
  const [invalid, setInvalid] = useState(false)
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
      setInvalid(false)
      lastValue.current = canonical
      onChange(canonical)
    } else if (!raw.trim()) {
      setInvalid(false)
      lastValue.current = ''
      onChange('')
    } else {
      // 알아볼 수 없는 값은 화면에 남기고 경고한다. 초안은 비워(전송하지 않음) 둔다.
      setInvalid(true)
      lastValue.current = ''
      onChange('')
    }
  }

  function handleBlur() {
    const canonical = normalizeObservedAt(text)
    if (!canonical) {
      if (text.trim()) {
        setInvalid(true)
        return
      }
      setInvalid(false)
      return
    }
    setInvalid(false)
    lastValue.current = canonical
    setText(formatObservedAtInput(canonical))
    if (canonical !== value) onChange(canonical)
  }

  function handleNow() {
    const now = toObservedAtValue(new Date())
    setInvalid(false)
    lastValue.current = now
    setText(formatObservedAtInput(now))
    onChange(now)
  }

  return (
    <div>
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
          aria-invalid={invalid || undefined}
        />
        <button type="button" className="btn" onClick={handleNow}>
          지금
        </button>
      </div>
      {invalid ? (
        <p className="error-text" role="alert">
          확인 시각 형식이 올바르지 않습니다. YYYY-MM-DD HH:MM(예: 2026-12-13 09:05)으로 적어 주세요. 이 값은
          전송되지 않으며, 고치기 전까지 확인 시각은 비어 있는 것으로 제출됩니다.
        </p>
      ) : null}
    </div>
  )
}
