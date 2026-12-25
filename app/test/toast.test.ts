import { expect, it } from 'vitest'
import { TOAST_LEVEL } from '@app/ui'

it('keeps notices over the backdrop of a dialog and under the dialog, which never loses a button to them', () => {
  // the dialogs' backdrop is at 40 and the dialog, like menus, at 50
  expect(TOAST_LEVEL).toBeGreaterThan(40)
  expect(TOAST_LEVEL).toBeLessThan(50)
})
