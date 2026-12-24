// Video/audio link downloader for Telegram: TikTok via tikwm, others via cobalt community instances.
// Ordered by verified YouTube success (2026-12-24): liubquanti relays to
// working instances and returned tunnel URLs for public videos; the rest
// mostly demand auth or YouTube login, kept as last-resort fallbacks.
// Verified from inside the Worker 2026-12-24: cjs.nz returns a tunnel for
// YouTube, while liubquanti answers 429 too_many_requests to Worker egress
// (it works from other networks). Order matters: working instance first.
const COBALT = [
  'https://cobaltapi.cjs.nz',
  'https://api.cobalt.liubquanti.click',
  'https://rue-cobalt.xenon.zone',
  'https://cobaltapi.kittycat.boo',
  'https://cobaltapi.squair.xyz',
]

// Cobalt sits behind Cloudflare, which sometimes answers 403 (error 1010)
// to requests without a browser-like User-Agent.
const BROWSER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'application/json',
  'Accept-Language': 'en-US,en;q=0.9',
}

export type DownloadKind = 'video' | 'audio'
export type DownloadChoice = DownloadKind | 'both'

/** A download job handed to background execution (Durable Object alarm). */
export type DownloadJob = {
  chatId: number
  url: string
  choice: DownloadChoice
}

/** Queues a job for background execution; reports whether it was a duplicate. */
export type DownloadEnqueue = (job: DownloadJob) => Promise<{ duplicate: boolean }>

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export function extractVideoUrl(text: string): string | null {
  const m = text.match(/https?:\/\/[^\s]+/i)
  if (!m) return null
  const url = m[0].replace(/[)\].,]+$/, '')
  return /(tiktok\.com|youtube\.com|youtu\.be|facebook\.com|fb\.watch|instagram\.com)/i.test(url) ? url : null
}

/** What Beshoy asked for in the same message as the link, if anything. */
export function parseDownloadChoice(text: string): DownloadChoice | null {
  const withoutUrl = text.replace(/https?:\/\/[^\s]+/gi, ' ')
  const audio = /صوت|audio|mp3/i.test(withoutUrl)
  const video = /فيديو|video/i.test(withoutUrl)
  if (/الاتنين|الاثنين|both/i.test(withoutUrl) || (audio && video)) return 'both'
  if (audio) return 'audio'
  if (video) return 'video'
  return null
}

function absoluteTikwm(value: unknown): string | null {
  if (typeof value !== 'string' || !value) return null
  return value.startsWith('http') ? value : `https://www.tikwm.com${value}`
}

async function resolveTikTok(url: string, kind: DownloadKind): Promise<string | null> {
  try {
    const r = await fetch(`https://www.tikwm.com/api/?url=${encodeURIComponent(url)}`, {
      headers: BROWSER_HEADERS,
      signal: AbortSignal.timeout(30_000),
    })
    const j: any = await r.json().catch(() => null)
    if (kind === 'audio') {
      return (
        absoluteTikwm(j?.data?.music) ||
        absoluteTikwm(j?.data?.music_info?.play) ||
        absoluteTikwm(j?.data?.music_info?.play_url) ||
        absoluteTikwm(j?.data?.audio)
      )
    }
    return absoluteTikwm(j?.data?.hdplay) || absoluteTikwm(j?.data?.play)
  } catch {
    return null
  }
}

