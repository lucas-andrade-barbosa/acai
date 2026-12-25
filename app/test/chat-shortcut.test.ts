import { beforeEach, describe, expect, it, vi } from 'vitest'

// the chat's settings have places for other features, so all of them are loaded with it, and some look at the window as soon as they are read
vi.hoisted(() => { Object.assign(globalThis, { window: { location: { hash: '' }, matchMedia: () => ({ matches: false, addEventListener() {} }), addEventListener() {}, acai: { invoke: () => new Promise(() => {}), on: () => () => {} } }, document: { activeElement: null, documentElement: { style: {} } } }) })

// first, as in the app: it is what loads the features
await import('@app/core/registry')
const { toggleChat } = await import('@app/modules/chat/shortcut')
const { default: chat } = await import('@app/modules/chat')
const { chosenKeys, started, PALETTE } = await import('@app/modules/library/shortcuts')
const { go, useRouter } = await import('@app/core/router')
const at = () => useRouter.getState().path
beforeEach(() => { go('/'); useRouter.setState({ path: '/', stack: ['/'], index: 0 }) })

describe('Ctrl+J', () => {
  it.each([
    ['/', '/chat'], ['/trash', '/chat'], ['/folder/f1', '/chat?folder=f1'], ['/person/p1', '/chat?person=p1'], ['/company/c1', '/chat?company=c1'],
  ])('asks about what is on %s, and a second press goes back there', (from, chat) => {
    go(from)
    toggleChat()
    expect(at()).toBe(chat)
    // the first question moves the page to its conversation
    go('/chat/t1')
    toggleChat()
    expect(at()).toBe(from)
  })

  it('opens and closes the chat beside a note, leaving the rest of the address', () => {
    go('/note/n1?view=mine')
    toggleChat()
    expect(at()).toBe('/note/n1?view=mine&panel=chat')
    toggleChat()
    expect(at()).toBe('/note/n1?view=mine')
    go('/note/n1?panel=transcript&line=s1')
    toggleChat()
    expect(at()).toBe('/note/n1?panel=chat')
  })

  it('leaves a chat page it did not open the way Back would', () => {
    go('/folder/f1')
    toggleChat()
    go('/trash')
    go('/chat')
    toggleChat()
    expect(at()).toBe('/trash')
  })
})

describe('the one place where keys are caught', () => {
  const commands = [{ id: PALETTE, label: 'p', shortcut: 'Ctrl+K', run() {} }, ...chat.commands!]
  const entry = (keys: string | null, state: 'on' | 'off' = 'on') => [{ id: 'chat.toggle', label: 'chat.shortcut', keys, defaultKeys: 'Ctrl+J', state, local: true }]
  const press = (code: string, held: string, key = code.slice(-1).toLowerCase()) => ({ code, key, ctrlKey: held.includes('c'), shiftKey: held.includes('s'), altKey: held.includes('a'), metaKey: held.includes('m') })
  const caught = (list: ReturnType<typeof entry>, e: ReturnType<typeof press>, open: 'palette' | 'dialog' | null = null) => { const c = started(chosenKeys(commands, list), e, '/', open); return c ? c.id : c }

  it('takes the keys the shortcuts list has, and no others', () => {
    expect(caught(entry('Ctrl+J'), press('KeyJ', 'c'))).toBe('chat.toggle')
    expect(caught(entry('Ctrl+Shift+J'), press('KeyJ', 'c'))).toBeUndefined()
    expect(caught(entry('Ctrl+Shift+J'), press('KeyJ', 'cs', 'J'))).toBe('chat.toggle')
    // a digit with Shift types another character, and the list still knows the key
    expect(caught(entry('Ctrl+Shift+1'), press('Digit1', 'cs', '!'))).toBe('chat.toggle')
    expect(caught(entry(null, 'off'), press('KeyJ', 'c'))).toBeUndefined()
  })
  it('works over the palette and waits behind a dialog', () => {
    expect(caught(entry('Ctrl+J'), press('KeyJ', 'c'), 'palette')).toBe('chat.toggle')
    expect(caught(entry('Ctrl+J'), press('KeyJ', 'c'), 'dialog')).toBeNull()
  })
})
