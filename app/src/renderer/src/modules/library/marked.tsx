import { MARK_CLOSE, MARK_OPEN } from '@shared/contracts/library'

/** Text from a search, with the words found highlighted. */
export function Marked({ text }: { text: string }) {
  return text.split(MARK_OPEN).map((part, i) => {
    const end = i ? part.indexOf(MARK_CLOSE) : -1
    return end < 0 ? <span key={i}>{part}</span> : <span key={i}><mark className="rounded-xs bg-accent-soft text-ink">{part.slice(0, end)}</mark>{part.slice(end + 1)}</span>
  })
}