export const resolveLog: string[] = []
async function cobaltOnce(base: string, body: unknown, kind: DownloadKind): Promise<string | null> {
  try {
    const r = await fetch(`${base}/`, {
      method: 'POST',
      headers: { ...BROWSER_HEADERS, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(45_000),
    })
    const j: any = await r.json().catch(() => null)
    resolveLog.push(`${base} http=${r.status} status=${j?.status ?? '-'} err=${j?.error?.code ?? '-'}`)
    if ((j?.status === 'redirect' || j?.status === 'tunnel') && j.url) return j.url
    if (j?.status === 'picker' && j.picker?.length) {
      const picked =
        j.picker.find((p: any) => p.type === kind) ||
        (kind === 'video' ? j.picker[0] : null)
      if (picked?.url) return picked.url
    }
  } catch (e) {
    resolveLog.push(`${base} throw=${e instanceof Error ? e.message : String(e)}`)
  }
  return null
}

/**
 * Ordered resolve attempts for one download. The working YouTube relay is
 * flaky per attempt (403s, disconnects, relay.all_instances_failed), so the
 * plan retries it several times, stepping quality down, before trying the
 * remaining instances. Each attempt is one resolve call; the caller also
 * retries when the resolved file turns out empty or unusable.
 */
function resolveAttempts(url: string, kind: DownloadKind): Array<() => Promise<string | null>> {
  const isYouTube = /(youtube\.com|youtu\.be)/i.test(url)
  const isTikTok = /tiktok\.com/i.test(url)
  const attempts: Array<() => Promise<string | null>> = []
  if (isTikTok) {
    attempts.push(
      () => resolveTikTok(url, kind),
      () => resolveTikTok(url, kind),
      () => resolveTikTok(url, kind),
    )
  }
  const bodies: unknown[] =
    kind === 'audio'
      ? [
          { url, downloadMode: 'audio', audioFormat: 'mp3', audioBitrate: '128' },
          { url, downloadMode: 'audio', audioFormat: 'mp3', audioBitrate: '128' },
          { url, downloadMode: 'audio', audioFormat: 'mp3' },
          { url, downloadMode: 'audio', audioFormat: 'mp3' },
          { url, downloadMode: 'audio', audioFormat: 'mp3', audioBitrate: '64' },
        ]
      : isYouTube
        ? [
            { url, videoQuality: '480' },
            { url, videoQuality: '480' },
            { url, videoQuality: '360' },
            { url, videoQuality: '360' },
            { url, videoQuality: '720' },
            { url, videoQuality: '480' },
            { url, videoQuality: '360' },
            { url, videoQuality: '360' },
            { url, videoQuality: '480' },
            { url, videoQuality: '360' },
          ]
        : [
            { url, videoQuality: '720' },
            { url, videoQuality: '720' },
            { url, videoQuality: '480' },
          ]
  // Round-robin the two instances that can serve YouTube so a rate limit
  // on one does not burn every attempt, then the rest as last resort.
  bodies.forEach((body, i) => attempts.push(() => cobaltOnce(COBALT[i % 2], body, kind)))
  for (const base of COBALT.slice(2)) attempts.push(() => cobaltOnce(base, bodies[0], kind))
  return attempts
}

export async function resolveDownloadUrl(url: string, kind: DownloadKind): Promise<string | null> {
  for (const attempt of resolveAttempts(url, kind)) {
    const hit = await attempt()
    if (hit) return hit
    await sleep(600)
  }
  return null
}

async function tg(token: string, method: string, body: unknown) {
  return fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

const MAX_UPLOAD = 45 * 1024 * 1024 // Telegram bot upload limit is 50MB
const MIN_SIZE: Record<DownloadKind, number> = { video: 50_000, audio: 10_000 }

type FetchedFile =
  | { state: 'ok'; blob: Blob }
  | { state: 'too-large' }
  | { state: 'unusable' }

/** Cobalt tunnel URLs stream with no Content-Type/Length, so Telegram often
 * rejects them as a remote URL. Download here (capped) and upload the file.
 * An empty or tiny body means the tunnel failed: report it as unusable so
 * the caller resolves again instead of sending a dead direct link. */
export async function fetchDownloadFile(direct: string, kind: DownloadKind): Promise<FetchedFile> {
  try {
    const r = await fetch(direct, {
      headers: { 'User-Agent': BROWSER_HEADERS['User-Agent'] },
      signal: AbortSignal.timeout(180_000),
    })
    resolveLog.push(`fetch http=${r.status} type=${r.headers.get('content-type')}`)
    if (!r.ok || !r.body) return { state: 'unusable' }
    const reader = r.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_UPLOAD) {
        await reader.cancel().catch(() => null)
        return { state: 'too-large' }
      }
      chunks.push(value)
    }
    resolveLog.push(`fetch bytes=${total}`)
    if (total < MIN_SIZE[kind]) return { state: 'unusable' }
    return { state: 'ok', blob: new Blob(chunks as BlobPart[]) }
  } catch (e) {
    resolveLog.push(`fetch throw=${e instanceof Error ? e.message : String(e)}`)
    return { state: 'unusable' }
  }
}

async function uploadToTelegram(
  token: string,
  chatId: number,
  kind: DownloadKind,
  blob: Blob,
): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const form = new FormData()
      form.append('chat_id', String(chatId))
      if (kind === 'audio') {
        form.append('audio', blob, 'audio.mp3')
        form.append('caption', 'الصوت يا بيشو 🎵')
      } else {
        form.append('video', blob, 'video.mp4')
        form.append('supports_streaming', 'true')
      }
      const sent = await fetch(
        `https://api.telegram.org/bot${token}/${kind === 'audio' ? 'sendAudio' : 'sendVideo'}`,
        { method: 'POST', body: form, signal: AbortSignal.timeout(180_000) },
      )
      const j: any = await sent.json().catch(() => null)
      resolveLog.push(`upload http=${sent.status} ok=${Boolean(j?.ok)} err=${j?.description ?? '-'}`)
      if (j?.ok) return true
    } catch {}
    if (attempt === 0) await sleep(1_500)
  }
  return false
}

