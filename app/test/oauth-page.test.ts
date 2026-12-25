import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { receiveCode } from '@main/lib/oauth'
import { PAGE_HEADERS, signInPage } from '@main/lib/oauth-page'

describe('the last page of a sign-in', () => {
  it('speaks the language of the browser, and English when it is another one', () => {
    expect(signInPage(true, 'pt-BR,pt;q=0.9,en;q=0.8')).toContain('Pode fechar esta janela')
    expect(signInPage(false, 'pt-PT')).toContain('Não deu certo')
    for (const other of ['en-US,pt;q=0.5', 'es', '*', undefined]) expect(signInPage(true, other)).toContain('You can close this window')
  })

  it('takes the code out of the address, and allows no script but that one', () => {
    const page = signInPage(true)
    const scripts = [...page.matchAll(/<script>(.*?)<\/script>/g)].map((m) => m[1]!)
    expect(scripts).toEqual(["history.replaceState(null,'','/')"])
    expect(PAGE_HEADERS['content-security-policy']).toContain(`script-src 'sha256-${createHash('sha256').update(scripts[0]!).digest('base64')}'`)
    expect(page).not.toMatch(/(src|href)="(?!#)/)
  })

  it('never repeats what came in the address, and is not kept by the browser', async () => {
    let answer!: Promise<Response>
    const got = await receiveCode({ state: 'st-1' }, (redirect) => { answer = fetch(`${redirect}?code=the-code&state=st-1`) })
    expect(got.code).toBe('the-code')
    const response = await answer, page = await response.text()
    expect(page).not.toContain('the-code'); expect(page).not.toContain('st-1')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('referrer-policy')).toBe('no-referrer')
  })

  it('is shown at an address without the code, which the browser is sent to', async () => {
    let answer!: Promise<Response>, back = ''
    await receiveCode({ state: 'st-2', redirectHost: 'localhost' }, (redirect) => { back = redirect; answer = fetch(`${redirect}?code=the-code&state=st-2`, { redirect: 'manual' }) })
    const first = await answer
    expect([first.status, first.headers.get('location'), first.headers.get('cache-control')]).toEqual([302, '/signed-in', 'no-store'])
    const page = await fetch(new URL('/signed-in', back))
    expect(await page.text()).toContain('You can close this window')
    // it was only there for this browser, once
    await expect(fetch(new URL('/signed-in', back))).rejects.toThrow()
  })
})
