import { useState } from 'react'
import { auroraApi, type NotificationSettingsData } from '../../lib/auroraApi'
import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * Quiet-hours editor of /settings (§12.3).
 *
 * There is no switch for email or push: no delivery service is connected, and a
 * checkbox that cannot do anything reads as if it were on (A45). The channels are
 * left out of the call, so saving a time never changes them.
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
            시작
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
            끝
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
        긴급 알림은 이 시간에도 받기
      </label>
      <div className="btn-row">
        <button type="button" className="btn" onClick={() => void save()} disabled={busy}>
          {busy ? '저장 중…' : '방해 금지 시간 저장'}
        </button>
      </div>
    </div>
  )
}
