# Marca do Açaí

O manual está em [Acai-Manual-de-Marca.pdf](Acai-Manual-de-Marca.pdf). O mesmo texto, sem os desenhos, está em [manual.md](manual.md).

| Pasta | O que tem |
| --- | --- |
| `logos/svg` | A logo em vetor. Comece por aqui. |
| `logos/png` | Fundo transparente, de 16 a 4096 px. |
| `logos/ico` | `acai.ico` para o Windows e `favicon.ico` para o site. |
| `fonte` | O desenho mestre, os programas que geram tudo, as letras e as telas do app. |

Qual arquivo usar:

- Fundo claro ou lilás: `acai-horizontal-cor`.
- Fundo escuro (Casca, preto, grafite): `acai-horizontal-cor-fundo-escuro`.
- Fundo roxo vivo (Polpa): `acai-horizontal-cor-fundo-polpa`. Fundo limão: `acai-horizontal-cor-fundo-limao`.
- Carimbo, relevo e impressão em uma tinta: `acai-horizontal-uma-cor-…`.
- Foto de perfil: `acai-avatar-512.png`.
- Só a fruta: `acai-simbolo-…`. Com 40 px ou menos, use `acai-simbolo-pequeno-…`.
- A fruta grande, para capas em fundo escuro: `acai-fruta-grande`.
- A fruta num bloco escuro, para loja e redes: `acai-bloco`.

## Mudar

Precisa do Node, do `npm ci` na raiz do repositório e do Google Chrome instalado.

```
node design/marca/fonte/gerar-logos.mjs
node design/marca/fonte/gerar-manual.mjs
```

O primeiro refaz `logos/` a partir de `fonte/logo.mjs`. O segundo refaz o PDF, o `manual.md` e o `fonte/manual.html`. Mude o texto em `fonte/gerar-manual.mjs` e a aparência em `fonte/manual.css`; não edite os arquivos gerados. Para usar outro navegador do Playwright, defina `MARCA_NAVEGADOR` (por exemplo, `msedge`).

Os ícones do app saem do mesmo desenho: depois de mudar `fonte/logo.mjs`, rode também `node app/scripts/make-icons.mjs`.

## Licenças

As letras são Source Serif 4 e Inter, as duas sob a SIL Open Font License 1.1 (textos em `fonte/fontes`). Os ícones do manual são da coleção Lucide, licença ISC.
