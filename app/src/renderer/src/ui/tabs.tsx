import type { ReactNode } from 'react'
import { cx } from './index'

/**
 * A few views of one page side by side, one of them chosen. The arrows go from one to the next. Each tab has the id `<id>-<value>`,
 * for its panel to be named by.
 */
export function Tabs<V extends string>({ id, label, value, options, onChange, className }: {
  id: string; label: string; value: V; options: { value: V; label: string; after?: ReactNode }[]; onChange: (v: V) => void; className?: string
}) {
  return (
    <div role="tablist" aria-label={label} className={cx('flex gap-0.5 rounded-lg bg-fill p-0.5', className)} onKeyDown={(e) => {
      const by = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
      if (!by) return
      const next = options[(options.findIndex((o) => o.value === value) + by + options.length) % options.length]!.value
      onChange(next); document.getElementById(`${id}-${next}`)?.focus()
    }}>
      {options.map((o) => (
        <button key={o.value} id={`${id}-${o.value}`} type="button" role="tab" aria-selected={o.value === value} tabIndex={o.value === value ? 0 : -1} onClick={() => onChange(o.value)}
          className={cx('h-7 rounded-md px-3 text-[12px] font-medium', o.value === value ? 'bg-chosen text-ink shadow-sm ring-1 ring-line' : 'text-ink-2')}>{o.label}{o.after}</button>
      ))}
    </div>
  )
}
