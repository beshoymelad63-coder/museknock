// Video/audio link downloader for Telegram: TikTok via tikwm, others via cobalt community instances.
// Ordered by verified YouTube success (2026-12-24): liubquanti relays to
// working instances and returned tunnel URLs for public videos; the rest
// mostly demand auth or YouTube login, kept as last-resort fallbacks.
const COBALT = [
  'https://api.cobalt.liubquanti.click',
  'https://rue-cobalt.xenon.zone',
  'https://cobaltapi.cjs.nz',
  'https://cobaltapi.kittycat.boo',
  'https://cobaltapi.squair.xyz',
]

export type DownloadKind = 'video' | 'audio'
export type DownloadChoice = DownloadKind | 'both'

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
  const r = await fetch(`https://www.tikwm.com/api/?url=${encodeURIComponent(url)}`, {
    headers: { 'User-Agent': 'Mozilla/5.0' },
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
}

async function cobaltOnce(base: string, body: unknown, kind: DownloadKind): Promise<string | null> {
  try {
    const r = await fetch(`${base}/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(45000),
    })
    const j: any = await r.json().catch(() => null)
    if ((j?.status === 'redirect' || j?.status === 'tunnel') && j.url) return j.url
    if (j?.status === 'picker' && j.picker?.length) {
      const picked =
        j.picker.find((p: any) => p.type === kind) ||
        (kind === 'video' ? j.picker[0] : null)
      if (picked?.url) return picked.url
    }
  } catch {}
  return null
}

async function resolveCobalt(url: string, kind: DownloadKind): Promise<string | null> {
  const isYouTube = /(youtube\.com|youtu\.be)/i.test(url)
  // YouTube via the relay is flaky per attempt (relay.all_instances_failed),
  // so retry the working instance, stepping quality down, before giving up.
  const bodies: unknown[] =
    kind === 'audio'
      ? [
          { url, downloadMode: 'audio', audioFormat: 'mp3', audioBitrate: '128' },
          { url, downloadMode: 'audio', audioFormat: 'mp3', audioBitrate: '128' },
          { url, downloadMode: 'audio', audioFormat: 'mp3' },
        ]
      : isYouTube
        ? [
            { url, videoQuality: '720' },
            { url, videoQuality: '720' },
            { url, videoQuality: '480' },
            { url, videoQuality: '360' },
          ]
        : [{ url, videoQuality: '720' }]
  for (const body of bodies) {
    const hit = await cobaltOnce(COBALT[0], body, kind)
    if (hit) return hit
  }
  for (const base of COBALT.slice(1)) {
    const hit = await cobaltOnce(base, bodies[0], kind)
    if (hit) return hit
  }
  return null
}

export async function resolveDownloadUrl(url: string, kind: DownloadKind): Promise<string | null> {
  return /tiktok\.com/i.test(url)
    ? (await resolveTikTok(url, kind)) || (await resolveCobalt(url, kind))
    : resolveCobalt(url, kind)
}

async function tg(token: string, method: string, body: unknown) {
  return fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

const MAX_UPLOAD = 45 * 1024 * 1024 // Telegram bot upload limit is 50MB

/** Cobalt tunnel URLs stream with no Content-Type/Length, so Telegram often
 * rejects them as a remote URL. Download here (capped) and upload the file. */
async function fetchCapped(direct: string): Promise<Blob | null> {
  try {
    const r = await fetch(direct, { headers: { 'User-Agent': 'Mozilla/5.0' } })
    if (!r.ok || !r.body) return null
    const reader = r.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_UPLOAD) {
        await reader.cancel().catch(() => null)
        return null
      }
      chunks.push(value)
    }
    return new Blob(chunks as BlobPart[])
  } catch {
    return null
  }
}

async function sendOne(token: string, chatId: number, url: string, kind: DownloadKind): Promise<void> {
  const label = kind === 'audio' ? 'الصوت' : 'الفيديو'
  try {
    const direct = await resolveDownloadUrl(url, kind)
    if (!direct) throw new Error('resolve failed')
    const blob = await fetchCapped(direct)
    let j: any = null
    if (blob && blob.size > 0) {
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
        { method: 'POST', body: form },
      )
      j = await sent.json().catch(() => null)
    }
    if (!j?.ok) {
      // Telegram may reject remote URL (size/type): send direct link instead
      await tg(token, 'sendMessage', {
        chat_id: chatId,
        text: `ما قدرتش أبعته ك${label === 'الصوت' ? 'صوت' : 'فيديو'} (ممكن حجمه كبير)، ده لينك تنزيل ${label} المباشر:\n${direct}`,
      })
    }
  } catch {
    await tg(token, 'sendMessage', {
      chat_id: chatId,
      text: `معلش يا بيشو، ما قدرتش أنزّل ${label} من اللينك ده. ممكن يكون خاص أو المنصة قافلة التنزيل. جرّب لينك تاني.`,
    })
  }
}

async function downloadChoice(
  token: string,
  chatId: number,
  url: string,
  choice: DownloadChoice,
): Promise<void> {
  const progress =
    choice === 'both'
      ? 'بنزّل الفيديو والصوت يا بيشو ⏳'
      : choice === 'audio'
        ? 'بنزّل الصوت يا بيشو ⏳'
        : 'بنزّل الفيديو يا بيشو ⏳'
  await tg(token, 'sendMessage', { chat_id: chatId, text: progress })
  if (choice === 'both' || choice === 'video') await sendOne(token, chatId, url, 'video')
  if (choice === 'both' || choice === 'audio') await sendOne(token, chatId, url, 'audio')
}

/** Returns true if handled (URL found), so caller can skip normal Muse delivery. */
export async function handleVideoDownload(
  token: string,
  chatId: number,
  text: string,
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
  await downloadChoice(token, chatId, url, choice)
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
  await downloadChoice(token, message.chat.id, url, choice)
  return true
}
