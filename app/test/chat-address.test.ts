/** What a new conversation is about, while its page stays open. */
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChatScope } from '@shared/types'

// enough of a page for React to keep a component that draws nothing mounted
vi.hoisted(() => { Object.assign(globalThis, { window: { location: { hash: '' }, addEventListener: () => {}, removeEventListener: () => {}, HTMLIFrameElement: class {} }, IS_REACT_ACT_ENVIRONMENT: true }) })
const { act } = await import('react')
const { createRoot } = await import('react-dom/client')
const { addressOf, scopeOf, useAddressScope } = await import('../src/renderer/src/modules/chat/address')
const { go, useRouter } = await import('../src/renderer/src/core/router')

let unmount = () => {}
afterEach(() => { unmount(); go('/') })
/** Opens the page at an address and follows what a question would be about. */
async function open(path: string) {
  go(path)
  const now: { scope?: ChatScope; pick?: (s: ChatScope) => void } = {}
  const Page = () => { [now.scope, now.pick] = useAddressScope(); return null }
  const page = { nodeType: 9, addEventListener() {}, removeEventListener() {} }
  const root = createRoot({ nodeType: 1, tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml', ownerDocument: page, addEventListener() {}, removeEventListener() {} } as unknown as Element)
  await act(async () => { root.render(createElement(Page)) })
  unmount = () => { act(() => root.unmount()) }
  return now
}

describe('the address of a new conversation', () => {
  it('decides what is asked about also when the page is already open', async () => {
    const now = await open('/chat?folder=a')
    expect(now.scope).toEqual({ kind: 'folder', folderId: 'a' })
    await act(async () => go('/chat?folder=b'))
    expect(now.scope).toEqual({ kind: 'folder', folderId: 'b' })
    await act(async () => go('/chat?company=c'))
    expect(now.scope).toEqual({ kind: 'company', companyId: 'c' })
    await act(async () => go('/chat'))
    expect(now.scope).toEqual({ kind: 'all' })
  })
  it('follows what is picked, so going away and back keeps it', async () => {
    const now = await open('/chat')
    await act(async () => now.pick!({ kind: 'person', personId: 'p' }))
    expect(now.scope).toEqual({ kind: 'person', personId: 'p' })
    await act(async () => go('/chat/x'))
    await act(async () => useRouter.getState().back())
    expect(now.scope).toEqual({ kind: 'person', personId: 'p' })
  })
  it('says the same both ways', () => {
    const all: ChatScope[] = [{ kind: 'all' }, { kind: 'note', noteId: 'n' }, { kind: 'notes', noteIds: ['a', 'b'] }, { kind: 'folder', folderId: 'f' }, { kind: 'person', personId: 'p' }, { kind: 'company', companyId: 'c' }]
    expect(all.map((s) => scopeOf(addressOf(s)))).toEqual(all)
  })
})
