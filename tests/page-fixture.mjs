import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'

// Exercise named handlers from a local ArkUI component without loading its UI
// declarations. Keep the dependency list explicit for each test.
export async function pageHandlers(file, names, dependencies) {
  const url = new URL('../entry/src/main/ets/' + file + '.ets', import.meta.url)
  const source = readFileSync(url, 'utf8')
  const methods = names.map((name) => {
    const start = source.search(new RegExp('^  (?:private )?(?:async )?' + name + '\\(', 'm'))
    const end = source.indexOf('\n  }', start)
    assert.ok(start >= 0 && end > start, file + '.' + name)
    return source.slice(start, end + 4)
  })
  const args = Object.keys(dependencies).join(',')
  const code = stripTypeScriptTypes(
    'export default ({' + args + '}) => new class {\n' + methods.join('\n') + '\n}'
  )
  const { default: createPage } = await import(
    'data:text/javascript;base64,' + Buffer.from(code).toString('base64')
  )
  return createPage(dependencies)
}
