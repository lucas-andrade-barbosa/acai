import { SlidersHorizontal } from 'lucide-react'
import { useT } from '../../core/i18n'
import { defineUi } from '../../core/module'
import { useSetting } from '../../core/settings'
import { SettingsScreen } from '../../shell'
import { Row, Section, Select } from '../../ui'

function General() {
  const { t } = useT()
  const [theme, setTheme] = useSetting<'system' | 'light' | 'dark'>('app.theme')
  const [language, setLanguage] = useSetting<'system' | 'pt-BR' | 'en'>('app.language')
  return (
    <Section title={t('app.appearance')}>
      <Row label={t('app.theme')}><Select label={t('app.theme')} value={theme} onChange={setTheme} options={(['system', 'light', 'dark'] as const).map((v) => ({ value: v, label: t(`app.theme.${v}`) }))} /></Row>
      <Row label={t('app.language')} hint={t('app.language.hint')}><Select label={t('app.language')} value={language} onChange={setLanguage} options={[{ value: 'system', label: t('app.theme.system') }, { value: 'pt-BR', label: 'Português (Brasil)' }, { value: 'en', label: 'English' }]} /></Row>
    </Section>
  )
}

// a wrapper, because the shell is still loading when this line runs
const SettingsRoute = ({ params }: { params: Record<string, string> }) => <SettingsScreen params={params} />

export default defineUi({
  id: 'app',
  routes: [{ path: '/settings', component: SettingsRoute }, { path: '/settings/:page', component: SettingsRoute }],
  settings: [{ id: 'general', label: 'app.general', icon: SlidersHorizontal, order: 0, group: 'app', component: General, keywords: 'tema theme aparência appearance idioma língua language' }],
  strings: {
    'pt-BR': { 'app.general': 'Geral', 'app.appearance': 'Aparência', 'app.theme': 'Tema', 'app.theme.system': 'Igual ao sistema', 'app.theme.light': 'Claro', 'app.theme.dark': 'Escuro', 'app.language': 'Idioma do aplicativo', 'app.language.hint': 'O idioma das reuniões e dos resumos é escolhido à parte.' },
    en: { 'app.general': 'General', 'app.appearance': 'Appearance', 'app.theme': 'Theme', 'app.theme.system': 'Same as system', 'app.theme.light': 'Light', 'app.theme.dark': 'Dark', 'app.language': 'App language', 'app.language.hint': 'The language of meetings and summaries is chosen separately.' },
  },
})
