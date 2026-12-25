/** An error code in the person's words, or what the service said when the code has none. */
export function say(t: (key: string) => string, code: string | null, message: string | null): string {
  const known = code ? t(`error.${code}`) : ''
  if (!known || known === `error.${code}`) return message ?? ''
  // what a service refused only makes sense with its own words; a send stopped partway or left in doubt names who
  return (code === 'rejected' || code === 'uncertain' || code === 'interrupted' || code?.startsWith('stopped_partway')) && message ? `${known} ${message}` : known
}
