import type { Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { WorkerEnv } from './webhook.ts'

const enc = new TextEncoder()
const dec = new TextDecoder()

type MediaPayload = { f: string; k: string; e: number }

function b64url(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function unb64url(s: string): Uint8Array {
  const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4))
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + pad)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

async function hmac(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(data))
  return b64url(new Uint8Array(sig))
}

export async function signedMediaUrl(
  origin: string,
  secret: string,
  fileId: string,
  kind: string,
  ttlMs = 24 * 60 * 60 * 1000,
): Promise<string> {
  const payload: MediaPayload = { f: fileId, k: kind, e: Date.now() + ttlMs }
  const p = b64url(enc.encode(JSON.stringify(payload)))
  const sig = await hmac(secret, p)
  return `${origin}/v1/media/${p}.${sig}`
}

export async function mediaHandler(c: Context<WorkerEnv>): Promise<Response> {
  const token = c.req.param('token') ?? ''
  const [p, sig] = token.split('.')
  const secret = c.env.TELEGRAM_WEBHOOK_SECRET
  if (!p || !sig || !secret) return c.text('Not found', 404)
  if ((await hmac(secret, p)) !== sig) return c.text('Not found', 404)
  let payload: MediaPayload
  try {
    payload = JSON.parse(dec.decode(unb64url(p))) as MediaPayload
  } catch {
    return c.text('Not found', 404)
  }
  if (!payload.f || typeof payload.e !== 'number' || payload.e < Date.now()) return c.text('Link expired', 410)
  const botToken = c.env.TELEGRAM_BOT_TOKEN
  if (!botToken) throw new HTTPException(503, { message: 'Configure TELEGRAM_BOT_TOKEN' })
  const info = await fetch(`https://api.telegram.org/bot${botToken}/getFile?file_id=${encodeURIComponent(payload.f)}`)
  const infoBody = (await info.json().catch(() => null)) as
    | { ok?: boolean; result?: { file_path?: string; file_size?: number }; description?: string }
    | null
  const filePath = infoBody?.result?.file_path
  if (!info.ok || !infoBody?.ok || !filePath) return c.text('Telegram file unavailable', 404)
  const file = await fetch(`https://api.telegram.org/file/bot${botToken}/${filePath}`)
  if (!file.ok || !file.body) return c.text('Telegram file unavailable', 502)
  const type = file.headers.get('content-type') ?? 'application/octet-stream'
  const headers: Record<string, string> = {
    'content-type': type,
    'cache-control': 'private, max-age=600',
  }
  const length = infoBody.result?.file_size ?? file.headers.get('content-length')
  if (length) headers['content-length'] = String(length)
  return new Response(file.body, { status: 200, headers })
}
