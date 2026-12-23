import { beforeEach, describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { HomePage } from '../../src/features/home/HomePage'
import { AgentPage } from '../../src/features/agent/AgentPage'
import { LoginPage } from '../../src/features/auth/LoginPage'
import { SettingsPage } from '../../src/features/settings/SettingsPage'
import { draftKey, saveDraft, type ResultDraft } from '../../src/features/agent/draftStorage'

const OTHER_DRAFT: ResultDraft = {
  title: '다른 계정의 초안',
  body: '이 값이 보이면 격리가 깨진 것입니다',
  sourceUrl: '',
  observedAt: '',
  unknowns: '',
  completion: 'complete',
}

describe('P0 pages', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  it('home shows no number before the server answered', () => {
    render(
      <MemoryRouter>
        <HomePage />
      </MemoryRouter>,
    )
    expect(screen.getByRole('heading', { level: 1, name: '오늘' })).toBeInTheDocument()
    expect(screen.queryByText(/할 일이 없습니다|할 일 \d+건/)).not.toBeInTheDocument()
  })

  it('settings states what does not work yet, signed in or not', () => {
    render(
      <MemoryRouter>
        <SettingsPage />
      </MemoryRouter>,
    )
    const status = screen.getByRole('region', { name: '시스템 상태' })
    expect(within(status).getByText('아직 안 되는 것')).toBeInTheDocument()
    expect(within(status).getByText(/왕복 검증 — 기록된 증거 0건/)).toBeInTheDocument()
    // CI is configured, and its result is read where it is recorded.
    expect(within(status).getByText('구성됨')).toBeInTheDocument()
    expect(within(status).getByText(/GitHub Actions에서 확인합니다/)).toBeInTheDocument()
  })

  it('agent page labels every field and keeps server actions disabled in P0', () => {
    render(<AgentPage />)
    expect(screen.getByLabelText(/결과 제목/)).toBeInTheDocument()
    expect(screen.getByLabelText(/결과 내용/)).toBeInTheDocument()
    expect(screen.getByLabelText('원문 URL')).toBeInTheDocument()
    expect(screen.getByLabelText('확인 시각')).toBeInTheDocument()
    expect(screen.getByLabelText('미확인 항목')).toBeInTheDocument()
    expect(screen.getByLabelText('완료 상태')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '결과 제출' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '작업 가져오기' })).toBeDisabled()
  })

  it('agent page only enables the local draft save once required fields are filled', async () => {
    const user = userEvent.setup()
    render(<AgentPage />)

    const save = screen.getByRole('button', { name: '브라우저에 임시 저장' })
    expect(save).toBeDisabled()

    await user.type(screen.getByLabelText(/결과 제목/), '공식 무료 정책 확인 2건')
    await user.type(screen.getByLabelText(/결과 내용/), '확인한 사실과 미확인을 구분해 적음')
    expect(save).toBeEnabled()

    await user.click(save)
    const stored = window.localStorage.getItem(draftKey({ userId: 'anonymous', taskId: 'unassigned' }))
    expect(stored).toContain('공식 무료 정책 확인 2건')
    expect(screen.getByRole('status')).toHaveTextContent('이 브라우저에 임시 저장했습니다. 아직 제출한 것은 아닙니다.')
  })

  it('agent draft is scoped to the account and task, not shared by the origin', async () => {
    saveDraft({ userId: 'user-b', taskId: 'task-1' }, OTHER_DRAFT)

    const { unmount } = render(<AgentPage userId="user-a" taskId="task-1" />)
    expect(screen.getByLabelText(/결과 제목/)).toHaveValue('')
    expect(screen.getByRole('status')).toHaveTextContent('아직 저장된 임시 결과가 없습니다')
    unmount()

    render(<AgentPage userId="user-b" taskId="task-1" />)
    expect(await screen.findByDisplayValue('다른 계정의 초안')).toBeInTheDocument()
  })

  it('login explains the disabled state when public Supabase config is absent', () => {
    render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>,
    )
    expect(screen.getByText(/Supabase 공개 설정이 없어 비활성 상태입니다/)).toBeInTheDocument()
    expect(screen.getByLabelText(/이메일/)).toBeDisabled()
    expect(screen.getByRole('button', { name: '로그인' })).toBeDisabled()
  })
})
