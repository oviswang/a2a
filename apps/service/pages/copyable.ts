import type { Response } from 'express'
import { html, type Html } from '../html.ts'
import { inLang } from '../language.ts'

/** A text to take elsewhere, with a button that copies it. `to`: where it goes, said once it is copied. `send` adds the script to a page that has one. */
export function copyable(res: Response, text: Html | string, to: 'person' | 'agent', lang?: string, dir?: string): Html {
  const n = res.locals['copies'] = (Number(res.locals['copies']) || 0) + 1, id = `copy-${n}`, t = inLang(res)
  return html`<p class="copy" id="${id}"${lang && html` lang="${lang}"`}${dir && html` dir="${dir}"`} tabindex="0">${text}</p><div class="actions"><button type="button" class="plain" hidden data-copy="${id}" data-done="${t('已复制', 'Copied')}">${t('复制', 'Copy')}</button></div>
    <p class="muted" id="${id}-next" role="status" data-done="${to === 'person' ? t('已复制，粘贴到邮件或聊天里发给对方。', 'Copied. Paste it into an email or a chat to send it.') : t('已复制，粘贴到和智能体的对话里。', 'Copied. Paste it into the conversation with your agent.')}" data-marked="${t('已经选中，请再复制。', 'It is selected. Now copy it.')}">${t('长按上面的文字，就会选中整段，然后复制。', 'Press and hold the text above to select all of it, then copy.')}</p>`
}
