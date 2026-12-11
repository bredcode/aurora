import { useState } from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  auroraApi,
  type ApiEnvelope,
  type BackupManifest,
  type BackupManifestListData,
  type RetentionData,
} from '../../lib/auroraApi'
import { useEnvelope } from '../../lib/useOperator'
import { formatTime } from '../agent/agentLabels'
import { formatBytes } from '../admin/labels'
import { ApiFailure, Badge, Empty, Loading, PermissionNote } from '../admin/ui'

function manifestBadge(state: string): { tone: string; label: string } {
  switch (state) {
    case 'verified':
      return { tone: 'badge--ok', label: '검증됨' }
    case 'failed':
      return { tone: 'badge--danger', label: '검증 실패' }
    default:
      return { tone: 'badge--warn', label: '미검증' }
  }
}

/** Local datetime input value for a stored timestamp. */
function toLocalInput(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const offset = date.getTimezoneOffset() * 60000
  return new Date(date.getTime() - offset).toISOString().slice(0, 16)
}

/**
 * `/ops` — §13.3 backup records, restore verification and the §13.2 retention
 * preview (T20).
 *
 * Recording a manifest is not verification: the verify form asks for the
 * checksum the user computed from the file, and the server compares it. The
 * retention button is a preview until a verified, restore-tested backup exists,
 * and the server refuses `apply` without one even if a client asks.
 */