async function sendOne(
  token: string,
  chatId: number,
  url: string,
  kind: DownloadKind,
  deadline: number,
): Promise<boolean> {
  const label = kind === 'audio' ? 'الصوت' : 'الفيديو'
  let lastDirect: string | null = null
  let tooLargeDirect: string | null = null
  const attempts = resolveAttempts(url, kind)
  for (let i = 0; i < attempts.length; i++) {
    if (Date.now() > deadline) break
    if (i > 0) await sleep(Math.min(10_000 * i, 45_000)) // rate limits need real backoff
    const direct = await attempts[i]()
    if (!direct) continue
    lastDirect = direct
    const file = await fetchDownloadFile(direct, kind)
    if (file.state === 'too-large') {
      // A lower-quality attempt may still fit under Telegram's upload cap.
      tooLargeDirect = direct
      continue
    }
    if (file.state !== 'ok') continue // empty/failed tunnel: resolve again
    if (await uploadToTelegram(token, chatId, kind, file.blob)) return true
    // Upload failed twice; a fresh resolve may give a working tunnel, but
    // keep this direct link as the fallback if nothing better turns up.
  }
  const fallback = tooLargeDirect ?? lastDirect
  if (fallback && tooLargeDirect) {
    await tg(token, 'sendMessage', {
      chat_id: chatId,
      text: `ما قدرتش أبعته ك${label === 'الصوت' ? 'صوت' : 'فيديو'} (ممكن حجمه كبير)، ده لينك تنزيل ${label} المباشر:\n${fallback}`,
    }).catch(() => null)
    return false
  }
  await tg(token, 'sendMessage', {
    chat_id: chatId,
    text: `معلش يا بيشو، ما قدرتش أنزّل ${label} من اللينك ده بعد كذا محاولة. ممكن يكون خاص أو المنصة قافلة التنزيل. جرّب تبعته تاني كمان شوية.`,
  }).catch(() => null)
  return false
}

/**
 * Runs a download to completion. This can take minutes with retries, so in
 * production it runs from the Durable Object alarm, never inside the
 * Telegram webhook request (Telegram closes that after about 60 seconds).
 */
export async function runDownloadChoice(
  token: string,
  chatId: number,
  url: string,
  choice: DownloadChoice,
  deadline = Date.now() + 15 * 60_000,
): Promise<boolean> {
  const progress =
    choice === 'both'
      ? 'بنزّل الفيديو والصوت يا بيشو ⏳'
      : choice === 'audio'
        ? 'بنزّل الصوت يا بيشو ⏳'
        : 'بنزّل الفيديو يا بيشو ⏳'
  await tg(token, 'sendMessage', { chat_id: chatId, text: progress }).catch(() => null)
  let ok = true
  if (choice === 'both' || choice === 'video') ok = (await sendOne(token, chatId, url, 'video', deadline)) && ok
  if (choice === 'both' || choice === 'audio') ok = (await sendOne(token, chatId, url, 'audio', deadline)) && ok
  return ok
}

async function queueOrRun(
  token: string,
  job: DownloadJob,
  enqueue?: DownloadEnqueue,
): Promise<void> {
  if (enqueue) {
    await enqueue(job)
    return
  }
  await runDownloadChoice(token, job.chatId, job.url, job.choice)
}

/** Returns true if handled (URL found), so caller can skip normal Muse delivery. */
export async function handleVideoDownload(
  token: string,
  chatId: number,
  text: string,
  enqueue?: DownloadEnqueue,
): Promise<boolean> {
  const url = extractVideoUrl(text)
  if (!url) return false
  const choice = parseDownloadChoice(text)
  if (!choice) {
    // Stateless: the link rides in the button message text and is read back
    // from callback_query.message.text when a button is tapped.
    await tg(token, 'sendMessage', {
      chat_id: chatId,
      text: `عايزه إيه يا بيشو؟\n${url}`,
      reply_markup: {
        inline_keyboard: [
          [
            { text: '🎬 فيديو بس', callback_data: 'dl:video' },
            { text: '🎵 صوت بس', callback_data: 'dl:audio' },
          ],
          [{ text: 'الاتنين', callback_data: 'dl:both' }],
        ],
      },
    })
    return true
  }
  await queueOrRun(token, { chatId, url, choice }, enqueue)
  return true
}

export type DownloadCallback = {
  id: string
  data?: string
  message?: {
    message_id: number
    chat: { id: number }
    text?: string
  }
}

/** Returns true if this was a download-choice button tap. */
export async function handleDownloadCallback(
  token: string,
  callback: DownloadCallback,
  enqueue?: DownloadEnqueue,
): Promise<boolean> {
  const match = callback.data?.match(/^dl:(video|audio|both)$/)
  if (!match) return false
  const choice = match[1] as DownloadChoice
  await tg(token, 'answerCallbackQuery', { callback_query_id: callback.id })
  const message = callback.message
  if (!message) return true
  // Remove the buttons so the same choice cannot be tapped twice.
  await tg(token, 'editMessageReplyMarkup', {
    chat_id: message.chat.id,
    message_id: message.message_id,
    reply_markup: { inline_keyboard: [] },
  }).catch(() => null)
  const url = message.text ? extractVideoUrl(message.text) : null
  if (!url) {
    await tg(token, 'sendMessage', {
      chat_id: message.chat.id,
      text: 'معلش يا بيشو، اللينك ده ما بقاش موجود عندي. ابعته تاني وأنا أنزّلهولك.',
    })
    return true
  }
  await queueOrRun(token, { chatId: message.chat.id, url, choice }, enqueue)
  return true
}
