import type { ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'

/** The part of a card to be read before deciding. It scrolls, so it can have the focus. */
export const CARD_TEXT = 'selectable max-h-80 overflow-y-auto border-y border-line py-1.5 text-[13px]/5'

/** Something in an answer that waits for the person: what it is, all of it, and the buttons to decide. */
export function Card({ label, icon: Icon, title, about, children, buttons, status, after }: { label: string; icon: LucideIcon; title: string; about: ReactNode; children: ReactNode; buttons: ReactNode; status: string; after?: ReactNode }) {
  return (
    <section aria-label={label} className="mt-3 rounded-xl border border-line">
      <header className="flex items-start gap-2 px-3 pt-2.5 pb-2">
        <Icon size={14} className="mt-0.5 shrink-0 text-ink-2" aria-hidden />
        <div className="min-w-0 flex-1 text-[13px]/5"><p className="font-medium">{title}</p><p className="text-[12px] text-ink-2">{about}</p></div>
      </header>
      {children}
      <div className="flex flex-wrap items-center gap-1.5 px-3 py-2">{buttons}<p role="status" className="min-w-0 text-[12px] text-ink-2">{status}</p>{after}</div>
    </section>
  )
}
