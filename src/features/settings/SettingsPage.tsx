import { useDetailSelection } from '../admin/useDetailSelection'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { auroraApi } from '../../lib/auroraApi'
import { useEnvelope, useOperator } from '../../lib/useOperator'
import { formatTime } from '../agent/agentLabels'
import {
  applyTheme,
  loadPreferences,
  savePreferences,
  THEME_LABELS,
  toggleFavorite,
  type ThemeMode,
} from '../../lib/preferences'
import { NAV_ITEMS } from '../../app/navigation'
import { bandBadge, bandLabel, formatBytes, formatPercent } from '../admin/labels'
import {
  AdminGate,
  ApiFailure,
  Badge,
  CompactList,
  CompactRow,
  DetailList,
  DetailSheet,
  Empty,
  Loading,
  PageHeader,
  PermissionNote,
} from '../admin/ui'
import { QuietHoursForm } from '../admin/QuietHoursForm'
import { LogoutButton } from '../../components/LogoutButton'
import { MyPasswordCard } from '../auth/MyPasswordCard'

/**
 * `/settings` — authentication, policy versions, emergency stop, theme and menu
 * favourites (§12.1).
 *
 * Stopping and clearing an emergency stop are the existing server RPCs with a
 * reason. Theme and favourites are this browser's display choice and say so.
 */
