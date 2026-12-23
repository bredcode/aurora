import { Fragment, type ReactNode } from 'react'

/**
 * Agents answer in light Markdown. This renders the parts they actually use —
 * headings, lists, tables, bold, code and links — as React nodes, never as HTML, so
 * a report cannot inject markup. Anything it does not know stays as the text it was.
 */
export function RichText({ text }: { text: string }) {
  return <div className="rich-text">{blocks(text)}</div>
}

const INLINE = /(\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\)|https?:\/\/[^\s<>"'`)\]]+)/g

function inline(text: string): ReactNode[] {
  return text.split(INLINE).map((part, index) => {
    if (index % 2 === 0) return part
    if (part.startsWith('**')) return <strong key={index}>{part.slice(2, -2)}</strong>
    if (part.startsWith('`')) return <code key={index} className="code-inline">{part.slice(1, -1)}</code>
    const named = /^\[([^\]]+)\]\((.+)\)$/.exec(part)
    const trailing = named ? '' : (/[.,;:!?]+$/.exec(part)?.[0] ?? '')
    const href = named ? named[2] : part.slice(0, part.length - trailing.length)
    return (
      <span key={index}>
        <a href={href} target="_blank" rel="noopener noreferrer">
          {named ? named[1] : href}
        </a>
        {trailing}
      </span>
    )
  })
}

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((cell) => cell.trim())

function blocks(text: string): ReactNode[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const out: ReactNode[] = []
  let at = 0
  const take = (match: (line: string) => boolean) => {
    const start = at
    while (at < lines.length && match(lines[at])) at += 1
    return lines.slice(start, at)
  }
  const isBullet = (line: string) => /^\s*[-*•]\s+/.test(line)
  const isNumber = (line: string) => /^\s*\d+[.)]\s+/.test(line)
  const isTable = (index: number) =>
    lines[index]?.includes('|') && /^\s*\|?[\s:|-]*-{2,}[\s:|-]*$/.test(lines[index + 1] ?? '')

  while (at < lines.length) {
    const line = lines[at]
    const key = at
    if (!line.trim()) {
      at += 1
    } else if (line.startsWith('```')) {
      at += 1
      const code = take((row) => !row.startsWith('```'))
      at += 1
      out.push(<pre key={key} className="pre-block">{code.join('\n')}</pre>)
    } else if (/^#{1,6}\s+/.test(line)) {
      out.push(<h4 key={key}>{inline(line.replace(/^#+\s+/, ''))}</h4>)
      at += 1
    } else if (isTable(at)) {
      const head = cells(line)
      at += 2
      const rows = take((row) => row.includes('|')).map(cells)
      out.push(
        <div key={key} className="table-wrap" tabIndex={0} role="region" aria-label="표">
          <table className="table">
            <thead>
              <tr>{head.map((cell, i) => <th key={i} scope="col">{inline(cell)}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((row, i) => (
                <tr key={i}>{row.map((cell, j) => <td key={j}>{inline(cell)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>,
      )
    } else if (isBullet(line)) {
      const items = take(isBullet)
      out.push(<ul key={key}>{items.map((item, i) => <li key={i}>{inline(item.replace(/^\s*[-*•]\s+/, ''))}</li>)}</ul>)
    } else if (isNumber(line)) {
      const items = take(isNumber)
      out.push(<ol key={key}>{items.map((item, i) => <li key={i}>{inline(item.replace(/^\s*\d+[.)]\s+/, ''))}</li>)}</ol>)
    } else {
      const start = at
      at += 1
      while (
        at < lines.length &&
        lines[at].trim() &&
        !isBullet(lines[at]) &&
        !isNumber(lines[at]) &&
        !isTable(at) &&
        !/^(#{1,6}\s|```)/.test(lines[at])
      ) {
        at += 1
      }
      out.push(
        <p key={key}>
          {lines.slice(start, at).map((row, i) => (
            <Fragment key={i}>
              {i > 0 ? <br /> : null}
              {inline(row)}
            </Fragment>
          ))}
        </p>,
      )
    }
  }
  return out
}
