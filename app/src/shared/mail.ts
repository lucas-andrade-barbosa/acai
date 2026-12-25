/** Mail hosts that say nothing about where someone works. */
const PERSONAL = new Set(['icloud.com', 'me.com', 'mac.com', 'proton.me', 'protonmail.com', 'pm.me', 'zoho.com', 'zohomail.com', 'mail.com', 'mail.ru', 'fastmail.com', 'fastmail.fm', 'tutanota.com', 'tuta.io', 'tuta.com',
  'hey.com', 'duck.com', 'hushmail.com', 'inbox.com', 'rocketmail.com', 'yandex.com', 'yandex.ru', 'qq.com', '163.com', '126.com', 'web.de', 'free.fr', 'orange.fr', 'laposte.net', 'libero.it', 'sapo.pt',
  'comcast.net', 'verizon.net', 'att.net', 'sbcglobal.net', 'btinternet.com', 'privaterelay.appleid.com',
  'uol.com.br', 'bol.com.br', 'terra.com.br', 'ig.com.br', 'superig.com.br', 'globo.com', 'globomail.com', 'r7.com', 'oi.com.br', 'zipmail.com.br', 'pop.com.br', 'click21.com.br', 'brturbo.com.br', 'veloxmail.com.br'])
/** These have an address for each country: hotmail.com.br, yahoo.co.uk, gmx.de. */
const PERSONAL_ANYWHERE = /^(gmail|googlemail|hotmail|outlook|live|msn|yahoo|ymail|aol|gmx)\.([a-z]{2,3}|com?\.[a-z]{2})$/
/** com.br, co.uk: not a name by itself */
const SUFFIX = /^(com?|net|org|gov|edu|ac)\.[a-z]{2}$/

const isPersonal = (domain: string): boolean => PERSONAL.has(domain) || PERSONAL_ANYWHERE.test(domain)

/** The domain without the part that only names a mail server: mail.acme.com.br is acme.com.br, and mail.com stays. */
function withoutMail(domain: string): string {
  const rest = domain.replace(/^(e?mail|webmail|correio|smtp|mx)\./, '')
  return rest.includes('.') && !SUFFIX.test(rest) ? rest : domain
}

/** The domain of the company an address belongs to; null when it belongs to a mail provider. */
export function companyDomain(email: string): string | null {
  const domain = email.toLowerCase().split('@')[1]
  if (!domain || isPersonal(domain)) return null
  const company = withoutMail(domain)
  return isPersonal(company) ? null : company
}
