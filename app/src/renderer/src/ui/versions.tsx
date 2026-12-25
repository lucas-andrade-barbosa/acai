import { useState } from 'react'
import { History } from 'lucide-react'
import { dropSources } from '@shared/sources'
import { t, useT } from '../core/i18n'
import { Button, Dialog, Empty, Spinner, toastError } from './index'

export interface Version { id: string; createdAt: number; markdown: string; /** the second line in the list */ detail?: string }

/** Earlier versions of a text, to read and to bring back. `body` says what happens to the text of now. */
export function VersionsDialog({ list, words, onUse, onClose }: { list: Version[] | undefined; words: { title: string; body: string; use: string; none: string }; /** resolves when the version is in place */ onUse: (id: string) => Promise<void>; onClose: () => void }) {
  const { lang } = useT()
  const [picked, setPicked] = useState<string | null>(null)
  const shown = list?.find((v) => v.id === picked) ?? list?.[0]
  const use = async () => { try { await onUse(shown!.id); onClose() } catch (e) { toastError(e) } }
  return (
    <Dialog open width={760} onClose={onClose} title={words.title} description={words.body} footer={<><Button variant="ghost" onClick={onClose}>{t('common.close')}</Button><Button variant="primary" disabled={!shown} onClick={() => void use()}>{words.use}</Button></>}>
      {!list ? <Spinner /> : !shown ? <Empty icon={History} title={words.none} /> : (
        <div className="grid grid-cols-[200px_1fr] gap-4 max-[640px]:grid-cols-1">
          <ul className="max-h-[50vh] space-y-0.5 overflow-y-auto">{list.map((v) => (
            <li key={v.id}><button type="button" aria-pressed={v === shown} onClick={() => setPicked(v.id)} className={`w-full rounded-lg px-2.5 py-1.5 text-left text-[13px] hover:bg-fill ${v === shown ? 'bg-fill' : ''}`}>
              <span className="block font-medium">{new Date(v.createdAt).toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'short' })}</span>{v.detail && <span className="block truncate text-[12px] text-ink-2">{v.detail}</span>}</button></li>))}</ul>
          <pre tabIndex={0} aria-label={words.title} className="selectable max-h-[50vh] overflow-y-auto rounded-xl bg-fill p-3 font-sans text-[13px]/5 whitespace-pre-wrap">{plain(shown.markdown)}</pre>
        </div>
      )}
    </Dialog>
  )
}
/** Markdown read as text: no links, stars or number signs. */
const plain = (md: string): string => dropSources(md).replace(/^#+ /gm, '').replace(/\*\*/g, '').replace(/^(\s*)- (?!\[)/gm, '$1• ').replace(/\n\n(?=\s*(•|- \[))/g, '\n')
