import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  extractVideoUrl,
  handleDownloadCallback,
  handleVideoDownload,
  parseDownloadChoice,
  type DownloadJob,
} from '../src/video-download.ts'

const link = 'https://www.tiktok.com/@someone/video/1234567890'
const youtube = 'https://youtu.be/NGu8QgByXjo'

test('download choice parsing', () => {
  assert.equal(extractVideoUrl(`شوف ده ${link}`), link)
  assert.equal(parseDownloadChoice(link), null)
  assert.equal(parseDownloadChoice(`صوت بس ${link}`), 'audio')
  assert.equal(parseDownloadChoice(`mp3 ${link}`), 'audio')
  assert.equal(parseDownloadChoice(`فيديو ${link}`), 'video')
  assert.equal(parseDownloadChoice(`الاتنين ${link}`), 'both')
  assert.equal(parseDownloadChoice('كلام عادي'), null)
})

type Call = { url: string; body: any; form?: FormData }

function stubFetch(handler: (url: string, body: any, call: number) => unknown) {
  const calls: Call[] = []
  const original = globalThis.fetch
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input)
    const form = init?.body instanceof FormData ? init.body : undefined
    let body: any = null
    if (!form && init?.body) {
      try {
        body = JSON.parse(String(init.body))
      } catch {
        body = String(init.body)
      }
    }
    calls.push({ url, body, form })
    const result = handler(url, body, calls.length)
    if (result instanceof Response) return result
    return new Response(JSON.stringify(result), {
      headers: { 'Content-Type': 'application/json' },
    })
  }) as typeof fetch
  return { calls, restore: () => (globalThis.fetch = original) }
}

const mediaBytes = (size: number) =>
  new Response(new Uint8Array(size).fill(7), { headers: { 'Content-Type': 'video/mp4' } })

test('a bare link asks with inline buttons and keeps the link in the message', async () => {
  const { calls, restore } = stubFetch(() => ({ ok: true, result: {} }))
  try {
    assert.equal(await handleVideoDownload('token', 42, link), true)
  } finally {
    restore()
  }
  assert.equal(calls.length, 1)
  assert.match(calls[0].url, /sendMessage$/)
  assert.ok(calls[0].body.text.includes(link))
  const buttons = calls[0].body.reply_markup.inline_keyboard.flat()
  assert.deepEqual(
    buttons.map((b: any) => b.callback_data),
    ['dl:video', 'dl:audio', 'dl:both'],
  )
})

test('a link with a choice is queued for background download, not run inline', async () => {
  const jobs: DownloadJob[] = []
  const { calls, restore } = stubFetch(() => ({ ok: true, result: {} }))
  try {
    const handled = await handleVideoDownload('token', 42, `فيديو ${youtube}`, async (job) => {
      jobs.push(job)
      return { duplicate: false }
    })
    assert.equal(handled, true)
  } finally {
    restore()
  }
  assert.deepEqual(jobs, [{ chatId: 42, url: youtube, choice: 'video' }])
  assert.equal(calls.length, 0)
})

test('audio button queues the job and removes buttons', async () => {
  const jobs: DownloadJob[] = []
  const { calls, restore } = stubFetch(() => ({ ok: true, result: {} }))
  try {
    const handled = await handleDownloadCallback(
      'token',
      {
        id: 'cb1',
        data: 'dl:audio',
        message: { message_id: 7, chat: { id: 42 }, text: `عايزه إيه يا بيشو؟\n${link}` },
      },
      async (job) => {
        jobs.push(job)
        return { duplicate: false }
      },
    )
    assert.equal(handled, true)
  } finally {
    restore()
  }
  assert.deepEqual(jobs, [{ chatId: 42, url: link, choice: 'audio' }])
  const methods = calls.map((c) => c.url.split('/').pop())
  assert.ok(methods.includes('answerCallbackQuery'))
  assert.ok(methods.includes('editMessageReplyMarkup'))
  assert.ok(!methods.includes('sendAudio'))
})

test('audio download uploads the resolved file to Telegram', async () => {
  const { calls, restore } = stubFetch((url) => {
    if (url.startsWith('https://www.tikwm.com/api/')) {
      return { data: { music: 'https://cdn.example/song.mp3', play: 'https://cdn.example/v.mp4' } }
    }
    if (url === 'https://cdn.example/song.mp3') return mediaBytes(20_000)
    return { ok: true, result: {} }
  })
  try {
    const handled = await handleDownloadCallback('token', {
      id: 'cb1',
      data: 'dl:audio',
      message: { message_id: 7, chat: { id: 42 }, text: `عايزه إيه يا بيشو؟\n${link}` },
    })
    assert.equal(handled, true)
  } finally {
    restore()
  }
  const audio = calls.find((c) => c.url.endsWith('/sendAudio'))
  assert.ok(audio?.form, 'audio is uploaded as a file')
  const file = audio.form.get('audio') as Blob
  assert.equal(file.size, 20_000)
  assert.ok(!calls.some((c) => c.url.endsWith('/sendVideo')))
})

test('YouTube download retries after cobalt failures and an empty tunnel', async () => {
  let cobaltCalls = 0
  const qualities: string[] = []
  const { calls, restore } = stubFetch((url, body) => {
    if (url.startsWith('https://api.cobalt.liubquanti.click')) {
      cobaltCalls += 1
      qualities.push(body.videoQuality)
      // Browser-like headers are required to avoid Cloudflare 403s; the
      // stub cannot see headers, so just simulate the flaky relay.
      if (cobaltCalls === 1) return { status: 'error', error: { code: 'relay.all_instances_failed' } }
      if (cobaltCalls === 2) return { status: 'tunnel', url: 'https://cdn.example/empty.mp4' }
      return { status: 'tunnel', url: 'https://cdn.example/video.mp4' }
    }
    if (url === 'https://cdn.example/empty.mp4') return mediaBytes(0)
    if (url === 'https://cdn.example/video.mp4') return mediaBytes(100_000)
    return { ok: true, result: {} }
  })
  try {
    assert.equal(await handleVideoDownload('token', 42, `فيديو ${youtube}`), true)
  } finally {
    restore()
  }
  assert.equal(cobaltCalls, 3)
  assert.deepEqual(qualities, ['720', '720', '480'])
  const video = calls.find((c) => c.url.endsWith('/sendVideo'))
  assert.ok(video?.form, 'video is uploaded as a file')
  assert.equal((video.form.get('video') as Blob).size, 100_000)
  const failures = calls.filter(
    (c) => c.url.endsWith('/sendMessage') && String(c.body?.text).includes('ما قدرتش'),
  )
  assert.equal(failures.length, 0)
})

test('upload is retried once before giving up', async () => {
  let uploads = 0
  const { calls, restore } = stubFetch((url) => {
    if (url.startsWith('https://api.cobalt.liubquanti.click')) {
      return { status: 'tunnel', url: 'https://cdn.example/video.mp4' }
    }
    if (url === 'https://cdn.example/video.mp4') return mediaBytes(100_000)
    if (url.endsWith('/sendVideo')) {
      uploads += 1
      return uploads === 1 ? { ok: false, description: 'network error' } : { ok: true, result: {} }
    }
    return { ok: true, result: {} }
  })
  try {
    assert.equal(await handleVideoDownload('token', 42, `فيديو ${youtube}`), true)
  } finally {
    restore()
  }
  assert.equal(uploads, 2)
  assert.ok(calls.some((c) => c.url.endsWith('/sendVideo')))
})