export function SettingsPage() {
  const operator = useOperator()
  const [prefs, setPrefs] = useState(() => loadPreferences())
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const detail = useDetailSelection()

  const settings = useEnvelope(operator.client, 'settings', () => auroraApi.getSettings(operator.client!), {
    enabled: operator.isAdmin,
  })

  const updatePrefs = (next: typeof prefs) => {    setPrefs(next)
    savePreferences(next)
    applyTheme(next.theme)
  }

  const run = async (label: string, action: () => Promise<{ ok: boolean; message: string }>) => {
    setBusy(label)
    setNotice(null)
    setError(null)
    try {
      const answer = await action()
      if (answer.ok) {
        setNotice(answer.message)
        settings.reload()
      } else {
        setError(answer.message)
      }
    } finally {
      setBusy(null)
    }
  }

  const stop = async () => {
    if (!reason.trim()) {
      setError('긴급 정지 사유를 적어 주세요.')
      return
    }
    await run('stop', () => auroraApi.emergencyStop(operator.client!, { scope: 'global', reason: reason.trim() }))
  }

  const clear = async () => {
    await run('clear', () => auroraApi.clearEmergencyStop(operator.client!, reason.trim() || '관리자 해제'))
  }

  const data = settings.data
  const selectedPolicy = data?.policies.find((policy) => policy.policyKey === detail.selectedId) ?? null

  return (
    <>
      <PageHeader
        title="설정"
        lead="내 비밀번호·인증·정책 버전·긴급 정지·알림 시간대·무료 한도를 확인합니다. 테마와 메뉴 즐겨찾기는 이 브라우저에만 저장되는 화면 설정입니다."
      />
      {/* 본인 비밀번호 변경은 관리자 전용이 아니다 — agent·viewer 도 자기 계정은 바꿀 수 있어야 한다. */}
      {operator.env.configured ? <MyPasswordCard operator={operator} /> : null}
      <AdminGate operator={operator}>
        <ApiFailure error={settings.error} />
        {notice ? (
          <div className="notice notice--ok" role="status">
            {notice}
          </div>
        ) : null}
        {error ? (
          <div className="notice notice--warn" role="alert">
            {error}
          </div>
        ) : null}
        {settings.loading && !data ? <Loading /> : null}

        {data ? (
          <>
            <div className="grid grid-2">
              <article className="card">
                <div className="card-head">
                  <h2 className="card-title">계정·인증</h2>
                  <Badge tone={data.entity.role === 'admin' ? 'badge--ok' : 'badge--muted'}>{data.entity.role}</Badge>
                </div>
                <p className="card-text">
                  {data.entity.name} {data.entity.handle ? `(@${data.entity.handle})` : ''} · 상태 {data.entity.status}
                </p>
                <p className="card-meta">
                  관리자 세션은 이 계정 하나입니다. 에이전트 실행 바인딩은 별도 Auth 사용자로 분리하는 것을 권장합니다.
                </p>
                <div className="btn-row">
                  <Link className="btn btn--ghost" to="/login">
                    로그인 화면
                  </Link>
                  <Link className="btn btn--ghost" to="/agent">
                    AI 워커
                  </Link>
                  <LogoutButton />
                </div>
              </article>

              <article className="card">
                <div className="card-head">
                  <h2 className="card-title">테마</h2>
                  <Badge tone="badge--muted">이 브라우저</Badge>
                </div>
                <fieldset className="fieldset">
                  <legend className="label">화면 테마</legend>
                  {(['system', 'light', 'dark'] as ThemeMode[]).map((mode) => (
                    <label className="checkbox" key={mode}>
                      <input
                        type="radio"
                        name="theme"
                        value={mode}
                        checked={prefs.theme === mode}
                        onChange={() => updatePrefs({ ...prefs, theme: mode })}
                      />
                      {THEME_LABELS[mode]}
                      {mode === 'system' ? ' (운영체제 설정을 따름)' : ''}
                    </label>
                  ))}
                </fieldset>
                <p className="card-meta">테마는 서버 정책이 아니며 다른 기기·다른 사용자에게 적용되지 않습니다.</p>
              </article>
            </div>

            <div className="grid grid-2">
              <article className="card">
                <div className="card-head">
                  <h2 className="card-title">긴급 정지</h2>
                  <Badge tone={data.emergencyStop ? 'badge--danger' : 'badge--ok'}>
                    {data.emergencyStop ? '정지 중' : '정지 없음'}
                  </Badge>
                </div>
                {data.emergencyStop ? (
                  <p className="card-text">
                    범위 {data.emergencyStop.scope} · 사유 {data.emergencyStop.reason ?? '사유 없음'} · 버전{' '}
                    {data.emergencyStop.version} · {formatTime(data.emergencyStop.activatedAt)}
                  </p>
                ) : (
                  <p className="card-text">
                    새 선점·승인·외부 효과 준비가 허용됩니다. 정지 시 이미 외부 앱에서 시작된 행동은 그 앱에서도
                    직접 멈춰야 합니다.
                  </p>
                )}
                <div className="field">
                  <label className="label" htmlFor="stop-reason">
                    사유 <span className="req">*</span>
                  </label>
                  <input
                    id="stop-reason"
                    className="input"
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                    placeholder="예: 정책 점검"
                  />
                </div>
                <div className="btn-row">
                  <button
                    type="button"
                    className="btn btn--primary"
                    onClick={() => void stop()}
                    disabled={busy !== null || !reason.trim()}
                  >
                    {busy === 'stop' ? '정지 중…' : '긴급 정지 실행'}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void clear()}
                    disabled={busy !== null || !data.emergencyStop}
                  >
                    {busy === 'clear' ? '해제 중…' : '정지 해제'}
                  </button>
                </div>
                <PermissionNote>
                  정지·해제는 감사 이벤트로 남습니다. 정지 상태에서도 이미 진행 중인 외부 행동은 자동으로 멈추지
                  않습니다.
                </PermissionNote>
              </article>

              <article className="card">
                <div className="card-head">
                  <h2 className="card-title">무료 자원</h2>
                  <Badge tone={bandBadge(data.freeResource.band)}>{bandLabel(data.freeResource.band)}</Badge>
                </div>
                <p className="card-text">
                  DB {formatBytes(data.freeResource.observedBytes)} / {formatBytes(data.freeResource.limitBytes)} ·{' '}
                  {formatPercent(data.freeResource.percent)}
                </p>
                <p className="card-meta">
                  {data.freeResource.observed
                    ? '서버가 측정한 값입니다.'
                    : '서버가 DB 크기를 노출하지 않아 미관측입니다.'}{' '}
                  egress·Storage·Edge 호출은 대시보드 확인 전까지 미확인입니다.
                </p>
                <Link className="btn btn--ghost" to="/ops">
                  관제에서 자세히
                </Link>
              </article>
            </div>

            <section className="card" aria-labelledby="settings-quiet-title">
              <div className="card-head">
                <h2 id="settings-quiet-title" className="card-title">
                  알림·방해 금지
                </h2>
                <Badge tone="badge--muted">웹 알림 센터</Badge>
              </div>
              <QuietHoursForm
                client={operator.client!}
                settings={data.notifications}
                onSaved={(text) => {
                  setNotice(text)
                  settings.reload()
                }}
              />
              <ul className="list">
                {Object.entries(data.delivery).map(([channel, value]) => (
                  <li key={channel} className="list-row">
                    <span>{channel}</span>
                    <Badge tone={value.state === 'active' ? 'badge--ok' : 'badge--muted'}>{value.state}</Badge>
                  </li>
                ))}
              </ul>
            </section>

            <section className="card" aria-labelledby="settings-favorites-title">
              <div className="card-head">
                <h2 id="settings-favorites-title" className="card-title">
                  메뉴 즐겨찾기
                </h2>
                <Badge tone="badge--muted">{prefs.favorites.length}개</Badge>
              </div>
              <div className="grid grid-2">
                {NAV_ITEMS.map((item) => (
                  <label className="checkbox" key={item.path}>
                    <input
                      type="checkbox"
                      checked={prefs.favorites.includes(item.path)}
                      onChange={() => updatePrefs(toggleFavorite(prefs, item.path))}
                    />
                    {item.label} <span className="muted">— {item.hint}</span>
                  </label>
                ))}
              </div>
              <p className="card-meta">사이드바 상단에 고정됩니다. 이 브라우저에만 저장됩니다.</p>
            </section>

            <section className="card" aria-labelledby="settings-policies-title">
              <div className="card-head">
                <h2 id="settings-policies-title" className="card-title">
                  정책 버전
                </h2>
                <Badge tone="badge--muted">{data.policies.length}개</Badge>
              </div>
              {data.policies.length === 0 ? (
                <Empty>기록된 정책이 없습니다. 기본값이 적용됩니다.</Empty>
              ) : (
                <CompactList label="정책 목록">
                  {data.policies.map((policy) => (
                    <CompactRow
                      key={policy.policyKey}
                      title={policy.policyKey}
                      status={{
                        label: policy.state,
                        tone: policy.state === 'active' ? 'badge--ok' : 'badge--muted',
                      }}
                      meta={[policy.kind, `v${policy.version}`, `만료 ${formatTime(policy.expiresAt)}`]}
                      open={detail.selectedId === policy.policyKey}
                      onOpen={detail.openFrom(policy.policyKey)}
                    />
                  ))}
                </CompactList>
              )}
              <PermissionNote>정책 변경은 사용자만 합니다. 화면에서 값을 직접 고치지 않습니다.</PermissionNote>
            </section>

            {selectedPolicy ? (
              <DetailSheet
                eyebrow="정책 버전"
                title={selectedPolicy.policyKey}
                meta={`${selectedPolicy.kind} · v${selectedPolicy.version} · 만료 ${formatTime(selectedPolicy.expiresAt)}`}
                badge={<Badge tone={selectedPolicy.state === 'active' ? 'badge--ok' : 'badge--muted'}>{selectedPolicy.state}</Badge>}
                onClose={detail.close}
                returnFocusRef={detail.triggerRef}
              >
                <DetailList
                  items={[
                    { label: '정책', value: selectedPolicy.policyKey },
                    { label: '종류', value: selectedPolicy.kind },
                    { label: '상태', value: selectedPolicy.state },
                    { label: '버전', value: `v${selectedPolicy.version}` },
                    { label: '만료', value: formatTime(selectedPolicy.expiresAt) },
                    { label: '승인자', value: selectedPolicy.approvedBy ?? '기록 없음' },
                    { label: '생성', value: formatTime(selectedPolicy.createdAt) },
                  ]}
                />
                <pre className="pre-block">{JSON.stringify(selectedPolicy.data, null, 2)}</pre>
              </DetailSheet>
            ) : null}

            <section className="card" aria-labelledby="settings-security-title">
              <div className="card-head">
                <h2 id="settings-security-title" className="card-title">
                  보안 원칙
                </h2>
                <Badge tone="badge--ok">서버 강제</Badge>
              </div>
              <ul className="list">
                {data.securityNotes.map((note) => (
                  <li key={note}>{note}</li>
                ))}
              </ul>
            </section>
          </>
        ) : null}
      </AdminGate>
    </>
  )
}
