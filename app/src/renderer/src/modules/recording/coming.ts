/** What other screens ask about recording, without the recording screen itself. */
import { useEffect, useState } from 'react'
import { recordingContract } from '@shared/contracts/recording'
import { transcribeContract } from '@shared/contracts/transcribe'
import { client, useEvent } from '../../core/api'

/** Whether the model that writes the words down is still being fetched. Undefined until that is known, also when the question failed. */
export function useSpeechComing(): boolean | undefined {
  const [coming, setComing] = useState<boolean>()
  useEffect(() => { client(transcribeContract).status().then((s) => setComing(s.coming), () => undefined) }, [])
  useEvent(transcribeContract, 'changed', (s) => setComing(s.coming))
  return coming
}
/** Whether the sound of a recording is being kept right now. Undefined until that is known, also when the question failed. */
export function useKeeping(): boolean | undefined {
  const [keeping, setKeeping] = useState<boolean>()
  useEffect(() => { client(recordingContract).state().then((s) => setKeeping(!!s.keeping), () => undefined) }, [])
  useEvent(recordingContract, 'changed', (s) => setKeeping(!!s.keeping))
  return keeping
}
