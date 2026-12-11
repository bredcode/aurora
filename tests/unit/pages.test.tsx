import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { HomePage } from '../../src/features/home/HomePage'
import { AgentPage } from '../../src/features/agent/AgentPage'
import { LoginPage } from '../../src/features/auth/LoginPage'

describe('P0 pages', () => {
  it('home states what does not work yet instead of claiming a live system', () => {
    render(
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <HomePage />
      </MemoryRouter>,
    )
    expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument()
    expect(screen.getByText('아직 안 되는 것')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'AI 워커 화면 열기' })).toHaveAttribute('href', '/agent')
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
    const stored = window.localStorage.getItem('aurora.agent.result-draft.v1')
    expect(stored).toContain('공식 무료 정책 확인 2건')
    expect(screen.getByRole('status')).toHaveTextContent('이 브라우저에 임시 저장했습니다')
  })

  it('login explains the disabled state when public Supabase config is absent', () => {
    render(
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <LoginPage />
      </MemoryRouter>,
    )
    expect(screen.getByText(/Supabase 공개 설정이 없어 비활성 상태입니다/)).toBeInTheDocument()
    expect(screen.getByLabelText(/이메일/)).toBeDisabled()
    expect(screen.getByRole('button', { name: '로그인' })).toBeDisabled()
  })
})
