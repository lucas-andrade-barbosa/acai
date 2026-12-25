import { describe, expect, it } from 'vitest'
import { addressKind, isPublicAddress, serviceOfAddress } from '@shared/calendar-address'

describe('calendar addresses', () => {
  it('knows an address from a page and from anything else', () => {
    expect(addressKind('https://calendar.google.com/calendar/ical/a%40b.com/private-x/basic.ics')).toBe('ics')
    expect(addressKind('webcal://outlook.office365.com/owa/calendar/x/y/calendar.ics')).toBe('ics')
    expect(addressKind('https://outlook.live.com/owa/calendar/x/y/calendar.html')).toBe('page')
    expect(addressKind('https://calendar.google.com/calendar/embed?src=a')).toBe('embed')
    expect(addressKind('<iframe src="https://calendar.google.com/calendar/embed?src=a" width="800"></iframe>')).toBe('embed')
    expect(addressKind('https://calendar.google.com/calendar/r/settings')).toBe('page')
    expect(addressKind('<iframe src="https://exemplo.com/x"></iframe>')).toBeNull()
    for (const text of ['', 'uma senha', 'https://exemplo.com/entrar?token=1', 'ftp://exemplo.com/a.ics', 'https://calendar.google.com/calendar/embed?src=a e a minha senha', '<iframe src="https://calendar.google.com/calendar/embed?src=a"></iframe> senha', 'veja https://exemplo.com/a.ics', 'file:///c:/a.ics']) expect(addressKind(text)).toBeNull()
    // told apart too, and warned about where it is used
    expect(addressKind('http://exemplo.com/a.ics')).toBe('ics')
  })
  it('says whose it is, and whether it is the public one', () => {
    expect(serviceOfAddress('webcal://calendar.google.com/calendar/ical/a/public/basic.ics')).toBe('google')
    expect(serviceOfAddress('https://outlook.office.com/owa/calendar/x/calendar.ics')).toBe('microsoft')
    expect(serviceOfAddress('https://exemplo.com/a.ics')).toBeUndefined()
    expect(isPublicAddress('https://calendar.google.com/calendar/ical/a/public/basic.ics')).toBe(true)
    expect(isPublicAddress('https://calendar.google.com/calendar/ical/a/private-x/basic.ics')).toBe(false)
  })
})
