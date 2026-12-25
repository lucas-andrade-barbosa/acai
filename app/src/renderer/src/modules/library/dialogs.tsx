import { useCallback, useEffect, useMemo, useState } from 'react'
import { House, Tag as TagIcon } from 'lucide-react'
import { enhanceContract, USUAL_TEMPLATE, type TemplateRule } from '@shared/contracts/enhance'
import type { Folder, Tag, Template } from '@shared/types'
import { client } from '../../core/api'
import { useT } from '../../core/i18n'
import { mainKey } from '../../core/platform'
import { useQuery } from '../../core/query'
import { go } from '../../core/router'
import { useSetting } from '../../core/settings'
import { Button, cx, Dialog, Field, Input, Select, Textarea, toast, toastError } from '../../ui'
import { Picker } from '../../ui/picker'
import { folderSaver } from './folder-save'
import { FOLDER_ICONS, folderIcon, TAG_COLORS, tagColor } from './icons'
import { addToFolder, lineage, notes, openDialog, summariesOf, tagNotes, tree, useLibrary } from './state'

const enhance = client(enhanceContract)

/** Whatever library dialog is open. */
export function LibraryDialogs() {
  const dialog = useLibrary((s) => s.dialog)
  const close = () => openDialog(null)
  switch (dialog?.kind) {
    case 'add-to-folder': return <AddToFolder ids={dialog.ids} onClose={close} />
    case 'tags': return <EditTags ids={dialog.ids} onClose={close} />
    case 'folder': return <FolderDialog key={dialog.folder?.id ?? 'new'} {...dialog} onClose={close} />
    case 'move-folder': return <MoveFolder folder={dialog.folder} onClose={close} />
    case 'tag': return <TagDialog key={dialog.tag.id} tag={dialog.tag} onClose={close} />
    default: return null
  }
}
const path = (folders: Folder[], f: Folder): string => lineage(folders, f.id).map((x) => x.name).join(' / ')

function AddToFolder({ ids, onClose }: { ids: string[]; onClose: () => void }) {
  const { t } = useT()
  const folders = useLibrary((s) => s.folders)
  const items = useMemo(() => tree(folders).map(({ folder: f, depth }) => ({ id: f.id, label: f.name, text: path(folders, f), icon: folderIcon(f.icon), depth })), [folders])
  return <Picker title={t('library.addToFolder')} placeholder={t('library.findFolder')} empty={t('library.noFolders')} items={items} onClose={onClose}
    onPick={(id) => { onClose(); void addToFolder(ids, folders.find((f) => f.id === id)!) }}
    create={{ label: (name) => t('library.createFolder', { name }), run: (name) => { onClose(); notes.saveFolder({ name }).then((f) => addToFolder(ids, f), toastError) } }} />
}

function MoveFolder({ folder, onClose }: { folder: Folder; onClose: () => void }) {
  const { t } = useT()
  const folders = useLibrary((s) => s.folders)
  const items = useMemo(() => [
    { id: '', label: t('library.topLevel'), icon: House, checked: folder.parentId === null },
    ...tree(folders).filter(({ folder: f }) => !lineage(folders, f.id).some((x) => x.id === folder.id)).map(({ folder: f, depth }) => ({ id: f.id, label: f.name, text: path(folders, f), icon: folderIcon(f.icon), depth, checked: f.id === folder.parentId })),
  ], [folders, folder]) // eslint-disable-line react-hooks/exhaustive-deps
  return <Picker title={t('library.moveFolder', { name: folder.name })} placeholder={t('library.findFolder')} items={items} onClose={onClose}
    onPick={(id) => { onClose(); notes.saveFolder({ id: folder.id, name: folder.name, parentId: id || null }).catch(toastError) }} />
}

