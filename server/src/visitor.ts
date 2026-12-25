import { isIPv6 } from 'node:net'

/** Whoever has one address of IPv6 has the whole /64 it is in, so that counts as one visitor. */
export function visitorOf(ip: string): string {
  if (!isIPv6(ip)) return ip
  // the host of a URL writes every form of an address the same way
  const [head = '', tail] = new URL(`http://[${ip.split('%')[0]}]`).hostname.slice(1, -1).split('::')
  const before = head ? head.split(':') : [], after = tail ? tail.split(':') : []
  const all = tail === undefined ? before : [...before, ...Array<string>(8 - before.length - after.length).fill('0'), ...after]
  // an address of IPv4 written as one of IPv6
  if (all.slice(0, 5).every((g) => g === '0') && all[5] === 'ffff') return all.slice(6).flatMap((g) => [parseInt(g, 16) >> 8, parseInt(g, 16) & 255]).join('.')
  return `${all.slice(0, 4).join(':')}::/64`
}
