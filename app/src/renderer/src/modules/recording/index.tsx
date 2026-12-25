import { Circle, Copy, MessageSquareText, Mic, Pause, Square, Trash2 } from 'lucide-react'
import { matchPath, useRouter } from '../../core/router'
import { defineUi } from '../../core/module'
import { toastError } from '../../ui'
import { RecordingBar, SidebarRecording, TitleRecording } from './bar'
import { CallCard } from './calls'
import { useAgainEvents } from './again'
import { againStrings } from './again-strings'
import { AudioSettings } from './audio-settings'
import { CapturePage } from './capture'
import { macStrings } from './mac-strings'
import { copyLines, order, recording, removeAll, startRecording, useRecording, useRecordingEvents } from './live'
import { OpenTranscript } from './open-transcript'
import { TranscriptPanel } from './panel'
import { strings } from './strings'

const RecordingEvents = () => { useRecordingEvents(); useAgainEvents(); return <CallCard /> }
const openNote = (path: string): string | undefined => matchPath('/note/:id', path)?.id
const isRecording = (): boolean => useRecording.getState().noteId !== null

export default defineUi({
  id: 'recording',
  strings: { 'pt-BR': { ...strings['pt-BR'], ...againStrings['pt-BR'], ...macStrings['pt-BR'] }, en: { ...strings.en, ...againStrings.en, ...macStrings.en } },
  // the hidden window that hears the microphone and the computer
  routes: [{ path: '/capture', component: CapturePage, bare: true }],
  settings: [{ id: 'audio', label: 'audio.title', icon: Mic, order: 10, group: 'personal', component: AudioSettings, keywords: 'microfone microphone som sound áudio audio' }],
  notePanels: [{ id: 'transcript', label: 'transcript.title', icon: MessageSquareText, order: 10, component: TranscriptPanel }],
  noteActions: [
    { id: 'transcript.copy', label: 'transcript.copyAll', icon: Copy, order: 30, when: (n) => n.startedAt !== null || n.source === 'import', run: (n) => { recording.transcript({ noteId: n.id }).then(copyLines, toastError) } },
    { id: 'transcript.delete', label: 'transcript.deleteAll', icon: Trash2, order: 80, danger: true, when: (n) => n.startedAt !== null || n.source === 'import', run: (n) => void removeAll(n.id) },
  ],
  commands: [
    { id: 'recording.start', label: 'rec.start', icon: Circle, when: (path) => !!openNote(path) && !isRecording(), run: () => { const id = openNote(useRouter.getState().path); if (id) void startRecording(id) } },
    { id: 'recording.pause', label: 'rec.pause', icon: Pause, when: () => useRecording.getState().state === 'recording', run: () => order('pause') },
    { id: 'recording.stop', label: 'rec.stop', icon: Square, when: isRecording, run: () => order('stop') },
  ],
  slots: {
    overlay: { order: 0, component: RecordingEvents },
    // right before the button that writes the notes
    noteHeader: { order: 15, component: OpenTranscript },
    noteFooter: { order: 10, component: RecordingBar },
    sidebarFooter: { order: 0, component: SidebarRecording },
    titleBar: { order: 0, component: TitleRecording },
  },
})
