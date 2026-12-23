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
import { entityStatusLabel, formatBytes, formatPercent, policyKindLabel, policyStateLabel, roleLabel } from '../admin/labels'
import {
  AdminGate,
  ApiFailure,
  Badge,
  CompactList,
  CompactRow,
  DetailList,
  DetailSheet,
  Empty,
  FoldCard,
  Loading,
  PageHeader,
} from '../admin/ui'
import { useDetailSelection } from '../admin/useDetailSelection'
import { QuietHoursForm } from '../admin/QuietHoursForm'
import { LogoutButton } from '../../components/LogoutButton'
import { MyPasswordCard } from '../auth/MyPasswordCard'
import { SystemStatusCard } from './SystemStatusCard'

const CHANNEL_LABELS: Record<string, string> = { webCenter: '이 사이트의 알림 화면', email: '이메일', push: '휴대폰 푸시' }

/**
 * `/settings` — account, emergency stop, quiet hours, display choices and the state of
 * the system itself (§12.1).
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

  const updatePrefs = (next: typeof prefs) => {
    setPrefs(next)
    savePreferences(next)
    applyTheme(next.theme)
  }

  const run = async (label: string, action: () => Promise<{ ok: boolean; message: string }>) => {
    if (busy) return
    setBusy(label)
    setNotice(null)
    setError(null)
    try {
      const answer = await action()
      if (answer.ok) {
        setNotice(answer.message)
        setReason('')
        settings.reload()
      } else {
        setError(answer.message)
      }
    } catch {
      setError('보내지 못했습니다. 연결을 확인한 뒤 다시 누르세요.')
    } finally {
      setBusy(null)
    }
  }

  const data = settings.data
  const stopped = data?.emergencyStop ?? null
  // A stop on one connection leaves the others running, so stopping everything stays possible.
  const oneStopped = stopped?.scope === 'binding'
  const allStopped = stopped !== null && !oneStopped
  const selectedPolicy = data?.policies.find((policy) => policy.policyKey === detail.selectedId) ?? null
  // 본인 비밀번호 변경은 관리자 전용이 아니다 — agent·viewer 도 자기 계정은 바꿀 수 있어야 한다.
  const passwordCard = operator.env.configured ? <MyPasswordCard operator={operator} /> : null

  return (
    <>
      <PageHeader title="설정" lead="계정, 긴급 정지, 알림 시간, 화면 모양을 바꾸고 시스템 상태를 확인합니다." />
      {operator.isAdmin ? null : passwordCard}
      <AdminGate operator={operator}>
        <ApiFailure error={settings.error} onRetry={settings.reload} />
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
            <section className="card" aria-labelledby="settings-stop-title">
              <div className="card-head">
                <h2 id="settings-stop-title" className="card-title">
                  긴급 정지
                </h2>
                <Badge tone={stopped ? 'badge--danger' : 'badge--ok'}>{oneStopped ? '연결 하나 정지 중' : stopped ? '정지 중' : '정상 운영'}</Badge>
              </div>
              <p className="card-text">
                {stopped
                  ? `${oneStopped ? '연결 하나가 ' : ''}${formatTime(stopped.activatedAt)}부터 멈춰 있습니다. 사유: ${stopped.reason || '적히지 않음'}`
                  : '모든 AI가 새 업무를 가져가거나 승인된 일을 실행하지 못하게 막습니다.'}
              </p>
              {oneStopped ? (
                <p className="card-text">
                  <Link to={`/apps?open=${stopped.targetId ?? ''}`}>멈춘 연결 보기</Link> · 모든 AI를 멈추려면 사유를 적고 긴급 정지를 실행하세요.
                </p>
              ) : null}
              <div className="field">
                <label className="label" htmlFor="stop-reason">
                  사유 {allStopped ? '(선택)' : oneStopped ? '(해제할 때는 선택)' : <span className="req">*</span>}
                </label>
                <input
                  id="stop-reason"
                  className="input"
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  placeholder={allStopped ? '예: 점검 끝' : '예: 잘못된 게시를 확인하는 중'}
                />
              </div>
              <div className="btn-row">
                {allStopped ? null : (
                  <button
                    type="button"
                    className="btn btn--danger"
                    onClick={() => void run('stop', () => auroraApi.emergencyStop(operator.client!, { scope: 'global', reason: reason.trim() }))}
                    disabled={busy !== null || !reason.trim()}
                  >
                    {busy === 'stop' ? '정지 중…' : '긴급 정지 실행'}
                  </button>
                )}
                {stopped ? (
                  <button
                    type="button"
                    className={`btn ${oneStopped ? '' : 'btn--primary'}`}
                    onClick={() => void run('clear', () => auroraApi.clearEmergencyStop(operator.client!, reason.trim() || '관리자 해제'))}
                    disabled={busy !== null}
                  >
                    {busy === 'clear' ? '해제 중…' : oneStopped ? '연결 정지 해제' : '정지 해제'}
                  </button>
                ) : null}
              </div>
              <p className="subtle-note">외부 앱에서 이미 시작된 행동은 멈추지 않습니다. 그 앱에서도 직접 멈춰 주세요.</p>
            </section>

            <section className="card" aria-labelledby="settings-quiet-title">
              <h2 id="settings-quiet-title" className="card-title">
                알림 · 방해 금지 시간
              </h2>
              <QuietHoursForm
                client={operator.client!}
                settings={data.notifications}
                onSaved={(text) => {
                  setNotice(text)
                  settings.reload()
                }}
              />
              <h3 className="card-title">알림을 받는 곳</h3>
              <ul className="list">
                {Object.entries(CHANNEL_LABELS).map(([channel, label]) => {
                  const on = data.delivery[channel]?.state === 'active'
                  return (
                    <li key={channel} className="list-row">
                      <span>{label}</span>
                      <Badge tone={on ? 'badge--ok' : 'badge--muted'}>{on ? '켜짐' : '아직 연결 안 됨'}</Badge>
                    </li>
                  )
                })}
              </ul>
            </section>

            <section className="card" aria-labelledby="settings-theme-title">
              <h2 id="settings-theme-title" className="card-title">
                화면 테마
              </h2>
              <div className="choice-row" role="radiogroup" aria-labelledby="settings-theme-title">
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
                    {mode === 'system' ? ' (기기 설정을 따름)' : ''}
                  </label>
                ))}
              </div>
              <p className="subtle-note">이 기기에만 적용됩니다.</p>
            </section>

            <section className="card" aria-labelledby="settings-account-title">
              <div className="card-head">
                <h2 id="settings-account-title" className="card-title">
                  내 계정
                </h2>
                <Badge tone={data.entity.role === 'admin' ? 'badge--ok' : 'badge--muted'}>{roleLabel(data.entity.role)}</Badge>
              </div>
              <p className="card-text">
                {data.entity.name} {data.entity.handle ? `(@${data.entity.handle})` : ''} · {entityStatusLabel(data.entity.status)}
              </p>
              <div className="btn-row">
                <LogoutButton />
                <Link className="btn btn--ghost" to="/login">
                  로그인 화면
                </Link>
              </div>
            </section>
            {passwordCard}

            <FoldCard title={`메뉴 즐겨찾기 ${prefs.favorites.length}개`}>
              <div className="grid grid-2">
                {NAV_ITEMS.map((item) => (
                  <label className="checkbox" key={item.path}>
                    <input
                      type="checkbox"
                      checked={prefs.favorites.includes(item.path)}
                      onChange={() => updatePrefs(toggleFavorite(prefs, item.path))}
                    />
                    <span>
                      {item.label} <span className="muted">— {item.hint}</span>
                    </span>
                  </label>
                ))}
              </div>
              <p className="subtle-note">메뉴 맨 위에 고정됩니다. 이 기기에만 저장됩니다.</p>
            </FoldCard>

            <FoldCard title={`운영 규칙 ${data.policies.length}개`}>
              {data.policies.length === 0 ? (
                <Empty>따로 정한 규칙이 없습니다. 기본값이 적용됩니다.</Empty>
              ) : (
                <CompactList label="운영 규칙 목록">
                  {data.policies.map((policy) => (
                    <CompactRow
                      key={policy.policyKey}
                      title={policy.policyKey}
                      status={{
                        label: policyStateLabel(policy.state),
                        tone: policy.state === 'active' ? 'badge--ok' : 'badge--muted',
                      }}
                      meta={[policyKindLabel(policy.kind), `${policy.version}번째 버전`]}
                      open={detail.selectedId === policy.policyKey}
                      onOpen={detail.openFrom(policy.policyKey)}
                    />
                  ))}
                </CompactList>
              )}
              <h3 className="card-title">지키는 원칙</h3>
              <ul className="bullet-list">
                {data.securityNotes.map((note) => (
                  <li key={note}>{note}</li>
                ))}
              </ul>
            </FoldCard>

            {selectedPolicy ? (
              <DetailSheet
                eyebrow="운영 규칙"
                title={selectedPolicy.policyKey}
                meta={`${policyKindLabel(selectedPolicy.kind)} · ${selectedPolicy.version}번째 버전`}
                badge={
                  <Badge tone={selectedPolicy.state === 'active' ? 'badge--ok' : 'badge--muted'}>
                    {policyStateLabel(selectedPolicy.state)}
                  </Badge>
                }
                onClose={detail.close}
                returnFocusRef={detail.triggerRef}
              >
                <DetailList
                  items={[
                    { label: '만료', value: selectedPolicy.expiresAt ? formatTime(selectedPolicy.expiresAt) : '없음' },
                    { label: '승인한 사람', value: selectedPolicy.approvedBy ?? '기록 없음' },
                    { label: '만든 때', value: formatTime(selectedPolicy.createdAt) },
                  ]}
                />
                <pre className="pre-block">{JSON.stringify(selectedPolicy.data, null, 2)}</pre>
                <p className="subtle-note">규칙은 이 화면에서 고치지 않습니다. 사용자가 결정한 뒤 DB 업데이트로 바꿉니다.</p>
              </DetailSheet>
            ) : null}

            <p className="subtle-note">
              DB 용량 {formatBytes(data.freeResource.observedBytes)} / {formatBytes(data.freeResource.limitBytes)} (
              {formatPercent(data.freeResource.percent)}) · <Link to="/ops?view=capacity">용량 자세히</Link>
            </p>
          </>
        ) : null}
      </AdminGate>
      <SystemStatusCard />
    </>
  )
}
