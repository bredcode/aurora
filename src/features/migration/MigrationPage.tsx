import type { SupabaseClient } from '@supabase/supabase-js'
import { auroraApi, type LegacyMigrationBatch } from '../../lib/auroraApi'
import { useEnvelope, useOperator } from '../../lib/useOperator'
import { formatTime } from '../agent/agentLabels'
import { AdminGate, Badge, Empty, FoldCard, Loading, PageHeader, PermissionNote, Stat } from '../admin/ui'
import { useDetailSelection, type DetailSelection } from '../admin/useDetailSelection'
import { MigrationUnitRow } from './MigrationUnitRow'
import { migrationStageBadge, migrationStageLabel, sourceSystemLabel } from './migrationLabels'

/**
 * `/migration` — the §14.2 path for the existing `event-entries` work.
 *
 * Reading, comparing and switching units over are three different things, and the
 * screen keeps them apart:
 *   · 수집은 읽기 전용이다. 업무는 `blocked`로 들어와 실행 대기열이 가져가지 못한다.
 *   · 비교 운전은 최신 기록이 전부 일치할 때만 다음 단계의 조건을 채운다.
 *   · 전환은 단위 하나씩, 사유와 "레거시 예약을 멈췄다"는 사람의 확인이 있어야 한다.
 *
 * The screen cannot stop a legacy schedule, and it says so instead of implying
 * that approving here is enough. Collection and comparison are driven by the two
 * CLIs plus the same RPCs, so a batch of hundreds is not typed in by hand.
 */
export function MigrationPage() {
  const operator = useOperator()
  const unitDetail = useDetailSelection()

  const batches = useEnvelope(
    operator.client,
    'migration-batches',
    () => auroraApi.listMigrationBatches(operator.client!, { limit: 25 }),
    { enabled: operator.isAdmin },
  )

  const totals = batches.data?.totals

  return (
    <>
      <PageHeader
        title="이관"
        lead="예전 시스템의 응모·게시 업무를 AURORA로 하나씩 옮깁니다. 가져와서 비교하고, 같으면 옮깁니다. 예전 시스템의 예약은 직접 멈춰야 합니다."
        actions={
          <>
            <a
              className="btn btn--ghost"
              href="https://github.com/bredcode/aurora/blob/main/docs/RUNBOOK.md"
              target="_blank"
              rel="noreferrer noopener"
            >
              옮기는 방법
            </a>
            <a
              className="btn btn--ghost"
              href="https://github.com/bredcode/aurora/blob/main/docs/TRACEABILITY.md"
              target="_blank"
              rel="noreferrer noopener"
            >
              진행 추적표
            </a>
          </>
        }
      />

      <AdminGate operator={operator}>
        <div className="grid grid-4">
          <Stat
            label="가져온 업무"
            value={totals?.items ?? 0}
            hint={`${batches.data?.totalBatches ?? 0}묶음`}
          />
          <Stat
            label="비교 전"
            value={totals?.importedReadonly ?? 0}
          />
          <Stat
            label="비교함"
            value={totals?.shadowCompared ?? 0}
            hint="옮기려면 승인이 필요합니다"
          />
          <Stat
            label="옮김"
            value={totals?.activeInAurora ?? 0}
            hint={`되돌림 ${totals?.rolledBack ?? 0}`}
          />
        </div>

        {batches.error ? (
          <div className="notice notice--warn" role="alert">
            {batches.error.message}
          </div>
        ) : null}

        {batches.loading && !batches.data ? <Loading label="옮길 업무를 불러오는 중…" /> : null}

        {batches.data && batches.data.batches.length === 0 ? (
          <Empty>
            아직 가져온 업무가 없습니다. 아래 ‘예전 업무 가져오는 방법’대로 먼저 가져오세요.
          </Empty>
        ) : null}

        {(batches.data?.batches ?? []).map((batch) => (
          <MigrationBatchCard
            key={batch.id}
            batch={batch}
            client={operator.client!}
            onChanged={batches.reload}
            unitDetail={unitDetail}
          />
        ))}

        <FoldCard title="예전 업무 가져오는 방법">
          <p className="card-text">
            예전 표를 JSON 파일로 내보낸 뒤 PC에서 아래 두 명령을 실행합니다. 첫 명령은 가져올 자료를 만들고, 둘째 명령은
            AURORA 업무와 항목별로 비교합니다. 예전 DB에는 아무것도 쓰지 않습니다.
          </p>
          <pre className="code-block">{`npm run legacy:export -- --source fixture:event-entries.json --out migration-out
npm run legacy:compare -- --legacy migration-out/<batch>.mapped.json --aurora migration-out/<batch>.aurora.json`}</pre>
          <PermissionNote>
            결과를 AURORA에 기록하는 것은 관리자만 할 수 있습니다(<code>v1_import_legacy_batch</code>,{' '}
            <code>v1_record_shadow_comparison</code>).
          </PermissionNote>
        </FoldCard>
      </AdminGate>
    </>
  )
}

function MigrationBatchCard({
  batch,
  client,
  onChanged,
  unitDetail,
}: {
  batch: LegacyMigrationBatch
  client: SupabaseClient
  onChanged: () => void
  /** One unit is open across the whole screen, so two sheets never stack. */
  unitDetail: DetailSelection
}) {
  const counts = batch.counts

  return (
    <section className="card" aria-labelledby={`batch-${batch.id}`}>
      <div className="card-head">
        <h2 id={`batch-${batch.id}`} className="card-title">
          {batch.label ?? batch.batchKey}
        </h2>
        <Badge tone={migrationStageBadge(batch.stage)}>{migrationStageLabel(batch.stage)}</Badge>
      </div>

      <p className="card-text">
        {sourceSystemLabel(batch.sourceSystem)} · {formatTime(batch.createdAt)}에 가져옴
      </p>

      <p className="card-meta">
        {[
          `업무 ${counts.total}건`,
          `옮길 수 있음 ${counts.readyForCutover}`,
          `옮김 ${counts.activeInAurora}`,
          counts.mismatched > 0 ? `다른 점 있음 ${counts.mismatched}` : null,
          counts.rolledBack > 0 ? `되돌림 ${counts.rolledBack}` : null,
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>

      {batch.note ? <p className="card-meta">{batch.note}</p> : null}

      {batch.items.length === 0 ? (
        <Empty>이 묶음에는 업무가 없습니다.</Empty>
      ) : (
        <ul className="list">
          {batch.items.map((item) => (
            <MigrationUnitRow key={item.id} client={client} item={item} onChanged={onChanged} unitDetail={unitDetail} />
          ))}
        </ul>
      )}
    </section>
  )
}
