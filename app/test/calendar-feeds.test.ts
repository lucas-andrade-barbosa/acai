/** Feeds as they arrive from outside: hostile rules, broken events, old series, odd time zones. */
import { describe, expect, it } from 'vitest'
import { readFeed } from '@main/modules/calendar/feed'
import { readIcs } from '@main/modules/calendar/ics'
import { findJoinUrl, htmlToText } from '@main/modules/calendar/links'
import { dayLabel } from '../src/renderer/src/modules/calendar/when'

const vcal = (body: string[], head: string[] = []) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//test//EN', ...head, ...body, 'END:VCALENDAR'].join('\r\n')
const event = (uid: string, lines: string[]) => ['BEGIN:VEVENT', `UID:${uid}`, 'DTSTAMP:20260101T000000Z', `SUMMARY:${uid}`, ...lines, 'END:VEVENT'].join('\r\n')
const FROM = Date.parse('2026-03-01T00:00:00Z'), TO = Date.parse('2026-04-01T00:00:00Z')
const read = (body: string[], head?: string[]) => readIcs(vcal(body, head), FROM, TO).events
const starts = (events: { startsAt: number }[]) => events.map((e) => new Date(e.startsAt).toISOString())
const fine = event('fine', ['DTSTART:20260310T120000Z', 'DURATION:PT1H'])