export function BackupCard({ client, onChanged }: { client: SupabaseClient; onChanged?: () => void }) {
  const list = useEnvelope<BackupManifestListData>(client, 'backup-manifests', () =>
    auroraApi.listBackupManifests(client, 10),
  )

  const [form, setForm] = useState({
    fileName: '',
    schemaVersion: '',
    exportAt: toLocalInput(new Date().toISOString()),
    checksum: '',
    sizeBytes: '',
    backupKind: 'incremental',
    storage: 'user_pc',
    keyReference: 'AURORA_BACKUP_PASSPHRASE',
    restoreTested: false,
  })
  const [verifyId, setVerifyId] = useState('')
  const [verifyChecksum, setVerifyChecksum] = useState('')
  const [verifyRestore, setVerifyRestore] = useState(false)
  const [retention, setRetention] = useState<RetentionData | null>(null)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<ApiEnvelope<unknown> | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  const data = list.data
  const checksumValid = /^[0-9a-f]{64}$/i.test(form.checksum.trim())
  const canRecord =
    form.fileName.trim().length > 0 &&
    form.schemaVersion.trim().length > 0 &&
    form.exportAt.length > 0 &&
    checksumValid &&
    Number(form.sizeBytes) > 0

  const record = async () => {
    setBusy(true)
    setFailure(null)
    setMessage(null)
    try {
      const answer = await auroraApi.recordBackupManifest(client, {
        fileName: form.fileName.trim(),
        schemaVersion: form.schemaVersion.trim(),
        exportAt: new Date(form.exportAt).toISOString(),
        checksumSha256: form.checksum.trim().toLowerCase(),
        sizeBytes: Number(form.sizeBytes),
        backupKind: form.backupKind === 'full' ? 'full' : 'incremental',
        storage: form.storage as 'user_pc' | 'user_drive' | 'local_dev' | 'other',
        keyReference: form.keyReference.trim() || null,
        restoreTested: form.restoreTested,
      })
      if (answer.ok) {
        setMessage('백업 기록을 남겼습니다. 기록은 검증이 아니므로 아래에서 체크섬을 다시 확인하세요.')
        setForm((current) => ({ ...current, fileName: '', checksum: '', sizeBytes: '' }))
        list.reload()
        onChanged?.()
      } else {
        setFailure(answer)
      }
    } finally {
      setBusy(false)
    }
  }

  const verify = async (manifest: BackupManifest, verified: boolean) => {
    setBusy(true)
    setFailure(null)
    setMessage(null)
    try {
      const answer = await auroraApi.verifyBackupManifest(client, {
        manifestId: manifest.id,
        verified,
        checksumSha256: verified && verifyChecksum.trim() ? verifyChecksum.trim().toLowerCase() : null,
        restoreTested: verified ? verifyRestore : false,
      })
      if (answer.ok) {
        setMessage(verified ? '검증 결과를 기록했습니다.' : '검증 실패로 기록했습니다.')
        setVerifyId('')
        setVerifyChecksum('')
        setVerifyRestore(false)
        list.reload()
        onChanged?.()
      } else {
        setFailure(answer)
      }
    } finally {
      setBusy(false)
    }
  }

  const runRetention = async (apply: boolean) => {
    setBusy(true)
    setFailure(null)
    setMessage(null)
    try {
      const answer = await auroraApi.applyRetentionPolicy(client, { apply, limit: 100 })
      if (answer.ok && answer.data) {
        const next = answer.data
        setRetention(next)
        setMessage(
          apply
            ? `${next.deleted}건을 정리했습니다. 감사·검증·활성 업무·기억 근거는 지우지 않았습니다.`
            : `정리 후보 ${next.candidates.total}건을 확인했습니다. 아무것도 지우지 않았습니다.`,
        )
        list.reload()
        onChanged?.()
      } else {
        setFailure(answer)
      }
    } finally {
      setBusy(false)
    }
  }

  const backupReady = data ? Boolean(data.status.verifiedManifestId) && data.status.verifiedRestoreTested : false

  return (
    <section className="card" aria-labelledby="ops-backup-title">
      <div className="card-head">
        <h2 id="ops-backup-title" className="card-title">
          암호화 백업·복원 검증
        </h2>
        {data ? (
          <Badge tone={backupReady ? 'badge--ok' : 'badge--warn'}>
            {backupReady ? '검증·복원 시험됨' : data.status.state === 'missing' ? '백업 없음' : '검증 대기'}
          </Badge>
        ) : null}
      </div>

      <ApiFailure error={list.error ?? failure} />
      {list.loading && !data ? <Loading label="백업 이력을 불러오는 중…" /> : null}
      {message ? (
        <p className="notice" role="status">
          {message}
        </p>
      ) : null}

      {data ? (
        <>
          <p className="card-text">
            총 {data.status.total}건 · 미검증 {data.status.unverified} · 실패 {data.status.failed} · 복원 시험{' '}
            {data.status.restoreTested}
          </p>
          <p className="card-meta">{data.status.note}</p>

          {data.manifests.length === 0 ? (
            <Empty>기록된 백업이 없습니다. 자동 백업 실행 주체가 없어 수동 백업이 필요한 상태입니다.</Empty>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">파일</th>
                    <th scope="col">export</th>
                    <th scope="col">크기</th>
                    <th scope="col">상태</th>
                    <th scope="col">복원 시험</th>
                    <th scope="col">확인</th>
                  </tr>
                </thead>
                <tbody>
                  {data.manifests.map((manifest) => {
                    const badge = manifestBadge(manifest.verificationState)
                    return (
                      <tr key={manifest.id}>
                        <td>
                          {manifest.fileName}
                          <br />
                          <span className="card-meta">
                            {manifest.backupKind} · {manifest.storage} · sha256 {manifest.checksumSha256.slice(0, 12)}…
                          </span>
                        </td>
                        <td>{formatTime(manifest.exportAt)}</td>
                        <td>{formatBytes(manifest.sizeBytes)}</td>
                        <td>
                          <Badge tone={badge.tone}>{badge.label}</Badge>
                        </td>
                        <td>{manifest.restoreTested ? `예 (${formatTime(manifest.restoreTestedAt)})` : '아니오'}</td>
                        <td>
                          <button
                            type="button"
                            className="btn btn--ghost"
                            onClick={() => {
                              setVerifyId(manifest.id)
                              setVerifyChecksum('')
                              setVerifyRestore(false)
                            }}
                            disabled={busy}
                          >
                            검증 기록
                          </button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}

          {verifyId ? (
            <div className="form">
              <h3 className="card-title">검증 기록</h3>
              <div className="field">
                <label className="label" htmlFor="verify-checksum">
                  파일에서 다시 계산한 SHA-256 (64자리 hex)
                </label>
                <input
                  id="verify-checksum"
                  className="input"
                  value={verifyChecksum}
                  onChange={(event) => setVerifyChecksum(event.target.value)}
                  placeholder="bundle 파일 해시"
                />
              </div>
              <label className="label">
                <input
                  type="checkbox"
                  checked={verifyRestore}
                  onChange={(event) => setVerifyRestore(event.target.checked)}
                />{' '}
                격리 복원 시험을 통과했습니다
              </label>
              <div className="btn-row">
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    const manifest = data.manifests.find((item) => item.id === verifyId)
                    if (manifest) void verify(manifest, true)
                  }}
                  disabled={busy || !/^[0-9a-f]{64}$/i.test(verifyChecksum.trim())}
                >
                  체크섬 일치 · 검증됨으로 기록
                </button>
                <button
                  type="button"
                  className="btn btn--ghost"
                  onClick={() => {
                    const manifest = data.manifests.find((item) => item.id === verifyId)
                    if (manifest) void verify(manifest, false)
                  }}
                  disabled={busy}
                >
                  검증 실패로 기록
                </button>
              </div>
              <PermissionNote>
                서버가 기록된 체크섬과 비교합니다. 다르면 CHECKSUM_MISMATCH로 거절되고 검증됨으로 바뀌지 않습니다.
              </PermissionNote>
            </div>
          ) : null}

          <div className="form">
            <h3 className="card-title">백업 기록 추가</h3>
            <div className="grid grid-2">
              <div className="field">
                <label className="label" htmlFor="backup-file">
                  파일 이름 (경로 제외)
                </label>
                <input
                  id="backup-file"
                  className="input"
                  value={form.fileName}
                  onChange={(event) => setForm({ ...form, fileName: event.target.value })}
                  placeholder="aurora-backup-20261211T2200.aur"
                />
              </div>
              <div className="field">
                <label className="label" htmlFor="backup-schema">
                  스키마 버전 (마이그레이션 이름)
                </label>
                <input
                  id="backup-schema"
                  className="input"
                  value={form.schemaVersion}
                  onChange={(event) => setForm({ ...form, schemaVersion: event.target.value })}
                  placeholder="20261211235000_p7_quota_retention_backup"
                />
              </div>
              <div className="field">
                <label className="label" htmlFor="backup-export">
                  export 시각
                </label>
                <input
                  id="backup-export"
                  className="input"
                  type="datetime-local"
                  value={form.exportAt}
                  onChange={(event) => setForm({ ...form, exportAt: event.target.value })}
                />
              </div>
              <div className="field">
                <label className="label" htmlFor="backup-size">
                  파일 크기 (bytes)
                </label>
                <input
                  id="backup-size"
                  className="input"
                  type="number"
                  min={1}
                  value={form.sizeBytes}
                  onChange={(event) => setForm({ ...form, sizeBytes: event.target.value })}
                />
              </div>
            </div>
            <div className="field">
              <label className="label" htmlFor="backup-checksum">
                SHA-256 체크섬 (64자리 hex)
              </label>
              <input
                id="backup-checksum"
                className="input"
                value={form.checksum}
                onChange={(event) => setForm({ ...form, checksum: event.target.value })}
              />
              {form.checksum.length > 0 && !checksumValid ? (
                <p className="help">64자리 hex가 아닙니다. 서버도 같은 이유로 거절합니다.</p>
              ) : null}
            </div>
            <div className="grid grid-2">
              <div className="field">
                <label className="label" htmlFor="backup-kind">
                  종류
                </label>
                <select
                  id="backup-kind"
                  className="select"
                  value={form.backupKind}
                  onChange={(event) => setForm({ ...form, backupKind: event.target.value })}
                >
                  <option value="incremental">증분</option>
                  <option value="full">전체</option>
                </select>
              </div>
              <div className="field">
                <label className="label" htmlFor="backup-storage">
                  보관 위치
                </label>
                <select
                  id="backup-storage"
                  className="select"
                  value={form.storage}
                  onChange={(event) => setForm({ ...form, storage: event.target.value })}
                >
                  <option value="user_pc">사용자 PC</option>
                  <option value="user_drive">사용자 Drive</option>
                  <option value="local_dev">개발 환경</option>
                  <option value="other">기타</option>
                </select>
              </div>
            </div>
            <div className="field">
              <label className="label" htmlFor="backup-key">
                키 참조 라벨 (키 자체 아님)
              </label>
              <input
                id="backup-key"
                className="input"
                value={form.keyReference}
                onChange={(event) => setForm({ ...form, keyReference: event.target.value })}
              />
            </div>
            <label className="label">
              <input
                type="checkbox"
                checked={form.restoreTested}
                onChange={(event) => setForm({ ...form, restoreTested: event.target.checked })}
              />{' '}
              격리 복원 시험까지 마쳤습니다
            </label>
            <button type="button" className="btn" onClick={() => void record()} disabled={busy || !canRecord}>
              {busy ? '기록하는 중…' : '백업 기록 저장'}
            </button>
            {!canRecord ? (
              <PermissionNote>파일 이름·스키마 버전·시각·64자리 체크섬·크기가 모두 맞아야 서버가 기록합니다.</PermissionNote>
            ) : null}
          </div>

          <div className="btn-row">
            <button type="button" className="btn btn--ghost" onClick={() => void runRetention(false)} disabled={busy}>
              정리 후보 미리보기
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => void runRetention(true)}
              disabled={busy || !backupReady || (retention?.candidates.total ?? 0) === 0}
            >
              정리 적용
            </button>
          </div>
          {!backupReady ? (
            <PermissionNote>
              검증·복원 시험된 백업이 없어 정리 적용을 비활성으로 둡니다. 서버도 같은 이유로 거절합니다.
            </PermissionNote>
          ) : null}

          {retention ? (
            <div className="notice">
              <strong>{retention.mode === 'applied' ? '적용' : '미리보기'}</strong> · 보존 {retention.retentionDays}일 ·
              후보 {retention.candidates.total}건 · 삭제 {retention.deleted}건
              {Object.keys(retention.candidates.byKind).length > 0 ? (
                <p className="card-meta">
                  종류별:{' '}
                  {Object.entries(retention.candidates.byKind)
                    .map(([kind, count]) => `${kind} ${count}`)
                    .join(' · ')}
                </p>
              ) : null}
              <p className="card-meta">
                보존: 감사 {retention.protected.auditEvents ?? 0} · 검증 보고서{' '}
                {retention.protected.verificationReports ?? 0} · 기억 근거 {retention.protected.citedByMemory ?? 0} ·
                활성 업무 {retention.protected.liveWork ?? 0} · 승인 대기 {retention.protected.waitingApproval ?? 0}
              </p>
              <p className="card-meta">{retention.note}</p>
            </div>
          ) : null}
        </>
      ) : null}

      {!list.loading && !data && !list.error ? <Empty>백업 이력을 불러오지 못했습니다.</Empty> : null}
      <PermissionNote>
         기록은 수동 기록입니다. 자동 백업이 없는 동안 이 화면은 완료를 대신 주장하지 않습니다. 파일과 암호는 저장소·DB에
        두지 않습니다.
      </PermissionNote>
    </section>
  )
}