/** Ticks tags for one note or many. A tag is ticked when every note has it. */
function EditTags({ ids, onClose }: { ids: string[]; onClose: () => void }) {
  const { t } = useT()
  const tags = useLibrary((s) => s.tags)
  const [on, setOn] = useState<ReadonlySet<string> | null>(null)
  const read = useCallback(() => { summariesOf(ids).then((rows) => setOn(new Set(rows[0]?.tagIds.filter((id) => rows.every((r) => r.tagIds.includes(id))))), toastError) }, [ids])
  useEffect(read, [read])
  const set = (tagId: string, to: boolean) => {
    setOn((s) => { const next = new Set(s); if (to) next.add(tagId); else next.delete(tagId); return next })
    // when some notes could not be changed, the ticks show what is really there
    void tagNotes(ids, tagId, to).then((done) => { if (done.length < ids.length) read() })
  }
  return <Picker title={t('library.editTags')} placeholder={t('library.findTag')} empty={t('library.noTags')} onClose={onClose} width={440}
    items={tags.map((x) => ({ id: x.id, label: x.name, icon: TagIcon, checked: on?.has(x.id) ?? false }))}
    onPick={(id) => { if (on) set(id, !on.has(id)) }} footer={t('library.tagsHint')}
    create={{ label: (name) => t('library.createTag', { name }), run: (name) => { notes.saveTag({ name }).then((x) => set(x.id, true), toastError) } }} />
}