describe('hostile and broken feeds', () => {
  it('gives up on a rule that never produces a date, and keeps the rest', () => {
    for (const freq of ['DAILY', 'HOURLY']) {
      const events = read([event('never', ['DTSTART:20260101T100000Z', 'DURATION:PT1H', `RRULE:FREQ=${freq};BYMONTH=2;BYMONTHDAY=30`]), fine])
      expect(events.map((e) => e.title)).toContain('fine')
      expect(events.length).toBeLessThan(5)
    }
  }, 20_000)

  it('reads thousands of ordinary events, and a stuck one among them costs no neighbour', () => {
    const many = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => event(`${prefix}${i}`, ['DTSTART:20260310T120000Z', 'DURATION:PT1H']))
    const before = Date.now()
    expect(read(many('a', 5000))).toHaveLength(5000)
    expect(Date.now() - before).toBeLessThan(15_000)
    const never = event('never', ['DTSTART:20260101T100000Z', 'DURATION:PT1H', 'RRULE:FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30'])
    const events = read([...many('a', 200), never, ...many('b', 200)])
    expect(events.filter((e) => e.title !== 'never')).toHaveLength(400)
  }, 40_000)

  it('reads the good events between many stuck ones, in a fraction of the time allowed', () => {
    const before = Date.now()
    const events = read(Array.from({ length: 9 }, (_, i) => [
      event(`never${i}`, ['DTSTART:20260101T100000Z', 'DURATION:PT1H', 'RRULE:FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30']), event(`fine${i}`, ['DTSTART:20260310T120000Z', 'DURATION:PT1H']),
    ]).flat())
    expect(events.filter((e) => e.title.startsWith('fine'))).toHaveLength(9)
    expect(Date.now() - before).toBeLessThan(20_000)
  }, 40_000)

  it('keeps the last day of an all-day series whose end is written as a time', () => {
    const zone = process.env.TZ
    process.env.TZ = 'America/Sao_Paulo'
    try {
      expect(new Date(2026, 2, 1).getTimezoneOffset()).toBe(180)
      for (const until of ['20260304T000000Z', '20260304', '20260304T235959Z']) {
        const days = read([event('d', ['DTSTART;VALUE=DATE:20260302', `RRULE:FREQ=DAILY;UNTIL=${until}`])]).map((e) => new Date(e.startsAt).getDate())
        expect(days, until).toEqual([2, 3, 4])
      }
      // the end of the day here, written in UTC
      expect(read([event('d', ['DTSTART;VALUE=DATE:20260302', 'RRULE:FREQ=DAILY;UNTIL=20260305T025959Z'])]).map((e) => new Date(e.startsAt).getDate())).toEqual([2, 3, 4])
      process.env.TZ = 'Asia/Tokyo'
      expect(read([event('d', ['DTSTART;VALUE=DATE:20260302', 'RRULE:FREQ=DAILY;UNTIL=20260303T150000Z'])]).map((e) => new Date(e.startsAt).getDate())).toEqual([2, 3, 4])
    } finally {
      if (zone === undefined) delete process.env.TZ
      else process.env.TZ = zone
    }
  })

  it('skips only the bad event', () => {
    const bad = {
      start: ['DTSTART:not-a-date'],
      duration: ['DTSTART:20260310T120000Z', 'DURATION:forever'],
      byday: ['DTSTART:20260302T120000Z', 'RRULE:FREQ=WEEKLY;BYDAY=XX'],
      rule: ['DTSTART:20260302T120000Z', 'RRULE:FREQ=SOMETIMES'],
      period: ['DTSTART:20260302T120000Z', 'RDATE;VALUE=PERIOD:nonsense'],
    }
    for (const [name, lines] of Object.entries(bad)) {
      expect(read([event(name, lines), fine]).map((e) => e.title), name).toContain('fine')
    }
    expect(read([...Object.entries(bad).map(([name, lines]) => event(name, lines)), fine]).map((e) => e.title)).toContain('fine')
  })

  it('reads RDATE periods and series made of dates alone, first date included', () => {
    expect(starts(read([event('dates', ['DTSTART:20260305T100000Z', 'DURATION:PT1H', 'RDATE:20260312T100000Z'])]))).toEqual(['2026-03-05T10:00:00.000Z', '2026-03-12T10:00:00.000Z'])
    const [, period] = read([event('period', ['DTSTART:20260305T100000Z', 'DURATION:PT1H', 'RDATE;VALUE=PERIOD:20260312T100000Z/PT2H'])])
    expect(period!.endsAt - period!.startsAt).toBe(7_200_000)
  })

  it('starts old series near the period, keeping their rhythm and their end', () => {
    const series = (rule: string, start = '20180108T100000Z') => starts(read([event('s', [`DTSTART:${start}`, 'DURATION:PT1H', `RRULE:${rule}`])]))
    // every other Monday since 2018-01-08
    expect(series('FREQ=WEEKLY;INTERVAL=2')).toEqual(['2026-03-09T10:00:00.000Z', '2026-03-23T10:00:00.000Z'])
    expect(series('FREQ=MONTHLY')).toEqual(['2026-03-08T10:00:00.000Z'])
    expect(series('FREQ=YEARLY', '20000315T100000Z')).toEqual(['2026-03-15T10:00:00.000Z'])
    expect(series('FREQ=DAILY;INTERVAL=10;UNTIL=20190101T000000Z')).toEqual([])
    expect(series('FREQ=DAILY;UNTIL=20260302T100000Z')).toEqual(['2026-03-01T10:00:00.000Z', '2026-03-02T10:00:00.000Z'])
    expect(series('FREQ=DAILY;COUNT=2')).toEqual([])
  })

  it('reads many old series quickly, off the main thread', async () => {
    const many = Array.from({ length: 30 }, (_, i) => event(`d${i}`, ['DTSTART;TZID=America/Sao_Paulo:20180101T090000', 'DURATION:PT30M', 'RRULE:FREQ=DAILY']))
    let ticks = 0
    const timer = setInterval(() => ticks++, 10)
    const before = Date.now()
    const feed = await readFeed(vcal(many), FROM, TO)
    clearInterval(timer)
    expect(feed.events).toHaveLength(30 * 31)
    expect(Date.now() - before).toBeLessThan(15_000)
    // the main thread kept running while the worker read
    expect(ticks).toBeGreaterThan(0)
  }, 30_000)

  it('stops a worker that takes too long', async () => {
    await expect(readFeed(vcal([fine]), FROM, TO, 0)).rejects.toMatchObject({ code: 'calendar_too_slow' })
    await expect(readFeed('<html>', FROM, TO)).rejects.toMatchObject({ code: 'calendar_not_ics' })
  })

  it('reads Windows and path-like zone names the feed does not describe', () => {
    const at = (tzid: string) => starts(read([event('z', [`DTSTART;TZID=${tzid}:20260310T090000`, 'DURATION:PT1H'])]))
    expect(at('E. South America Standard Time')).toEqual(['2026-03-10T12:00:00.000Z'])
    expect(at('"W. Europe Standard Time"')).toEqual(['2026-03-10T08:00:00.000Z'])
    expect(at('/mozilla.org/20050126_1/Europe/Lisbon')).toEqual(['2026-03-10T09:00:00.000Z'])
  })

  it('honours an exclusion written in UTC for a zoned series', () => {
    const events = read([event('x', ['DTSTART;TZID=America/Sao_Paulo:20260302T100000', 'DURATION:PT1H', 'RRULE:FREQ=WEEKLY;COUNT=3', 'EXDATE:20260309T130000Z'])])
    expect(starts(events)).toEqual(['2026-03-02T13:00:00.000Z', '2026-03-16T13:00:00.000Z'])
  })

  it('cuts huge descriptions instead of scanning them for minutes', () => {
    const before = Date.now()
    for (const piece of ['<a href="', '<a href="x">', '<script>', '<style', '<', '</a>', '\n', '&amp']) {
      expect(htmlToText(`<p>${piece.repeat(200_000)}`).length, piece).toBeLessThanOrEqual(60_000)
    }
    expect(Date.now() - before).toBeLessThan(5_000)
  }, 20_000)

  it('reads descriptions written in HTML', () => {
    expect(htmlToText('<style>p{}</style><p>Pauta:</p><ul><li>um<br/>dois</li></ul><a class="x" href="https://exemplo.com.br/ata">https://exemplo.com.br/ata</a> a < b')).toBe('Pauta:\num\ndois\nhttps://exemplo.com.br/ata a < b')
  })

  it('knows the new Teams address', () => {
    expect(findJoinUrl('https://teams.cloud.microsoft/l/meetup-join/19%3ax/0')).toBe('https://teams.cloud.microsoft/l/meetup-join/19%3ax/0')
    expect(findJoinUrl('https://teams.cloud.microsoft/meet/123456')).toBe('https://teams.cloud.microsoft/meet/123456')
  })

  it('names the day of a past meeting by its date', () => {
    const now = new Date(2026, 2, 10, 12).getTime()
    const t = (key: string) => key
    expect(dayLabel(now, 'en', t, now)).toBe('calendar.today')
    expect(dayLabel(now + 86_400_000, 'en', t, now)).toBe('calendar.tomorrow')
    expect(dayLabel(now - 3 * 86_400_000, 'en', t, now)).toBe('Saturday, March 7')
  })
})
