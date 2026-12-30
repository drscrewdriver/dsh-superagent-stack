import test from 'node:test'
import assert from 'node:assert/strict'

/** Bundle id the web loader keys its graph by: always the npm package name. */
const PACKAGE = '@drscrewdriver/dsh-superagent-stack'

const captured = []
globalThis.__ModuleLoader__ = { load: registration => { captured.push(registration) } }
await import('../lib/client/index.js')

/** The one registration this bundle submits at materialization time. */
const registration = captured[0]

/** React stand-in: the tests never render, they only prove the bundle asks the table for React. */
const react = {
  createElement: (type, props, ...children) => ({ type, props, children }),
  useState: value => [value, () => {}],
  useCallback: fn => fn,
  useEffect: () => {},
}

/** Materialize the bundle the way the loader does. */
function materialize() {
  const requested = []
  const bundle = registration.factory(specifier => {
    requested.push(specifier)
    assert.equal(specifier, 'react')
    return react
  })
  return { bundle, requested }
}

/** Slots stand-in that records the slot name, the entry and the component. */
function fakeSlots() {
  const injects = []
  const entries = []
  return {
    injects,
    entries,
    inject(name, register) {
      injects.push(name)
      return register()
    },
    register(options, component) {
      entries.push({ options, component })
      return () => { entries.splice(entries.indexOf(options), 1) }
    },
  }
}

/** Locale stand-in capturing the dictionaries the bundle registers. */
function fakeLocale() {
  const namespaces = []
  let dictionaries = {}
  return {
    namespaces,
    get dictionaries() { return dictionaries },
    register(namespace, dicts) { namespaces.push(namespace); dictionaries = dicts; return () => {} },
    bind() { return key => 'bound:' + key },
  }
}

/** Document stand-in for the stylesheet insert. */
function fakeDocument() {
  const appended = []
  return {
    appended,
    head: { appendChild: element => { appended.push(element) } },
    getElementById: id => appended.find(element => element.id === id) || null,
    createElement: tag => ({
      tag,
      id: '',
      attributes: {},
      textContent: '',
      setAttribute(name, value) { this.attributes[name] = value },
    }),
  }
}

test('the bundle registers under its package name', () => {
  assert.equal(captured.length, 1)
  assert.equal(registration.id, PACKAGE)
  assert.equal(typeof registration.factory, 'function')
})

test('the factory takes React from the module table and exports apply + inject', () => {
  const { bundle, requested } = materialize()
  assert.deepEqual(requested, ['react'])
  assert.deepEqual(bundle.inject, ['slots', 'locale'])
  assert.equal(typeof bundle.apply, 'function')
})

test('apply registers one card in plugins.bundle.config keyed by the package name', () => {
  const { bundle } = materialize()
  const slots = fakeSlots()
  const locale = fakeLocale()
  const document = fakeDocument()
  globalThis.document = document
  bundle.apply({ get: name => (name === 'slots' ? slots : name === 'locale' ? locale : undefined) })
  assert.deepEqual(slots.injects, ['plugins.bundle.config'])
  assert.equal(slots.entries.length, 1)
  assert.equal(slots.entries[0].options.name, 'plugins.bundle.config')
  assert.equal(slots.entries[0].options.key, PACKAGE)
  assert.equal(typeof slots.entries[0].component, 'function')
  const props = slots.entries[0].options.inject()
  assert.equal(typeof props.t, 'function')
  assert.equal(props.t('title'), 'bound:title')
  delete globalThis.document
})

test('the stylesheet is inserted once into the document head with a data-plugin marker', () => {
  const { bundle } = materialize()
  const document = fakeDocument()
  globalThis.document = document
  const ctx = { get: () => undefined }
  bundle.apply(ctx)
  bundle.apply(ctx)
  assert.equal(document.appended.length, 1)
  const style = document.appended[0]
  assert.equal(style.tag, 'style')
  assert.equal(style.id, 'dsh-superagent-card')
  assert.equal(style.attributes['data-plugin'], PACKAGE)
  assert.ok(style.textContent.includes('.dsh-sa-card'))
  delete globalThis.document
})

test('a host without slots or locale does not throw and registers nothing', () => {
  const { bundle } = materialize()
  assert.doesNotThrow(() => bundle.apply({ get: () => undefined }))
  assert.doesNotThrow(() => bundle.apply({}))
})

test('the bundle registers ten locale dictionaries with identical key sets', () => {
  const { bundle } = materialize()
  const slots = fakeSlots()
  const locale = fakeLocale()
  bundle.apply({ get: name => (name === 'slots' ? slots : name === 'locale' ? locale : undefined) })
  assert.deepEqual(locale.namespaces, ['superagentSuite'])
  const languages = Object.keys(locale.dictionaries)
  assert.deepEqual(languages, ['en', 'zh', 'ja', 'ko', 'fr', 'de', 'it', 'ru', 'es', 'pt'])
  const english = Object.keys(locale.dictionaries.en).sort()
  for (const language of languages) {
    assert.deepEqual(Object.keys(locale.dictionaries[language]).sort(), english, language + ' keys drifted')
  }
  assert.deepEqual(english, [
    'act.repair', 'act.repairAll', 'act.repairing',
    'col.action', 'col.activated', 'col.installed', 'col.member', 'col.version',
    'error', 'loading',
    'note.disabled', 'note.profile', 'note.repaired', 'note.restart',
    'set.auto', 'set.channel', 'set.dryRun', 'set.enabled', 'set.idle', 'set.interval', 'set.none',
    'set.overrides', 'set.pin', 'set.releaseAge', 'set.rollback', 'set.rollbackOff', 'set.rollbackRun',
    'set.save', 'set.saved',
    'state.current', 'state.no', 'state.outdated', 'state.unknown', 'state.yes',
    'summary', 'title', 'unavailable',
  ])
})

test('every class the card uses is defined in the stylesheet, and vice versa', () => {
  const { bundle } = materialize()
  const classes = Object.values(bundle.CLASS)
  for (const name of classes) assert.ok(bundle.CARD_CSS.includes('.' + name), name + ' has no style rule')
  const declared = new Set()
  for (const match of bundle.CARD_CSS.matchAll(/\.(dsh-sa-[a-z-]+)/g)) declared.add(match[1])
  for (const name of declared) assert.ok(classes.includes(name), name + ' has a rule but no constant')
})

test('the bundle is a classic script: no top-level declarations and no module syntax', async () => {
  const source = await import('node:fs/promises').then(module => module.readFile(new URL('../lib/client/index.js', import.meta.url), 'utf8'))
  for (const line of source.split('\n')) {
    assert.ok(!/^(const|let|var|function|class)\s/.test(line), 'top-level declaration: ' + line)
    // A classic <script> rejects `export {}` outright, so the loader would never see the bundle.
    assert.ok(!/^(import|export)\s/.test(line), 'module syntax in a classic script: ' + line)
  }
})
