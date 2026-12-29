import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { discoverProfile, enableBundles, profileFromContext, readInstalledVersion, readProfileManifest } from '../lib/profile.js'

async function profileDir(bundles = ['@deepseek-ai/dsh-base']) {
  const dir = await mkdtemp(join(tmpdir(), 'sa-profile-'))
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'p', dsh: { profile: { bundles } } }, null, 2))
  return dir
}

test('profileFromContext reads only the fields the suite needs', () => {
  assert.equal(profileFromContext({}), undefined)
  const facts = profileFromContext({ profileContext: { name: 'desktop', dir: 'C:/p', startedBundles: ['a', 7, 'b'] } })
  assert.deepEqual(facts.startedBundles, ['a', 'b'])
  assert.equal(facts.dir, 'C:/p')
})

test('readProfileManifest tolerates a missing or broken manifest', async () => {
  assert.equal(await readProfileManifest(join(tmpdir(), 'sa-does-not-exist')), undefined)
  const dir = await mkdtemp(join(tmpdir(), 'sa-bad-'))
  await writeFile(join(dir, 'package.json'), '{ not json')
  assert.equal(await readProfileManifest(dir), undefined)
})

test('readInstalledVersion reports installed/missing with a reason', async () => {
  const dir = await profileDir()
  await mkdir(join(dir, 'node_modules', 'pkg-a'), { recursive: true })
  await writeFile(join(dir, 'node_modules', 'pkg-a', 'package.json'), JSON.stringify({ version: '1.2.3' }))
  assert.deepEqual(await readInstalledVersion(dir, 'pkg-a'), { installed: true, version: '1.2.3' })
  const missing = await readInstalledVersion(dir, 'pkg-b')
  assert.equal(missing.installed, false)
  assert.ok(missing.note)
})

test('scoped package names map to a nested node_modules directory', async () => {
  const dir = await profileDir()
  await mkdir(join(dir, 'node_modules', '@scope', 'pkg'), { recursive: true })
  await writeFile(join(dir, 'node_modules', '@scope', 'pkg', 'package.json'), JSON.stringify({ version: '0.0.1' }))
  assert.equal((await readInstalledVersion(dir, '@scope/pkg')).version, '0.0.1')
})

test('enableBundles appends once, preserves other fields, and is idempotent', async () => {
  const dir = await profileDir(['@deepseek-ai/dsh-base'])
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'p', private: true, dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } } }))
  const first = await enableBundles(dir, ['dsh-im-union'])
  assert.deepEqual(first.added, ['dsh-im-union'])
  const second = await enableBundles(dir, ['dsh-im-union'])
  assert.deepEqual(second.added, [])
  assert.deepEqual(second.bundles, ['@deepseek-ai/dsh-base', 'dsh-im-union'])
  const raw = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
  assert.equal(raw.private, true)
  assert.deepEqual(raw.dsh.profile.bundles, ['@deepseek-ai/dsh-base', 'dsh-im-union'])
})

test('discoverProfile refuses to guess between several profiles with bundles', async () => {
  const home = await mkdtemp(join(tmpdir(), 'sa-home-'))
  await mkdir(join(home, 'profiles', 'one'), { recursive: true })
  await mkdir(join(home, 'profiles', 'two'), { recursive: true })
  await writeFile(join(home, 'profiles', 'one', 'package.json'), JSON.stringify({ dsh: { profile: { bundles: ['x'] } } }))
  await writeFile(join(home, 'profiles', 'two', 'package.json'), JSON.stringify({ dsh: { profile: { bundles: ['y'] } } }))
  const ambiguous = await discoverProfile({ env: { DSH_HOME: home } })
  assert.equal(ambiguous.profile, undefined)
  assert.match(ambiguous.reason, /several profiles/)
  const pinned = await discoverProfile({ env: { DSH_HOME: home, DSH_PROFILE: 'two' } })
  assert.equal(pinned.profile.name, 'two')
  const explicit = await discoverProfile({ profileDir: 'C:/explicit', env: {} })
  assert.equal(explicit.profile.dir, 'C:/explicit')
})
