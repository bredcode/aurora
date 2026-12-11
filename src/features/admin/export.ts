/** Export helpers for /reports: local copies of what the server returned. */

/**
 * Builds a downloadable text file in the browser. Export is a local copy of
 * what the server returned; it does not call a second API.
 */
export function downloadText(filename: string, text: string, mime = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([text], { type: mime })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(url)
}

export function toMarkdown(report: {
  id: string
  kind: string
  status: string
  summary: string
  createdAt: string
  authorName: string | null
  sources: { url: string | null; title: string | null }[]
  bodyPreview: string
  body?: Record<string, unknown>
  evidence?: unknown
  task?: { id: string; title: string } | null
}): string {
  const bodyText =
    (report.body && typeof report.body.text === 'string' && report.body.text) ||
    (report.body && typeof report.body.markdown === 'string' && report.body.markdown) ||
    report.bodyPreview
  const lines = [
    `# 보고서 ${report.summary}`,
    '',
    `- id: ${report.id}`,
    `- 종류: ${report.kind}`,
    `- 상태: ${report.status}`,
    `- 작성: ${report.authorName ?? '알 수 없음'}`,
    `- 작성 시각: ${report.createdAt}`,
    report.task ? `- 업무: ${report.task.title} (${report.task.id})` : '',
    '',
    '## 본문',
    '',
    bodyText,
    '',
    '## 출처',
    '',
    ...(report.sources.length > 0
      ? report.sources.map((source, index) => `${index + 1}. ${source.title ?? '제목 없음'} — ${source.url ?? '주소 없음'}`)
      : ['기록된 출처가 없습니다.']),
    '',
    '## 원본 증거 (JSON)',
    '',
    '```json',
    JSON.stringify(report.evidence ?? [], null, 2),
    '```',
    '',
  ]
  return lines.filter((line) => line !== '').join('\n')
}
