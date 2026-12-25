import { useEffect } from 'react'
import { FolderPlus, Home as HomeIcon, MessageCircle, Plus, Search, Star, StarOff, Tag as TagIcon, Trash2 } from 'lucide-react'
import { defineUi } from '../../core/module'
import { go } from '../../core/router'
import { LibraryDialogs } from './dialogs'
import { NoteOrganisation } from './header'
import { FolderPage, Home, TagPage, TrashPage } from './pages'
import { openPalette, Shortcuts } from './palette'
import { SearchPage } from './search'
import { LibrarySidebar } from './sidebar'
import { askAbout, followLibrary, newNote, noteToOrganise, openDialog, openSearch, setFavorite, trashNotes, useLibrary } from './state'
import { strings } from './strings'

function Overlay() {
  useEffect(followLibrary, [])
  return <><LibraryDialogs /><Shortcuts /></>
}
const starred = (id: string): boolean => useLibrary.getState().favorites.some((f) => f.id === id)
const onNote = (path: string): boolean => !!noteToOrganise(path)

export default defineUi({
  id: 'library',
  strings,
  routes: [{ path: '/', component: Home }, { path: '/folder/:id', component: FolderPage }, { path: '/tag/:id', component: TagPage }, { path: '/trash', component: TrashPage }, { path: '/search', component: SearchPage }],
  nav: [{ id: 'home', label: 'notes.home', icon: HomeIcon, path: '/', order: 0 }, { id: 'search', label: 'library.search', icon: Search, path: '/search', order: 5 }],
  commands: [
    { id: 'notes.new', label: 'notes.new', icon: Plus, shortcut: 'Ctrl+Shift+N', run: () => void newNote() },
    { id: 'library.palette', label: 'library.palette', icon: Search, shortcut: 'Ctrl+K', run: openPalette },
    { id: 'library.search', label: 'library.search', icon: Search, shortcut: 'Ctrl+Shift+F', keywords: 'buscar procurar encontrar find', run: openSearch },
    { id: 'library.home', label: 'notes.home', icon: HomeIcon, run: () => go('/') },
    { id: 'library.newFolder', label: 'library.newFolder', icon: FolderPlus, run: () => openDialog({ kind: 'folder' }) },
    { id: 'library.trashPage', label: 'library.trashPage', icon: Trash2, run: () => go('/trash') },
    { id: 'library.addToFolder', label: 'library.addToFolder', icon: FolderPlus, when: onNote, run: () => openDialog({ kind: 'add-to-folder', ids: [noteToOrganise()!] }) },
    { id: 'library.editTags', label: 'library.editTags', icon: TagIcon, when: onNote, run: () => openDialog({ kind: 'tags', ids: [noteToOrganise()!] }) },
    { id: 'library.favorite', label: 'library.favorite', icon: Star, when: (p) => onNote(p) && !starred(noteToOrganise(p)!), run: () => void setFavorite([noteToOrganise()!], true) },
    { id: 'library.unfavorite', label: 'library.unfavorite', icon: StarOff, when: (p) => onNote(p) && starred(noteToOrganise(p)!), run: () => void setFavorite([noteToOrganise()!], false) },
  ],
  noteActions: [
    { id: 'library.favorite', label: 'library.favorite', icon: Star, order: 10, when: (n) => !n.trashedAt && !starred(n.id), run: (n) => void setFavorite([n.id], true) },
    { id: 'library.unfavorite', label: 'library.unfavorite', icon: StarOff, order: 10, when: (n) => !n.trashedAt && starred(n.id), run: (n) => void setFavorite([n.id], false) },
    { id: 'library.addToFolder', label: 'library.addToFolder', icon: FolderPlus, order: 11, when: (n) => !n.trashedAt, run: (n) => openDialog({ kind: 'add-to-folder', ids: [n.id] }) },
    { id: 'library.editTags', label: 'library.editTags', icon: TagIcon, order: 12, when: (n) => !n.trashedAt, run: (n) => openDialog({ kind: 'tags', ids: [n.id] }) },
    { id: 'library.trash', label: 'library.trash', icon: Trash2, order: 1000, danger: true, when: (n) => !n.trashedAt, run: (n) => { go('/'); void trashNotes([n.id]) } },
  ],
  bulkActions: [{ id: 'library.ask', label: 'library.ask.notes', icon: MessageCircle, order: 5, run: askAbout }],
  slots: { sidebar: { order: 10, component: LibrarySidebar }, noteHeader: { order: 40, component: NoteOrganisation }, overlay: { order: 10, component: Overlay } },
})
