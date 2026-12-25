import { useEffect, useState } from 'react'
import { FileText, FolderPlus, Plus, RefreshCw, Users } from 'lucide-react'
import { notesContract } from '@shared/contracts/notes'
import { sharedFoldersContract, type MentionView, type SharedFolder, type SyncStatus } from '@shared/contracts/shared-folders'
import { client, useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { useQuery } from '../../core/query'
import { go } from '../../core/router'
import { Button, confirm, Empty, IconButton, Page, Spinner, toastError } from '../../ui'
import { openExternal, useServer } from '../share/state'
import { openDialog, sharedFolders, useFolders } from './state'

const notes = client(notesContract)
const PROBLEMS: Record<string, string> = {
  server_offline: 'sharedFolders.sync.offline', server_quota_full: 'error.server_quota_full', server_folder_full: 'error.server_folder_full',
  server_too_large: 'error.server_too_large', server_invalid_input: 'error.server_too_large',
}

function Folder({ folder }: { folder: SharedFolder }) {
  const { t } = useT()
  const server = useServer()
  const q = useQuery(`shared-folder-notes:${folder.folderId}`, () => notes.list({ folderId: folder.folderId, limit: 200 }))
  useEvent(notesContract, 'changed', q.reload)
  useEvent(sharedFoldersContract, 'changed', q.reload)
  const added = folder.people.some((p) => p.email === server?.user?.email)

  const create = async (): Promise<void> => {
    try { go(`/note/${(await notes.create({ folderId: folder.folderId })).id}`) } catch (e) { toastError(e) }
  }
  const stop = async (): Promise<void> => {
    if (!(await confirm({ title: t('sharedFolders.folder.stop.title', { name: folder.name }), body: t('sharedFolders.folder.stop.body'), confirm: t('sharedFolders.folder.stop'), danger: true }))) return
    try { await sharedFolders.stop({ id: folder.id }) } catch (e) { toastError(e) }
  }
  const leave = async (): Promise<void> => {
    if (!(await confirm({ title: t('sharedFolders.folder.leave.title', { name: folder.name }), body: t('sharedFolders.folder.leave.body'), confirm: t('sharedFolders.folder.leave'), danger: true }))) return
    try { await sharedFolders.leave({ id: folder.id }) } catch (e) { toastError(e) }
  }

  return (
    <section aria-label={folder.name} className="mb-6 rounded-xl border border-line bg-raised">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
        <div className="min-w-40 flex-1">
          <h2 className="text-[14px] font-semibold break-words">{folder.name}</h2>
          <p className="text-[12px] text-ink-2">{folder.role === 'owner' ? t(`sharedFolders.folder.mine.${folder.visibility}`, { n: folder.people.length }) : t(`sharedFolders.folder.from.${folder.role}`, { name: folder.owner })}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {folder.role !== 'viewer' && folder.pending !== 'stop' && <Button size="sm" icon={Plus} onClick={() => void create()}>{t('notes.new')}</Button>}
          {folder.role === 'owner' && folder.pending !== 'stop' && <Button size="sm" onClick={() => openDialog({ kind: 'share', folder })}>{t('sharedFolders.folder.manage')}</Button>}
          {folder.role === 'owner' && folder.pending !== 'stop' && <Button size="sm" variant="ghost" onClick={() => void stop()}>{t('sharedFolders.folder.stop')}</Button>}
          {folder.role !== 'owner' && added && folder.visibility === 'members' && <Button size="sm" variant="ghost" onClick={() => void leave()}>{t('sharedFolders.folder.leave')}</Button>}
        </div>
      </header>
      {(folder.pending || !!folder.leaving.length || !!folder.held.length) && (
        <div role="status" className="space-y-1 border-t border-line bg-fill px-4 py-2.5 text-[12px] text-ink">
          {folder.pending && <p>{t(`sharedFolders.pending.${folder.pending}`)}</p>}
          {folder.pending !== 'stop' && !!folder.leaving.length && <p>{t('sharedFolders.pending.leaving', { n: folder.leaving.length })}</p>}
          {folder.role !== 'viewer' && folder.pending !== 'stop' && !!folder.held.length && <div className="flex flex-wrap items-center justify-between gap-2"><p className="min-w-40 flex-1">{t('sharedFolders.held', { n: folder.held.length })}</p><Button size="sm" onClick={() => void sharedFolders.sendHeld({ id: folder.id }).catch(toastError)}>{t('sharedFolders.held.send')}</Button></div>}
        </div>
      )}
      {!q.data ? <div className="px-4 pb-3"><Spinner /></div> : !q.data.length ? <p className="border-t border-line px-4 py-3 text-[13px] text-ink-3">{t('sharedFolders.folder.empty')}</p> : (
        <ul className="border-t border-line p-1">{q.data.map((n) => <li key={n.id}><button type="button" onClick={() => go(`/note/${n.id}`)} className="flex h-10 w-full items-center gap-3 rounded-lg px-3 text-left hover:bg-fill"><FileText size={15} className="shrink-0 text-ink-3" aria-hidden /><span className="truncate text-[13px]">{n.title || t('common.untitled')}</span></button></li>)}</ul>
      )}
    </section>
  )
}

/** Folders of a server or account this app is not signed in to: they stay shared, and that has to be said. */
function Away({ folders }: { folders: SharedFolder[] }) {
  const { t } = useT()
  if (!folders.length) return null
  const stop = async (f: SharedFolder): Promise<void> => {
    if (!(await confirm({ title: t('sharedFolders.folder.stop.title', { name: f.name }), body: t('sharedFolders.away.stop.body'), confirm: t('sharedFolders.folder.stop'), danger: true }))) return
    try { await sharedFolders.stop({ id: f.id }) } catch (e) { toastError(e) }
  }
  return (
    <section aria-label={t('sharedFolders.away')} className="mb-6 rounded-xl border border-line bg-raised px-4 py-3 text-left">
      <h2 className="text-[13px] font-semibold">{t('sharedFolders.away')}</h2>
      <p className="text-[12px] text-ink-2">{t('sharedFolders.away.about')}</p>
      <ul className="mt-2 text-[13px]">{folders.map((f) => (
        <li key={f.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-1">
          <span className="min-w-40 flex-1 break-words">{f.name}<span className="block text-[12px] text-ink-2">{f.role === 'owner' ? `${f.owner} · ${t(f.visibility === 'workspace' ? 'sharedFolders.folder.who.workspace' : 'sharedFolders.folder.who.members')}` : t(`sharedFolders.folder.from.${f.role}`, { name: f.owner })}</span></span>
          {f.role === 'owner' && (f.pending === 'stop' ? <span role="status" className="text-[12px] text-danger">{t('sharedFolders.away.stopping')}</span> : <Button size="sm" variant="ghost" onClick={() => void stop(f)}>{t('sharedFolders.folder.stop')}</Button>)}
        </li>
      ))}</ul>
    </section>
  )
}

function Mentions() {
  const { t } = useT()
  const [list, setList] = useState<MentionView[]>([])
  useEffect(() => {
    // shown with what was new, then marked as read
    sharedFolders.mentions().then((found) => { setList(found); if (found.some((m) => !m.read)) void sharedFolders.readMentions() }).catch(() => undefined)
  }, [])
  if (!list.length) return null
  return (
    <section aria-label={t('sharedFolders.mentions')} className="mb-6">
      <h2 className="mb-2 text-[14px] font-semibold">{t('sharedFolders.mentions')}</h2>
      <ul className="space-y-1">{list.slice(0, 5).map((m) => (
        <li key={m.commentId}><button type="button" onClick={() => (m.noteId ? go(`/note/${m.noteId}`) : openExternal(m.url))} className="w-full rounded-lg px-2 py-1.5 text-left hover:bg-fill">
          <span className="block text-[13px] font-medium">{t('sharedFolders.mentions.in', { name: m.author, title: m.title || t('common.untitled') })}{!m.read && <span className="ml-2 rounded-full bg-fill px-2 py-0.5 text-[11px] font-normal">{t('sharedFolders.mentions.new')}</span>}</span>
          <span className="block truncate text-[12px] text-ink-2">{m.body}</span>
        </button></li>
      ))}</ul>
    </section>
  )
}

export function SharedFoldersScreen() {
  const { t, lang } = useT()
  const server = useServer()
  const q = useFolders()
  const [status, setStatus] = useState<SyncStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const refresh = async (): Promise<void> => {
    setBusy(true)
    try { setStatus(await sharedFolders.sync()) } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  useEffect(() => { if (server?.user) void refresh() }, [server?.user?.id])

  if (!server) return <div className="p-8"><Spinner /></div>
  const here = q.data?.filter((f) => !f.away)
  const away = q.data?.filter((f) => f.away) ?? []
  if (!server.user) return <Page title={t('sharedFolders.title')}><Away folders={away} /><Empty icon={Users} title={t('sharedFolders.needServer')}><Button onClick={() => go('/settings/server')}>{t('share.setUp')}</Button></Empty></Page>
  return (
    <Page title={t('sharedFolders.title')} actions={<>
      <IconButton icon={RefreshCw} label={t('sharedFolders.sync')} disabled={busy} onClick={() => void refresh()} />
      <Button variant="primary" icon={FolderPlus} onClick={() => openDialog({ kind: 'share' })}>{t('sharedFolders.folder.share')}</Button>
    </>}>
      <p role="status" className="-mt-3 mb-5 text-[12px] text-ink-3">{status?.error ? t(PROBLEMS[status.error] ?? 'sharedFolders.sync.failed') : status?.lastSync ? t('sharedFolders.sync.done', { time: new Date(status.lastSync).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' }) }) : t('sharedFolders.sync.working')}</p>
      <Mentions />
      {!here ? <Spinner /> : !here.length ? <Empty icon={Users} title={t('sharedFolders.empty')} body={t('sharedFolders.empty.body')} /> : here.map((f) => <Folder key={f.id} folder={f} />)}
      <Away folders={away} />
    </Page>
  )
}
