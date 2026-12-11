import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { PlanSubmitCard } from '../../src/features/agent/PlanSubmitCard'
import type { RpcClient, TaskSummary } from '../../src/lib/auroraApi'
const task: TaskSummary = { id: 'plan1', title: '기획', kind: 'PLAN', status: 'claimed', priority: 60,
  claimedBy: 'agent1', assignedTo: 'agent1', lockedUntil: '2099-01-01', dueAt: null, payload: {},
  objective: '목표', version: 2, createdAt: '', updatedAt: '' }
describe('PLAN HTML form', () => {
  it('submits the typed graph through v1_submit_plan without direct API input', async () => {
    const user = userEvent.setup()
    const rpc = vi.fn().mockResolvedValue({ data: { ok: true, code: 'OK', message: 'OK', data: { createdCount: 1, reportId: 'r1' } }, error: null })
    const onSubmitted = vi.fn().mockResolvedValue(undefined)
    render(<PlanSubmitCard client={{ rpc } as unknown as RpcClient} task={task} identity={{ userId: 'u1', taskId: 'plan1' }} enabled onSubmitted={onSubmitted} />)
    await user.type(screen.getByLabelText('업무 제목'), '조사')
    await user.type(screen.getByLabelText('구체적인 업무 지시'), '원문 확인')
    await user.click(screen.getByRole('button', { name: '계획 등록' }))
    expect(rpc).toHaveBeenCalledWith('v1_submit_plan', expect.objectContaining({
      p_task_id: 'plan1', p_expected_version: 2, p_task_graph: expect.objectContaining({
        goal: '목표', nodes: [expect.objectContaining({ key: 'task-1', title: '조사', objective: '원문 확인' })],
      }),
    }))
    expect(await screen.findByText(/계획 등록 완료/)).toBeInTheDocument()
    expect(onSubmitted).toHaveBeenCalledOnce()
  })
  it('does not submit an unclaimed plan', () => {
    render(<PlanSubmitCard client={null} task={task} identity={{ userId: 'u2', taskId: 'plan1' }} enabled={false} onSubmitted={vi.fn()} />)
    expect(screen.getByRole('button', { name: '계획 등록' })).toBeDisabled()
  })
})
