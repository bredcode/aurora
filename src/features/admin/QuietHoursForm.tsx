import { useState } from 'react'
import { auroraApi, type NotificationSettingsData } from '../../lib/auroraApi'
import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * Quiet-hours editor shared by /notifications and /settings (§12.3).
 *
 * Email and web push are shown as unavailable and cannot be switched on here:
 * no delivery service is connected, and a toggle that pretends otherwise would
 * be a dead control.
 */
export function QuietHoursForm({
  client,
  settings,
  onSaved,
}: {
  client: SupabaseClient
  settings: NotificationSettingsData
  onSaved: (text: string, next: NotificationSettingsData) => void
}) {
  const [start, setStart] = useState(settings.quietStart)
  const [end, setEnd] = useState(settings.quietEnd)
  const [timezone, setTimezone] = useState(settings.timezone)
  const [criticalBypass, setCriticalBypass] = useState(settings.criticalBypass)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const save = async () => {
    setBusy(true)
    setError(null)
    try {
      const answer = await auroraApi.setNotificationPreferences(client, {
        quietStart: start,
        quietEnd: end,
        timezone,
        criticalBypass,
        channels: { web: true, email: false, push: false },
      })
      if (answer.ok && answer.data) onSaved(answer.message || '저장했습니다.', answer.data.notifications)
      else setError(answer.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="form">
      {error ? (
        <div className="notice notice--warn" role="alert">
          {error}
        </div>
      ) : null}
      <div className="grid grid-2">
        <div className="field">
          <label className="label" htmlFor="quiet-start">
            방해 금지 시작
          </label>
          <input
            id="quiet-start"
            className="input"
            type="time"
            value={start}
            onChange={(event) => setStart(event.target.value)}
          />
        </div>
        <div className="field">
          <label className="label" htmlFor="quiet-end">
            방해 금지 끝
          </label>
          <input
            id="quiet-end"
            className="input"
            type="time"
            value={end}
            onChange={(event) => setEnd(event.target.value)}
          />
        </div>
      </div>
      <div className="field">
        <label className="label" htmlFor="quiet-timezone">
          시간대
        </label>
        <input
          id="quiet-timezone"
          className="input"
          value={timezone}
          onChange={(event) => setTimezone(event.target.value)}
          placeholder="Asia/Seoul"
        />
      </div>
      <label className="checkbox">
        <input
          type="checkbox"
          checked={criticalBypass}
          onChange={(event) => setCriticalBypass(event.target.checked)}
        />
        긴급 알림은 방해 금지 시간에도 표시
      </label>
      <fieldset className="fieldset">
        <legend className="label">외부 채널</legend>
        <label className="checkbox">
          <input type="checkbox" checked disabled readOnly />
          이메일 — 발송 서비스 미연결 (켜려면 연결·수신 테스트 후 정책 변경)
        </label>
        <label className="checkbox">
          <input type="checkbox" checked={false} disabled readOnly />
          웹푸시 — 사용자 승인·수신 테스트 전에는 꺼짐
        </label>
      </fieldset>
      <div className="btn-row">
        <button type="button" className="btn" onClick={() => void save()} disabled={busy}>
          {busy ? '저장 중…' : '방해 금지 시간 저장'}
        </button>
        <span className="help">웹 알림 센터는 이 설정과 무관하게 항상 표시됩니다.</span>
      </div>
    </div>
  )
}