function FolderDialog({ folder, parentId, addIds, onClose }: { folder?: Folder; parentId?: string | null; addIds?: string[]; onClose: () => void }) {
  const { t } = useT()
  const folders = useLibrary((s) => s.folders)
  const [name, setName] = useState(folder?.name ?? '')
  const [icon, setIcon] = useState(folder?.icon ?? 'folder')
  const [parent, setParent] = useState(folder ? folder.parentId ?? '' : parentId ?? '')
  const [description, setDescription] = useState(folder?.description ?? '')
  const [instructions, setInstructions] = useState(folder?.instructions ?? '')
  const [templates, setTemplates] = useState<Template[]>([])
  const [chosen, setChosen] = useState<{ was: string; now: string }>({ was: '', now: '' })
  const folderId = folder?.id
  useEffect(() => {
    let open = true
    void Promise.all([enhance.templates(), enhance.folderTemplates()]).then(([all, byFolder]) => {
      if (!open) return
      const now = (folderId && byFolder[folderId]) || ''
      setTemplates(all)
      setChosen({ was: now, now })
    }, toastError)
    return () => { open = false }
  }, [folderId])
  // what the folders around it give, asked again when it is put inside another
  const around = useQuery(`template-in:${parent}`, () => enhance.templateIn({ folderId: parent || null })).data
  const ruled = useSetting<TemplateRule[]>('enhance.rules')[0].length > 0
  const inherited = around?.from.by === 'folder' ? t('library.template.from', { template: templates.find((x) => x.id === around.templateId)?.name ?? '', folder: around.from.folder }) : null
  const [saveAll] = useState(() => folderSaver(folderId, notes, enhance))
  const [busy, setBusy] = useState(false)
  const parents = [{ value: '', label: t('library.topLevel') }, ...tree(folders).filter(({ folder: f }) => !folder || !lineage(folders, f.id).some((x) => x.id === folder.id)).map(({ folder: f }) => ({ value: f.id, label: path(folders, f) }))]
  const save = async () => {
    if (!name.trim() || busy) return
    setBusy(true)
    try {
      const id = await saveAll({ name: name.trim(), icon, parentId: parent || null, description, instructions }, chosen.now === chosen.was ? undefined : chosen.now || null, addIds)
      onClose()
      if (!folder && !addIds) go(`/folder/${id}`)
    } catch (e) { toastError(e); setBusy(false) }
  }
  return (
    <Dialog open onClose={onClose} title={t(folder ? 'library.editFolder' : 'library.newFolder')} footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button variant="primary" disabled={!name.trim() || busy} onClick={() => void save()}>{t(folder ? 'common.save' : 'common.create')}</Button></>}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void save() }} onKeyDown={(e) => { if (e.key === 'Enter' && mainKey(e)) { e.preventDefault(); void save() } }}>
        <Field label={t('library.name')}><Input autoFocus maxLength={120} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <div role="radiogroup" aria-label={t('library.icon')} className="flex flex-wrap gap-1" onKeyDown={(e) => {
          const by = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
          if (!by) return
          e.preventDefault()
          const all = Object.keys(FOLDER_ICONS), next = (all.indexOf(icon) + by + all.length) % all.length
          setIcon(all[next]!); (e.currentTarget.children[next] as HTMLElement).focus()
        }}>
          {Object.entries(FOLDER_ICONS).map(([id, Icon]) => <button key={id} type="button" role="radio" aria-checked={id === icon} aria-label={t(`library.icon.${id}`)} title={t(`library.icon.${id}`)} tabIndex={id === icon ? 0 : -1} onClick={() => setIcon(id)} className={cx('flex size-8 items-center justify-center rounded-lg', id === icon ? 'bg-accent-soft text-accent' : 'text-ink-2 hover:bg-fill')}><Icon size={16} aria-hidden /></button>)}
        </div>
        {parents.length > 1 && <div className="space-y-1.5"><span className="block text-[12px] font-medium text-ink-2">{t('library.inside')}</span><Select label={t('library.inside')} value={parent} onChange={setParent} options={parents} className="w-full" /></div>}
        <Field label={t('library.description')}><Textarea maxLength={2000} rows={2} className="!min-h-14" value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
        <Field label={t('library.instructions')} hint={t('library.instructions.hint')}><Textarea maxLength={8000} value={instructions} onChange={(e) => setInstructions(e.target.value)} /></Field>
        {templates.length > 0 && <div className="space-y-1.5">
          <span className="block text-[12px] font-medium text-ink-2">{t('library.template')}</span>
          <Select label={t('library.template')} value={chosen.now} onChange={(now) => setChosen((c) => ({ ...c, now }))} options={[
            { value: '', label: inherited ?? t(ruled ? 'library.template.rules' : 'library.template.usual') },
            ...(inherited || ruled || chosen.now === USUAL_TEMPLATE ? [{ value: USUAL_TEMPLATE, label: t('library.template.none') }] : []),
            ...templates.filter((x) => x.enabled || x.id === chosen.now || x.id === chosen.was).map((x) => ({ value: x.id, label: x.name })),
          ]} className="w-full" />
          <span className="block text-[12px] text-ink-3">{t('library.template.hint')}</span>
        </div>}
        <button type="submit" hidden />
      </form>
    </Dialog>
  )
}

function TagDialog({ tag, onClose }: { tag: Tag; onClose: () => void }) {
  const { t } = useT()
  const [name, setName] = useState(tag.name)
  const [color, setColor] = useState(tag.color ?? TAG_COLORS[0])
  const save = async () => { try { await notes.saveTag({ id: tag.id, name: name.trim(), color }); toast(t('library.tagSaved')); onClose() } catch (e) { toastError(e) } }
  return (
    <Dialog open onClose={onClose} width={400} title={t('library.editTag')} footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button variant="primary" disabled={!name.trim()} onClick={() => void save()}>{t('common.save')}</Button></>}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (name.trim()) void save() }}>
        <Field label={t('library.name')}><Input autoFocus maxLength={60} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <div role="group" aria-label={t('library.color')} className="flex gap-2">{TAG_COLORS.map((c) => <button key={c} type="button" aria-pressed={c === color} aria-label={t(`library.color.${c}`)} onClick={() => setColor(c)} style={{ background: tagColor({ color: c }) }} className={cx('size-6 rounded-full', c === color && 'ring-2 ring-line-strong ring-offset-2 ring-offset-(--elevated)')} />)}</div>
      </form>
    </Dialog>
  )
}
