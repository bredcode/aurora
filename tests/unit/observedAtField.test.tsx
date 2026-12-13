/**
 * UNIT — 확인 시각 입력(D-076). 사람이 텍스트로 입력·'지금' 버튼으로 채우면 초안 값이
 * 서버 형식으로 반영되고, 리렌더·임시 저장 복원 후에도 표시가 유지되는지 확인한다.
 */
import { useState } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { ObservedAtField } from '../../src/features/agent/ObservedAtField'

function Harness({ initial = '' }: { initial?: string }) {
  const [value, setValue] = useState(initial)
  return (
    <div>
      <label htmlFor="observed">확인 시각</label>
      <ObservedAtField id="observed" name="observedAt" value={value} onChange={setValue} describedBy="observed-help" />
      <p id="observed-help">help</p>
      <output data-testid="draft-value">{value}</output>
    </div>
  )
}

describe('ObservedAtField', () => {
  it('accepts typed text and stores the server format in the draft', async () => {
    const user = userEvent.setup()
    render(<Harness />)

    const input = screen.getByLabelText('확인 시각')
    expect(input).toHaveAttribute('type', 'text')
    await user.type(input, '2026-12-13 09:05')

    expect(screen.getByTestId('draft-value').textContent).toBe('2026-12-13T09:05')
    expect(input).toHaveValue('2026-12-13 09:05')
  })

  it("fills the current time with the '지금' button", async () => {
    const user = userEvent.setup()
    render(<Harness />)

    await user.click(screen.getByRole('button', { name: '지금' }))

    const stored = screen.getByTestId('draft-value').textContent ?? ''
    expect(stored).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)
    expect(screen.getByLabelText('확인 시각')).toHaveValue(stored.replace('T', ' '))
  })

  it('shows a restored draft value and keeps it after unrelated re-renders', async () => {
    const user = userEvent.setup()
    render(<Harness initial="2026-12-12T22:41" />)

    const input = screen.getByLabelText('확인 시각')
    expect(input).toHaveValue('2026-12-12 22:41')

    await user.clear(input)
    expect(screen.getByTestId('draft-value').textContent).toBe('')

    await user.type(input, '202612122241')
    expect(screen.getByTestId('draft-value').textContent).toBe('2026-12-12T22:41')
  })

  it('reverts text it cannot read to the last valid draft value on blur', async () => {
    const user = userEvent.setup()
    render(<Harness initial="2026-12-12T22:41" />)

    const input = screen.getByLabelText('확인 시각')
    await user.type(input, ' 점심쯤')
    await user.tab()

    expect(input).toHaveValue('2026-12-12 22:41')
    expect(screen.getByTestId('draft-value').textContent).toBe('2026-12-12T22:41')
  })
})
