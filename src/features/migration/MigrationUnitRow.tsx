import { useState } from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'
import { auroraApi, type ApiEnvelope, type LegacyMigrationItem } from '../../lib/auroraApi'
import { formatTime } from '../agent/agentLabels'
import { taskStatusBadge, taskStatusLabel } from '../admin/labels'
import { Badge, CompactRow, DetailSheet, PermissionNote } from '../admin/ui'
import type { DetailSelection } from '../admin/useDetailSelection'
import {
  actionKindLabel,
  cutoverBlockerLabel,
  migrationStageBadge,
  migrationStageLabel,
} from './migrationLabels'

/**
 * One legacy work unit.
 *
 * The cutover button stays disabled until there is a reason and the person has
 * ticked "the legacy schedule for this unit is stopped". That checkbox is not
 * decoration: §14.2 forbids both sides running at once, and only a human can stop
 * the legacy side — this screen cannot. The server refuses the same request without
 * it (`LEGACY_STOP_UNCONFIRMED`), so the button and the rule agree.
 */
export function MigrationUnitRow({
  client,
  item,
  onChanged,
  unitDetail,
}: {
  client: SupabaseClient
  item: LegacyMigrationItem
  onChanged: () => void
  unitDetail: DetailSelection
}) {
  const [reason, setReason] = useState('')
  const [legacyStopped, setLegacyStopped] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<ApiEnvelope<unknown> | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const open = unitDetail.selectedId === item.id

  const blockers = item.approveBlockers ?? []
  const isActive = item.stage === 'active_in_aurora'
  const isRolledBack = item.stage === 'rolled_back'
  const comparison = item.latestComparison
  const canApprove = reason.trim().length > 0 && legacyStopped && !busy && !isRolledBack

  const run = async (action: 'approve' | 'rollback' | 'verify' | 'unverify') => {
    setBusy(true)
    setFailure(null)
    setMessage(null)
    try {
      const answer =
        action === 'approve'
          ? await auroraApi.approveCutoverUnit(client, {
              itemId: item.id,
              reason: reason.trim(),
              legacyStopped: true,
              expectedVersion: item.version,
            })
          : action === 'rollback'
            ? await auroraApi.rollbackCutoverUnit(client, {
                itemId: item.id,
                reason: reason.trim(),
                expectedVersion: item.version,
              })
            : await auroraApi.setLegacySourceVerified(client, {
                itemId: item.id,
                verified: action === 'verify',
              })

      if (answer.ok) {
        setMessage(answer.message || (action === 'approve' ? '전환했습니다.' : '기록했습니다.'))
        setReason('')
        setLegacyStopped(false)
        onChanged()
      } else {
        setFailure(answer)
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <li className="compact-item" aria-label={`이관 단위 ${item.title ?? item.sourceId}`}>
      <CompactRow
        bare
        title={item.title ?? item.sourceId}
        status={{ label: migrationStageLabel(item.stage), tone: migrationStageBadge(item.stage) }}
        meta={[
          item.sourceId,
          actionKindLabel(item.actionKind),
          item.effectKey ? `효과 키 ${item.effectKey}` : '외부 행동 키 없음',
        ]}
        open={open}
        onOpen={unitDetail.openFrom(item.id)}
      />

      {open ? (
        <DetailSheet
          eyebrow="이관 단위"
          title={item.title ?? item.sourceId}
          meta={`${actionKindLabel(item.actionKind)} · ${item.sourceId}`}
          badge={<Badge tone={migrationStageBadge(item.stage)}>{migrationStageLabel(item.stage)}</Badge>}
          onClose={unitDetail.close}
          returnFocusRef={unitDetail.triggerRef}
          footer={
            <div className="approval-actions">
              <button type="button" className="btn btn--primary btn--action" disabled={!canApprove} onClick={() => void run('approve')}>
                {busy ? '처리 중…' : isActive ? '전환 상태 다시 확인' : '단위 전환 승인'}
              </button>
              <button
                type="button"
                className="btn btn--ghost btn--action"
                disabled={busy || reason.trim().length === 0 || isRolledBack}
                onClick={() => void run('rollback')}
              >
                원복
              </button>
            </div>
          }
        >
          <p className="card-meta">
            효과 키{' '}
            {item.effectKey ? (
              <code className="code-inline">{item.effectKey}</code>
            ) : (
              '없음 — 외부 행동 키가 기록되지 않았습니다'
            )}
          </p>

          <p className="card-meta">
            출처 {item.sourceVerified ? '확인됨' : '미확인'} · 중앙 업무{' '}
            {item.taskId ? (
              <>
                <Badge tone={taskStatusBadge(item.taskStatus)}>{taskStatusLabel(item.taskStatus)}</Badge>
              </>
            ) : (
              '없음'
            )}
            {item.deadline ? ` · 레거시 기한 ${item.deadline}` : ''}
            {item.taskDueAt ? ` · 중앙 기한 ${formatTime(item.taskDueAt)}` : ''}
          </p>

          <p className="card-meta">
            {comparison
              ? `최근 비교 ${formatTime(comparison.comparedAt)} · ${comparison.result === 'match' ? '일치' : '불일치'} · 필드 ${comparison.fieldsMatched}/${comparison.fieldsCompared}${
                  comparison.differences.length > 0
                    ? ` · 다른 필드: ${comparison.differences.map((entry) => entry.field).join(', ')}`
                    : ''
                }`
              : '비교 운전 기록이 없습니다.'}
          </p>

          {failure ? (
            <div className="notice notice--warn" role="alert">
              <strong>{failure.code}</strong> · {failure.message}
            </div>
          ) : null}
          {message ? (
            <p className="notice" role="status">
              {message}
            </p>
          ) : null}

          <div className="field">
            <label className="label" htmlFor={`reason-${item.id}`}>
              전환·원복 사유
            </label>
            <input
              id={`reason-${item.id}`}
              className="input"
              value={reason}
              maxLength={500}
              onChange={(event) => setReason(event.target.value)}
              placeholder="예: 레거시 예약 22:00 중지 확인, 오로라에서 동일 업무 확인"
            />
          </div>

          <label className="checkbox" htmlFor={`stopped-${item.id}`}>
            <input
              id={`stopped-${item.id}`}
              type="checkbox"
              checked={legacyStopped}
              onChange={(event) => setLegacyStopped(event.target.checked)}
            />
            <span>이 단위의 레거시 예약을 실제로 멈춘 것을 확인했습니다.</span>
          </label>

          <button
            type="button"
            className="btn btn--ghost"
            disabled={busy || isRolledBack}
            onClick={() => void run(item.sourceVerified ? 'unverify' : 'verify')}
          >
            {item.sourceVerified ? '출처 미확인으로 되돌리기' : '출처 확인 기록'}
          </button>

          {isActive ? (
            <PermissionNote>
              이미 활성입니다. 다시 눌러도 새 업무나 새 외부 행동 키를 만들지 않습니다(중복 실행 0).
            </PermissionNote>
          ) : null}

          {!isActive && blockers.length > 0 ? (
            <PermissionNote>
              전환 전에 남은 조건: {blockers.map((code) => cutoverBlockerLabel(code)).join(' / ')}
            </PermissionNote>
          ) : null}

          {reason.trim().length === 0 || (!legacyStopped && !isActive) ? (
            <PermissionNote>
              사유와 레거시 중지 확인이 모두 있어야 서버가 전환합니다. 레거시를 멈추는 일은 이 화면이 하지 않습니다.
              {isActive ? '' : ' 원복은 사유만 있으면 됩니다.'}
            </PermissionNote>
          ) : null}
        </DetailSheet>
      ) : null}
    </li>
  )
}
