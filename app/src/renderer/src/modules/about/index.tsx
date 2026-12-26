import { ExternalLink, FileDown, Info } from 'lucide-react'
import { aboutContract } from '@shared/contracts/about'
import { appContract } from '@shared/contracts/app'
import license from '../../../../../../LICENSE?raw'
import notices from '../../../../../../THIRD_PARTY_NOTICES.md?raw'
import { client } from '../../core/api'
import { useT } from '../../core/i18n'
import { defineUi } from '../../core/module'
import { useQuery } from '../../core/query'
import { Button, Row, Section, toast, toastError } from '../../ui'
import { Signature } from './signature'
import { strings } from './strings'
import { SidebarUpdate, TitleUpdate } from './update-notice'
import { Updates } from './updates'

const about = client(aboutContract)
const app = client(appContract)
const AUTHOR = 'lucas-andrade-barbosa'
const REPOSITORY = `https://github.com/${AUTHOR}/acai`
/** The pages of the website in each language, as `site/build.mjs` makes them. */
const SITE = {
  'pt-BR': { home: 'https://acainotes.com.br/pt/', privacy: 'https://acainotes.com.br/pt/privacy/', terms: 'https://acainotes.com.br/pt/terms/' },
  en: { home: 'https://acainotes.com.br/', privacy: 'https://acainotes.com.br/privacy/', terms: 'https://acainotes.com.br/terms/' },
}

function Text({ title, text }: { title: string; text: string }) {
  return (
    <details className="px-4 py-3">
      <summary className="cursor-pointer text-[13px] font-medium">{title}</summary>
      <pre className="selectable mt-2 font-sans text-[12px] leading-5 whitespace-pre-wrap text-ink-2">{text}</pre>
    </details>
  )
}

function About() {
  const { t, lang } = useT()
  const info = useQuery('app.info', () => app.info())
  const visit = (page: keyof typeof SITE.en) => () => void app.openExternal({ url: SITE[lang][page] }).catch(toastError)
  const save = () => void about.saveDiagnostics().then(({ saved }) => { if (saved) toast(t('about.diagnostics.saved')) }, toastError)
  return (
    <>
      <Section title={t('about.app')}>
        <Row label={t('about.version')}><span className="selectable text-[13px] text-ink-2">{info.data?.version}</span></Row>
        <Row label={t('about.license')} hint={t('about.license.hint')}><span className="text-[13px] text-ink-2">MIT</span></Row>
        <Row label={t('about.site')}><Button size="sm" icon={ExternalLink} onClick={visit('home')}>{t('about.site.open')}</Button></Row>
        <Row label={t('about.legal')}>
          <Button size="sm" icon={ExternalLink} onClick={visit('privacy')}>{t('about.legal.privacy')}</Button>
          <Button size="sm" icon={ExternalLink} onClick={visit('terms')}>{t('about.legal.terms')}</Button>
        </Row>
        <Row label={t('about.repository')}>
          <Button size="sm" icon={ExternalLink} onClick={() => void app.openExternal({ url: REPOSITORY }).catch(toastError)}>{t('about.repository.open')}</Button>
        </Row>
        <Row label={t('about.author')}>
          <span className="flex items-center gap-3 text-ink-2">
            <Signature />
            <button type="button" className="rounded text-[13px] hover:text-ink hover:underline" onClick={() => void app.openExternal({ url: `https://github.com/${AUTHOR}` }).catch(toastError)}>{AUTHOR}</button>
          </span>
        </Row>
      </Section>
      <Updates />
      <Section title={t('about.diagnostics')} description={t('about.diagnostics.hint')}>
        <div className="flex justify-end px-4 py-2.5"><Button size="sm" icon={FileDown} onClick={save}>{t('about.diagnostics.save')}</Button></div>
      </Section>
      <Section title={t('about.notices')}>
        <Text title={t('about.notices.own')} text={license} />
        <Text title={t('about.notices.third')} text={notices} />
      </Section>
    </>
  )
}

export default defineUi({
  id: 'about',
  settings: [{ id: 'about', label: 'about.page', icon: Info, order: 100, group: 'app', component: About, keywords: 'atualização update versão version beta site website termos terms' }],
  slots: { sidebarFooter: { order: 10, component: SidebarUpdate }, titleBar: { order: 10, component: TitleUpdate } },
  strings,
})
