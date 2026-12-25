import { AudioLines } from 'lucide-react'
import { defineUi } from '../../core/module'
import { SpeechSettings } from './settings'
import { strings } from './strings'

export default defineUi({
  id: 'transcribe',
  strings,
  settings: [{ id: 'speech', label: 'speech.title', icon: AudioLines, order: 20, group: 'personal', component: SpeechSettings, keywords: 'transcrição transcription' }],
})
