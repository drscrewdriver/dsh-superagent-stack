import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { DEFAULT_MEMBERS, GOVERNANCE_MEMBER, memberNames, resolveMembers } from '../lib/members.js'

const root = new URL('../', import.meta.url)

test('built-in membership is the four approved members in display order', () => {
  assert.deepEqual(memberNames(DEFAULT_MEMBERS), [
    'dsh-im-union',
    'dsh-union-taskboard',
    'dsh-brief-sidebar',
    'dsh-progress-union',
  ])
})

test('governance is excluded by default and addressable when enabled', () => {
  assert.equal(memberNames(resolveMembers([], false)).includes(GOVERNANCE_MEMBER.name), false)
  assert.equal(memberNames(resolveMembers([], true)).includes(GOVERNANCE_MEMBER.name), true)
  // Enabling twice must not duplicate the row.
  const twice = resolveMembers([GOVERNANCE_MEMBER.name], true)
  assert.equal(twice.filter(member => member.name === GOVERNANCE_MEMBER.name).length, 1)
})

test('extra configured members are appended after the built-in ones', () => {
  const members = resolveMembers(['dsh-extra-member'], false)
  assert.equal(members.at(-1).name, 'dsh-extra-member')
  assert.equal(members.at(-1).pin, 'latest')
})

test('every built-in member is pinned in package.json dependencies', async () => {
  const manifest = JSON.parse(await readFile(new URL('package.json', root), 'utf8'))
  for (const member of DEFAULT_MEMBERS) {
    // Exact equality on purpose: `pin` is what the repair path installs, so a pin that drifts
    // from the manifest would try to install a version that was never published.
    assert.equal(manifest.dependencies[member.name], member.pin, `${member.name} pin must equal the dependency range`)
  }
  // The governance preset is not a dependency while it is out of the suite.
  assert.equal(manifest.dependencies[GOVERNANCE_MEMBER.name], undefined)
})

test('plugin id is the new one, never the community dsh-superagent id', async () => {
  const manifest = JSON.parse(await readFile(new URL('dsh.plugin.json', root), 'utf8'))
  assert.equal(manifest.id, 'drscrewdriver-superagent')
  assert.equal(manifest.name, '@drscrewdriver/dsh-superagent-stack')
})
