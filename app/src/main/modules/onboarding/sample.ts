import { markdownToDoc } from '@shared/doc'
import type { Lang } from '../../language'

/** An invented meeting, so there is something to look at before the first real one. */
export function sample(lang: Lang) {
  const pt = lang === 'pt-BR'
  return {
    title: pt ? 'Exemplo: lançamento do site novo' : 'Sample: launching the new website',
    mine: markdownToDoc(pt ? 'prazo: dia 20\n\nfalta texto da página de preços' : 'deadline: the 20th\n\npricing page copy is missing'),
    ai: markdownToDoc(pt
      ? '## Decisões\n- O site entra no ar no dia 20.\n- A página de preços fica mais curta.\n\n## Próximos passos\n- [ ] Marina escreve o texto da página de preços até sexta.\n- [ ] Caio revisa o formulário de contato.\n\n## Dúvidas em aberto\n- Publicar o blog junto ou depois?'
      : '## Decisions\n- The site goes live on the 20th.\n- The pricing page gets shorter.\n\n## Next steps\n- [ ] Marina writes the pricing page copy by Friday.\n- [ ] Caio checks the contact form.\n\n## Open questions\n- Publish the blog at the same time or later?'),
    lines: (pt
      ? [['mic', 'Então, a data do site continua sendo o dia 20?'], ['system', 'Continua. O que falta é o texto da página de preços.'], ['mic', 'Eu queria uma página mais curta do que a atual.'], ['system', 'Fechado. Eu escrevo até sexta e o Caio revisa o formulário.']]
      : [['mic', 'So is the 20th still the date for the site?'], ['system', 'It is. What is missing is the copy for the pricing page.'], ['mic', 'I would like a shorter page than the current one.'], ['system', 'Agreed. I will write it by Friday and Caio checks the form.']]) as ['mic' | 'system', string][],
  }
}
