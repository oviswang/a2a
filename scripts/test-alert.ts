/** Sends one test message through the same code as the service. ALERT_WEBHOOK_URL=... node scripts/test-alert.ts   Needs nothing installed but Node. */
import { webhook, webhookUrl } from '../apps/service/alerts.ts'

const url = webhookUrl(process.env['ALERT_WEBHOOK_URL']?.trim() ?? '')
if (!url) { console.error('这不是可用的地址：必须以 https:// 开头，使用公开的域名，不能是 IP 地址。'); process.exit(2) }
try {
  await webhook(url)(`A2A.FUN\ntest ×1 · ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`)
  console.log('✓ 已送出，接收方已确认。请看手机上是否收到标有 test 的消息。没有收到，就不算设置完成。')
} catch (e) { console.error(`没有送达：${(e as { code?: string }).code}。请核对地址后再试。`); process.exit(1) }
