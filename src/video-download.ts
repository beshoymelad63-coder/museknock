// Video link downloader for Telegram: TikTok via tikwm, others via cobalt community instances.
const COBALT = [
  'https://cobaltapi.kittycat.boo',
  'https://api.cobalt.liubquanti.click',
  'https://cobaltapi.squair.xyz',
  'https://rue-cobalt.xenon.zone',
  'https://cobaltapi.cjs.nz',
]

export function extractVideoUrl(text: string): string | null {
  const m = text.match(/https?:\/\/[^\s]+/i)
  if (!m) return null
  const url = m[0].replace(/[)\].,]+$/, '')
  return /(tiktok\.com|youtube\.com|youtu\.be|facebook\.com|fb\.watch|instagram\.com)/i.test(url) ? url : null
}

async function resolveTikTok(url: string): Promise<string | null> {
  const r = await fetch(`https://www.tikwm.com/api/?url=${encodeURIComponent(url)}`, {
    headers: { 'User-Agent': 'Mozilla/5.0' },
  })
  const j: any = await r.json().catch(() => null)
  const play = j?.data?.hdplay || j?.data?.play
  if (!play) return null
  return play.startsWith('http') ? play : `https://www.tikwm.com${play}`
}

async function resolveCobalt(url: string): Promise<string | null> {
  for (const base of COBALT) {
    try {
      const r = await fetch(`${base}/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ url, videoQuality: '720' }),
      })
      const j: any = await r.json().catch(() => null)
      if (j?.status === 'redirect' || j?.status === 'tunnel') return j.url
      if (j?.status === 'picker' && j.picker?.length) {
        const v = j.picker.find((p: any) => p.type === 'video') || j.picker[0]
        if (v?.url) return v.url
      }
    } catch {}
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

/** Returns true if handled (URL found), so caller can skip normal Muse delivery. */
export async function handleVideoDownload(
  token: string,
  chatId: number,
  text: string,
): Promise<boolean> {
  const url = extractVideoUrl(text)
  if (!url) return false
  await tg(token, 'sendMessage', { chat_id: chatId, text: 'بنزّل الفيديو يا بيشو ⏳' })
  try {
    const direct = /tiktok\.com/i.test(url)
      ? (await resolveTikTok(url)) || (await resolveCobalt(url))
      : await resolveCobalt(url)
    if (!direct) throw new Error('resolve failed')
    const sent = await tg(token, 'sendVideo', { chat_id: chatId, video: direct, supports_streaming: true })
    const j: any = await sent.json().catch(() => null)
    if (!j?.ok) {
      // Telegram may reject remote URL (size/type): send direct link instead
      await tg(token, 'sendMessage', {
        chat_id: chatId,
        text: `ما قدرتش أبعته كفيديو (ممكن حجمه كبير)، ده لينك التنزيل المباشر:\n${direct}`,
      })
    }
  } catch {
    await tg(token, 'sendMessage', {
      chat_id: chatId,
      text: 'معلش يا بيشو، ما قدرتش أنزّل الفيديو ده. ممكن يكون خاص أو المنصة قافلة التنزيل. جرّب لينك تاني.',
    })
  }
  return true
}
