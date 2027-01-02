/** What stands in a whole table or long text, and what changes in one: the same on its own page and where somebody says yes to it. */
import type { Response } from 'express'
import type { Row } from '#core/db.ts'
import { storedTable, type Table } from '#domain/assets/table.ts'
import { html, strong, theirs, type Html } from '../html.ts'
import { inLang, tagOf } from '../language.ts'
import { e, z } from '../texts.ts'
import { apart } from './row.ts'

/** The first column stays in place on a phone, so that a price is read beside its name. */
export const sheet = (res: Response, { head, rows }: Pick<Table, 'head' | 'rows'>): Html => {
  const tag = tagOf(res)
  return html`<div class="sheet" role="region" tabindex="0" aria-label="${inLang(res)('表格内容', 'The table')}"><table><thead><tr>${head.map((h) => html`<th scope="col">${theirs(h, tag)}</th>`)}</tr></thead><tbody>${rows.map((r) => html`<tr>${r.map((c, n) => (n ? html`<td>${theirs(c, tag)}</td>` : html`<th scope="row">${theirs(c, tag)}</th>`))}</tr>`)}</tbody></table></div>`
}
const HEADING = /^ {0,3}#{1,6}[ \t]+(.*?)[ \t]*#*[ \t]*$/
/** Its headings read as headings. The first one is left out where it only says the title again, which stands above it. */
export const longText = (body: string, title: string): Html => {
  const lines = body.trim().split('\n'), again = HEADING.exec(lines[0]!)?.[1] === title.trim()
  return html`<div class="preview"><pre>${(again ? lines.join('\n').slice(lines[0]!.length).trimStart().split('\n') : lines).map((l, n) => { const h = HEADING.exec(l)?.[1]; return html`${n > 0 && '\n'}${h === undefined ? l : html`<strong>${h}</strong>`}` })}</pre></div>`
}
export const whole = (res: Response, body: string, title: string, table: boolean): Html => (table ? sheet(res, storedTable(body, [])) : longText(body, title))
/** One line for each: which row, which column, from what to what. All of a row stands there only where it comes or goes. */
export const changes = (res: Response, all: Row[]): Html => {
  const t = inLang(res), tag = tagOf(res), cells = (x: unknown): Html => (Array.isArray(x) ? apart(x.map((c) => theirs(c || '–', tag)), tag) : theirs(x, tag)), put = (x: unknown): Html => (x === '' ? html`<span class="muted">${t('空着', 'empty')}</span>` : html`<strong>${cells(x)}</strong>`)
  return html`<ul class="changes">${all.map(({ row, column, was, now }) => { const name = typeof row === 'number' ? t(z`第 ${row} 行`, e`Row ${row}`) : theirs(row, tag); return html`<li>${row === null && column !== null ? was === null ? t(z`加一列：${strong(now, tag)}`, e`A new column: ${strong(now, tag)}`) : now === null ? t(z`去掉这一列：${strong(was, tag)}`, e`This column goes: ${strong(was, tag)}`) : t(z`一列改名：${theirs(was, tag)} 改为 ${strong(now, tag)}`, e`A column gets another name: ${theirs(was, tag)} becomes ${strong(now, tag)}`)
    : was === null ? t(z`加上：${put(now)}`, e`Added: ${put(now)}`) : now === null ? t(z`删掉：${put(was)}`, e`Removed: ${put(was)}`) : html`${row !== null && html`${strong(name, tag)}${column !== null && html` · ${theirs(column, tag)}`}<br>`}${t(z`${was === '' ? put(was) : cells(was)} 改为 ${put(now)}`, e`${was === '' ? put(was) : cells(was)} becomes ${put(now)}`)}`}</li>` })}</ul>`
}
