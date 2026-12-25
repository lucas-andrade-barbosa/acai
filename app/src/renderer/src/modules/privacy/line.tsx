import type { ReactNode } from 'react'

/** The kit's settings row, except that the control moves under the text when the window is narrow. */
export function Line({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex min-h-13 flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-2.5">
      <div className="min-w-0 flex-[1_1_11rem]"><p className="text-[13px] font-medium">{label}</p>{hint && <p className="mt-0.5 text-[12px] text-ink-2">{hint}</p>}</div>
      <div className="flex max-w-full shrink-0 items-center gap-2">{children}</div>
    </div>
  )
}
