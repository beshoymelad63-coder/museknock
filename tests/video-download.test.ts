import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  extractVideoUrl,
  handleDownloadCallback,
  handleVideoDownload,
  parseDownloadChoice,
} from '../src/video-download.ts'

const link = 'https://www.tiktok.com/@someone/video/1234567890'

test('download choice parsing', () => {
  assert.equal(extractVideoUrl(`شوف ده ${link}`), link)
  assert.equal(parseDownloadChoice(link), null)
  assert.equal(parseDownloadChoice(`صوت بس ${link}`), 'audio')
  assert.equal(parseDownloadChoice(`mp3 ${link}`), 'audio')
  assert.equal(parseDownloadChoice(`فيديو ${link}`), 'video')
  assert.equal(parseDownloadChoice(`الاتنين ${link}`), 'both')
  assert.equal(parseDownloadChoice('كلام عادي'), null)
})

function stubFetch(handler: (url: string, body: any) => unknown) {
  const calls: { url: string; body: any }[] = []
  const original = globalThis.fetch
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input)
    const body = init?.body ? JSON.parse(String(init.body)) : null
    calls.push({ url, body })
    return new Response(JSON.stringify(handler(url, body)), {
      headers: { 'Content-Type': 'application/json' },
    })
  }) as typeof fetch
  return { calls, restore: () => (globalThis.fetch = original) }
}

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

test('audio button resolves TikTok music and sends audio, removing buttons', async () => {
  const { calls, restore } = stubFetch((url) => {
    if (url.startsWith('https://www.tikwm.com/api/')) {
      return { data: { music: 'https://cdn.example/song.mp3', play: 'https://cdn.example/v.mp4' } }
    }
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
  const methods = calls.map((c) => c.url.split('/').pop())
  assert.ok(methods.includes('answerCallbackQuery'))
  assert.ok(methods.includes('editMessageReplyMarkup'))
  const audio = calls.find((c) => c.url.endsWith('/sendAudio'))
  assert.equal(audio?.body.audio, 'https://cdn.example/song.mp3')
  assert.ok(!methods.includes('sendVideo'))
})
