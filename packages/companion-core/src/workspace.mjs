/**
 * Which project this is, which org it was used with before, and where drafts live. A match is
 * only ever a suggestion: it never selects an org, never searches one and never leaves the machine.
 */
import fs from 'node:fs'
import path from 'node:path'
import { alive, randomId } from './state.mjs'

const DRAFT_DAYS = 30
const fresh = (list) => list.filter((d) => d.saved_at > Date.now() - DRAFT_DAYS * 86_400_000)
const real = (dir) => { try { return fs.realpathSync(dir) } catch { return path.resolve(dir) } }

export class Workspace {
  constructor(state) { this.state = state }
  #projects() { return this.state.read('projects', {}) }

  /** Nearest enabled project at or above `dir`. Looks at the path only, never at what is inside. */
  project(dir) {
    const all = this.#projects()
    if (!Object.keys(all).length) return null
    for (let d = real(dir); ; d = path.dirname(d)) {
      const id = this.state.alias('project', d)
      if (all[id]) return { id, ...all[id] }
      if (d === path.dirname(d)) return null
    }
  }
  enable(dir, { tests = [], environment = 'local' } = {}) {
    const id = this.state.alias('project', real(dir))
    this.state.update('projects', {}, (p) => { p[id] = { orgs: [], ...p[id], paused: false, environment, tests: tests.map(({ ref, command }) => ({ ref, command: command.trim() })) } })
    return id
  }
  /** Turning a project off also drops what was noticed in it. */
  disable(dir) {
    const p = this.project(dir)
    if (!p) return false
    this.state.update('projects', {}, (all) => { delete all[p.id] }); this.state.update('places', {}, (all) => { delete all[p.id] })
    for (const s of this.state.list('signals')) if (s.startsWith(p.id)) this.state.remove(`signals/${s}`)
    this.state.receipts.remove(p.id)
    return true
  }
  setPaused(dir, paused) {
    const p = this.project(dir)
    if (p) this.state.update('projects', {}, (all) => { all[p.id].paused = paused })
    return !!p
  }
  /** Remembered only after the person approved the binding on the trusted page. A project without reminders is remembered only for `lookup`, someone who agreed to automatic lookup, and by its hashed path. */
  remember(dir, person, org, lookup = false) {
    const p = this.project(dir), add = (orgs = []) => [...orgs.filter((o) => o.id !== org.id || o.person !== person), { ...org, person }]
    if (p) return void this.state.update('projects', {}, (all) => { all[p.id].orgs = add(all[p.id].orgs) })
    if (!lookup) return
    const id = this.state.alias('project', real(dir))
    this.state.update('places', {}, ({ [id]: before, ...all }) => Object.fromEntries([...Object.entries(all).slice(-199), [id, add(before)]]))
  }
  /** @returns {{kind: 'none'} | {kind: 'one', org} | {kind: 'ask', orgs}} */
  suggest(dir, person) {
    const places = this.state.read('places')                       // a machine where nothing was remembered gets no file for asking
    const orgs = [...new Map([...places?.[this.state.alias('project', real(dir))] ?? [], ...this.project(dir)?.orgs ?? []].filter((o) => o.person === person).map(({ id, name }) => [id, { id, name }])).values()]
    return orgs.length === 0 ? { kind: 'none' } : orgs.length === 1 ? { kind: 'one', org: orgs[0] } : { kind: 'ask', orgs }
  }

  // Drafts belong to one person and one org ('' is personal). Nothing moves between partitions.
  #drawer(person, org) { return `drafts/${this.state.alias('drafts', person, org ?? '')}` }
  drafts(person, org) {
    if (!this.state.list('drafts').length) return []
    return fresh(this.state.read(this.#drawer(person, org), []))
  }
  saveDraft(person, org, draft) {
    const d = { id: randomId('draft'), saved_at: Date.now(), ...draft }
    this.state.update(this.#drawer(person, org), [], (list) => [...fresh(list).filter((x) => x.digest !== d.digest), d])
    return d
  }
  dropDrafts(person, org, match) {
    if (!this.state.list('drafts').length) return 0
    let n = 0
    this.state.update(this.#drawer(person, org), [], (list) => { const kept = fresh(list).filter((d) => !(match(d) && ++n)); return kept.length ? kept : null })
    return n
  }
  /** Expired drafts leave the disk whoever they belong to, not only when their owner looks. */
  sweepDrafts() {
    for (const f of this.state.list('drafts')) this.state.update(`drafts/${f}`, [], (list) => { const kept = fresh(list); return kept.length ? kept : null })
  }

  /** A conversation that has seen one org's content must never be pointed at another. */
  conversationOrg(conversation) {
    const all = conversation && this.state.read('conversations')
    return all ? all[this.state.alias('conversation', conversation)] ?? null : null
  }
  recordConversation(conversation, orgId) {
    if (!conversation) return
    this.state.update('conversations', {}, (all) => {
      all[this.state.alias('conversation', conversation)] = this.state.alias('org', orgId)
      return Object.fromEntries(Object.entries(all).slice(-500))
    })
  }
  orgAlias(orgId) { return this.state.alias('org', orgId) }

  // One marker per open conversation tells the short-lived hook process that this window is in org mode.
  openWindow(conversation, info) { this.state.write(`windows/${this.state.alias('conversation', conversation)}`, { ...info, pid: process.pid }) }
  closeWindow(conversation) { if (conversation) this.state.remove(`windows/${this.state.alias('conversation', conversation)}`) }
  window(conversation) {
    const w = conversation ? this.state.read(`windows/${this.state.alias('conversation', conversation)}`) : null
    if (!w || alive(w.pid)) return w
    this.closeWindow(conversation)
    return null
  }
}
