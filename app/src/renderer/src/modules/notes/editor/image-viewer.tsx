import { Download } from 'lucide-react'
import { attachmentsContract } from '@shared/contracts/attachments'
import { client } from '../../../core/api'
import { useT } from '../../../core/i18n'
import { Button, Dialog, toast, toastError } from '../../../ui'

const files = client(attachmentsContract)

/** Shows an image of the note larger, with a way to save a copy. */
export function ImageViewer({ src, alt, onClose }: { src: string; alt: string; onClose: () => void }) {
  const { t } = useT()
  const id = src.split('/').pop()!
  return (
    <Dialog open onClose={onClose} title={alt || t('editor.image')} width={960}
      footer={<Button icon={Download} onClick={() => files.saveCopy({ id }).then((saved) => { if (saved) toast(t('editor.imageSaved')) }, toastError)}>{t('editor.saveImage')}</Button>}>
      <img src={src} alt={alt} className="mx-auto max-h-[62vh] max-w-full rounded-lg object-contain" />
    </Dialog>
  )
}
