import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { expect, it } from 'vitest'

/**
 * `cx` only joins names, and of two text colours on one element the stylesheet's order decides which is seen: `text-ink-2` wins over
 * `text-ink`, so a chosen item looked like the others. Each state has its own colour, and never one over another.
 */
const COLOUR = /^text-(ink|ink-2|ink-3|ink-inv|accent|rec|danger|warning|success)$/
/** These have a colour of their own, so a `className` with another one is the same mistake. */
const KIT = ['IconButton', 'Chip']

const plain = (text: string): string[] => text.split(/\s+/).filter((c) => COLOUR.test(c))
/** The texts an expression can become, each on its own: the two sides of a condition are never there together. */
function texts(x: ts.Expression): string[] {
  if (ts.isParenthesizedExpression(x)) return texts(x.expression)
  if (ts.isStringLiteralLike(x)) return [x.text]
  if (ts.isConditionalExpression(x)) return [...texts(x.whenTrue), ...texts(x.whenFalse)]
  if (ts.isBinaryExpression(x)) return x.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ? texts(x.right) : [...texts(x.left), ...texts(x.right)]
  return []
}

it('gives no element two text colours at once', () => {
  const root = join(import.meta.dirname, '../src/renderer/src'), wrong: string[] = []
  let read = 0
  for (const file of readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.tsx'))) {
    const source = ts.createSourceFile(file, readFileSync(join(root, file), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    const say = (n: ts.Node, colours: string[]) => wrong.push(`${file.replaceAll('\\', '/')}:${source.getLineAndCharacterOfPosition(n.getStart(source)).line + 1} ${colours.join(' ')}`)
    const visit = (n: ts.Node): void => {
      if (ts.isStringLiteralLike(n) && plain(n.text).length > 1) say(n, plain(n.text))
      if (ts.isCallExpression(n) && n.expression.getText(source) === 'cx') {
        read++
        const parts = n.arguments.map((a) => texts(a).flatMap(plain)).filter((c) => c.length)
        if (parts.length > 1) say(n, parts.flat())
      }
      if ((ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) && KIT.includes(n.tagName.getText(source))) {
        for (const a of n.attributes.properties) {
          if (!ts.isJsxAttribute(a) || a.name.getText(source) !== 'className' || !a.initializer) continue
          const value = ts.isJsxExpression(a.initializer) ? a.initializer.expression : ts.isStringLiteral(a.initializer) ? a.initializer : undefined
          const colours = value ? texts(value).flatMap(plain) : []
          if (colours.length) say(a, colours)
        }
      }
      ts.forEachChild(n, visit)
    }
    visit(source)
  }
  expect(read).toBeGreaterThan(50)
  expect(wrong).toEqual([])
})
