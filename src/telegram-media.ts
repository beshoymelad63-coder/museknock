import type { Context } from 'hono'
import type { WorkerEnv } from './webhook.ts'

const methods = {
  video: 'sendVideo',
  photo: 'sendPhoto',
  document: 'sendDocument',
  audio: 'sendAudio',
  voice: 'sendVoice',
} as const

type MediaKind = keyof typeof methods

const fields: Record<MediaKind, string> = {
  video: 'video',
  photo: 'photo',
  document: 'document',
  audio: 'audio',
  voice: 'voice',
}

export async function telegramMediaHandler(c: Context<WorkerEnv>): Promise<Response> {
  const token = c.env.TELEGRAM_BOT_TOKEN
  const chat = (c.env.TELEGRAM_CHAT_ID ?? c.env.TELEGRAM_ALLOWED_USER_ID ?? '').split(',')[0]?.trim()
  if (!token) return c.json({ sent: false, error: 'Set TELEGRAM_BOT_TOKEN in the Worker secrets.' }, 503)
  if (!chat) return c.json({ sent: false, error: 'Set TELEGRAM_CHAT_ID or TELEGRAM_ALLOWED_USER_ID.' }, 503)
  const kind = (c.req.query('kind') ?? 'document').toLowerCase() as MediaKind
  if (!(kind in methods)) {
    return c.json({ sent: false, error: 'kind must be one of: video, photo, document, audio, voice' }, 400)
  }
  const caption = c.req.query('caption')?.slice(0, 1024)
  const data = await c.req.arrayBuffer()
  if (!data.byteLength) return c.json({ sent: false, error: 'Empty body. Send the raw file bytes.' }, 400)
  if (data.byteLength > 49 * 1024 * 1024) {
    return c.json({ sent: false, error: 'File too large for a Telegram bot upload (max 49 MB).' }, 413)
  }
  const type = c.req.header('content-type') ?? 'application/octet-stream'
  const ext = type.split('/')[1]?.split(';')[0]?.replace('jpeg', 'jpg') ?? 'bin'
  const filename = c.req.query('filename') ?? `telegram-${Date.now()}.${ext}`
  const form = new FormData()
  form.set('chat_id', chat)
  if (caption) form.set('caption', caption)
  form.set(fields[kind], new File([data], filename, { type }))
  const response = await fetch(`https://api.telegram.org/bot${token}/${methods[kind]}`, {
    method: 'POST',
    body: form,
  })
  const body = (await response.json().catch(() => null)) as
    | { ok?: boolean; result?: { message_id?: number }; description?: string }
    | null
  if (!response.ok || !body?.ok) {
    return c.json({ sent: false, error: body?.description ?? 'HTTP ' + response.status }, 502)
  }
  return c.json({ sent: true, kind, message_id: body.result?.message_id ?? null })
}
