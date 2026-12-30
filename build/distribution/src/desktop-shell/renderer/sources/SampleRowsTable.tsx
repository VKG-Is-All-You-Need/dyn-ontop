function cellText(val: unknown): string {
  if (val === null || val === undefined) return 'NULL'
  if (typeof val === 'object') return JSON.stringify(val)
  return String(val)
}

/** The last part of a web identifier; anything else stays as it is. */
export function shortName(value: string): string {
  return /^https?:\/\//.test(value) ? (value.split(/[/#]/).filter(Boolean).pop() ?? value) : value
}

export function SampleRowsTable({
  columns,
  rows,
  total,
  title,
  chinese,
  shortNames = false
}: {
  columns: string[]
  rows: unknown[][]
  /** Left out when only the first rows were read and the full count is unknown. */
  total?: number
  title?: string
  chinese: boolean
  shortNames?: boolean
}): React.JSX.Element {
  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <div className="mb-2 flex items-center justify-between">
        <h4 className="text-sm font-semibold">{title ? <span className="font-mono">{title} · </span> : null}
          {total === undefined
            ? chinese ? `内容（先看前 ${rows.length} 行）` : `Content (first ${rows.length} rows)`
            : total > rows.length
              ? chinese ? `内容（共 ${total} 行，先看前 ${rows.length} 行）` : `Content (first ${rows.length} of ${total} rows)`
              : chinese ? `内容（共 ${rows.length} 行）` : `Content (${rows.length} rows)`}</h4>
      </div>
      <div className="max-h-72 overflow-auto rounded-lg border border-border">
        <table className="w-full text-left text-xs">
          <thead className="sticky top-0 bg-muted text-xs text-muted-foreground">
            <tr>
              {columns.map((col) => (
                <th key={col} className="whitespace-nowrap px-3 py-2 font-mono font-medium">
                  {col}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, rIdx) => (
              <tr key={rIdx} className="border-t border-border/70 hover:bg-muted/40">
                {row.map((cell, cIdx) => (
                  <td key={cIdx} title={cellText(cell)} className="max-w-60 truncate px-3 py-1.5 font-mono">
                    {shortNames ? shortName(cellText(cell)) : cellText(cell)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
