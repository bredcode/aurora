import { useState } from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'
import { auroraApi, type ApiEnvelope, type LegacyMigrationItem } from '../../lib/auroraApi'
import { formatTime } from '../agent/agentLabels'
import { taskStatusLabel } from '../admin/labels'
import { Badge, CompactRow, DetailList, DetailSheet, PermissionNote, TechnicalDetails } from '../admin/ui'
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
        setMessage(answer.message || (action === 'approve' ? '옮겼습니다.' : '기록했습니다.'))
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
    <li className="compact-item" aria-label={`옮길 업무 ${item.title ?? item.sourceId}`}>
      <CompactRow
        bare
        title={item.title ?? item.sourceId}
        status={{ label: migrationStageLabel(item.stage), tone: migrationStageBadge(item.stage) }}
        meta={[
          actionKindLabel(item.actionKind),
          comparison ? (comparison.result === 'match' ? '비교 결과 같음' : '비교 결과 다름') : '비교 전',
        ]}
        open={open}
        onOpen={unitDetail.openFrom(item.id)}
      />

      {open ? (
        <DetailSheet
          eyebrow="옮길 업무"
          title={item.title ?? item.sourceId}
          meta={actionKindLabel(item.actionKind)}
          badge={<Badge tone={migrationStageBadge(item.stage)}>{migrationStageLabel(item.stage)}</Badge>}
          onClose={unitDetail.close}
          returnFocusRef={unitDetail.triggerRef}
          footer={
            <div className="approval-actions">
              <button type="button" className="btn btn--primary btn--action" disabled={!canApprove} onClick={() => void run('approve')}>
                {busy ? '처리 중…' : isActive ? '상태 다시 확인' : 'AURORA로 옮기기'}
              </button>
              <button
                type="button"
                className="btn btn--ghost btn--action"
                disabled={busy || reason.trim().length === 0 || isRolledBack}
                onClick={() => void run('rollback')}
              >
                되돌리기
              </button>
            </div>
          }
        >
          <DetailList
            items={[
              {
                label: '비교 결과',
                value: comparison
                  ? `${comparison.result === 'match' ? '같음' : '다름'} (항목 ${comparison.fieldsCompared}개 중 ${comparison.fieldsMatched}개 같음) · ${formatTime(comparison.comparedAt)}`
                  : '아직 비교하지 않았습니다',
              },
              ...(comparison && comparison.differences.length > 0
                ? [{ label: '다른 항목', value: comparison.differences.map((entry) => entry.field).join(', ') }]
                : []),
              { label: '원래 자료', value: item.sourceVerified ? '확인함' : '확인 전' },
              { label: 'AURORA 업무', value: item.taskId ? taskStatusLabel(item.taskStatus) : '없음' },
              ...(item.deadline ? [{ label: '예전 기한', value: item.deadline }] : []),
              ...(item.taskDueAt ? [{ label: 'AURORA 기한', value: formatTime(item.taskDueAt) }] : []),
            ]}
          />
          <TechnicalDetails>
            <DetailList
              items={[
                { label: '원래 ID', value: item.sourceId },
                { label: '중복 방지 키', value: item.effectKey ?? '없음' },
              ]}
            />
          </TechnicalDetails>

          {failure ? (
            <div className="notice notice--warn" role="alert">
              {failure.message}
            </div>
          ) : null}
          {message ? (
            <p className="notice" role="status">
              {message}
            </p>
          ) : null}

          <div className="field">
            <label className="label" htmlFor={`reason-${item.id}`}>
              사유
            </label>
            <input
              id={`reason-${item.id}`}
              className="input"
              value={reason}
              maxLength={500}
              onChange={(event) => setReason(event.target.value)}
              placeholder="예: 예전 시스템의 22시 예약을 멈춘 것을 확인함"
            />
          </div>

          <label className="checkbox" htmlFor={`stopped-${item.id}`}>
            <input
              id={`stopped-${item.id}`}
              type="checkbox"
              checked={legacyStopped}
              onChange={(event) => setLegacyStopped(event.target.checked)}
            />
            <span>예전 시스템에서 이 업무의 예약을 멈춘 것을 확인했습니다.</span>
          </label>

          <button
            type="button"
            className="btn btn--ghost"
            disabled={busy || isRolledBack}
            onClick={() => void run(item.sourceVerified ? 'unverify' : 'verify')}
          >
            {item.sourceVerified ? '원래 자료 확인 취소' : '원래 자료 확인함'}
          </button>

          {isActive ? (
            <PermissionNote>
              이미 옮겼습니다. 다시 눌러도 업무가 두 번 만들어지지 않습니다.
            </PermissionNote>
          ) : null}

          {!isActive && blockers.length > 0 ? (
            <PermissionNote>
              아직 옮길 수 없는 이유: {blockers.map((code) => cutoverBlockerLabel(code)).join(' / ')}
            </PermissionNote>
          ) : null}

          {reason.trim().length === 0 || (!legacyStopped && !isActive) ? (
            <PermissionNote>
              옮기려면 사유와 예약 중지 확인이 모두 필요합니다. 예전 예약은 직접 멈춰야 합니다.
              {isActive ? '' : ' 되돌리기는 사유만 있으면 됩니다.'}
            </PermissionNote>
          ) : null}
        </DetailSheet>
      ) : null}
    </li>
  )
}
