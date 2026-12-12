import type { SupabaseClient } from '@supabase/supabase-js'
import { auroraApi, type LegacyMigrationBatch } from '../../lib/auroraApi'
import { useEnvelope, useOperator } from '../../lib/useOperator'
import { formatTime } from '../agent/agentLabels'
import { AdminGate, Badge, Empty, Loading, PageHeader, PermissionNote, Stat } from '../admin/ui'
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
        eyebrow="시스템 · 이관"
        title="이관·전환"
        lead="기존 event-entries 업무를 읽기 전용으로 수집하고, 중앙 업무와 필드별로 비교한 뒤, 단위 하나씩 전환하거나 원복합니다. 레거시 예약을 멈추는 것과 외부 실행은 이 시스템이 대신하지 않습니다."
        actions={
          <>
            <a
              className="btn btn--ghost"
              href="https://github.com/bredcode/aurora/blob/main/docs/RUNBOOK.md"
              target="_blank"
              rel="noreferrer noopener"
            >
              이관 절차 (RUNBOOK 2-2g)
            </a>
            <a
              className="btn btn--ghost"
              href="https://github.com/bredcode/aurora/blob/main/docs/TRACEABILITY.md"
              target="_blank"
              rel="noreferrer noopener"
            >
              30개 추적표
            </a>
          </>
        }
      />

      <AdminGate operator={operator}>
        <div className="grid grid-4">
          <Stat
            label="수집 단위"
            value={totals?.items ?? 0}
            hint={`배치 ${batches.data?.totalBatches ?? 0}개`}
          />
          <Stat
            label="읽기 전용 수집"
            value={totals?.importedReadonly ?? 0}
            hint="아직 비교하지 않은 단위"
          />
          <Stat
            label="비교 완료"
            value={totals?.shadowCompared ?? 0}
            hint="일치해도 전환은 사람이 승인"
          />
          <Stat
            label="오로라 활성"
            value={totals?.activeInAurora ?? 0}
            hint={`승인만 ${totals?.cutoverApproved ?? 0} · 원복 ${totals?.rolledBack ?? 0}`}
          />
        </div>

        <section className="card" aria-labelledby="migration-collect-title">
          <div className="card-head">
            <h2 id="migration-collect-title" className="card-title">
              수집·비교는 명령으로
            </h2>
            <Badge tone="badge--muted">읽기 전용 · 네트워크 없음</Badge>
          </div>
          <p className="card-text">
            레거시 표를 읽는 일은 소유자 권한으로 한 번만 합니다(예: Supabase Table editor 내보내기 → JSON). 그
            파일을 아래 명령이 <strong>결정적인 키</strong>를 가진 수집 payload로 바꾸고, 비교 명령이 필드별
            일치/불일치를 셉니다. 두 명령 모두 레거시 DB에 쓰지 않고 외부 행동도 실행하지 않습니다.
          </p>
          <pre className="code-block">{`npm run legacy:export -- --source fixture:event-entries.json --out migration-out
npm run legacy:compare -- --legacy migration-out/<batch>.mapped.json --aurora migration-out/<batch>.aurora.json`}</pre>
          <PermissionNote>
            수집·비교 결과를 기록하는 RPC(<code>v1_import_legacy_batch</code>·{' '}
            <code>v1_record_shadow_comparison</code>)는 관리자만 호출합니다. 이 화면은 현황을 보여 주고
            전환·원복·출처 확인을 직접 수행합니다.
          </PermissionNote>
        </section>

        {batches.error ? (
          <div className="notice notice--warn" role="alert">
            <strong>{batches.error.code}</strong> · {batches.error.message}
          </div>
        ) : null}

        {batches.loading && !batches.data ? <Loading label="이관 현황을 불러오는 중…" /> : null}

        {batches.data && batches.data.batches.length === 0 ? (
          <Empty>
            수집된 이관 배치가 없습니다. 먼저 <code>npm run legacy:export</code>로 payload를 만들고 관리자로
            수집하세요. 아직 아무 것도 가져오지 않았으므로 전환할 단위도 없습니다.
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

        <PermissionNote>
          {batches.data?.note ??
            '이관은 읽기 전용 수집과 비교 운전까지입니다. 레거시 예약 중지와 외부 실행은 사람의 몫입니다.'}
        </PermissionNote>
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
        {sourceSystemLabel(batch.sourceSystem)} · <code className="code-inline">{batch.batchKey}</code> ·{' '}
        {formatTime(batch.createdAt)} 수집
      </p>

      <p className="card-meta">
        단위 {counts.total} · 읽기 전용 {counts.importedReadonly} · 비교 완료 {counts.shadowCompared} · 승인만{' '}
        {counts.cutoverApproved} · 활성 {counts.activeInAurora} · 원복 {counts.rolledBack} · 불일치{' '}
        {counts.mismatched} · 전환 가능 {counts.readyForCutover} · 출처 확인 {counts.sourceVerified}
      </p>

      {batch.note ? <p className="card-meta">{batch.note}</p> : null}

      {batch.items.length === 0 ? (
        <Empty>이 배치에 수집된 단위가 없습니다.</Empty>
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
