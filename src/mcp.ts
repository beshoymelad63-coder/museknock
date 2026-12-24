import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { sideChatId } from './muse-device.ts'
import type { Inbox } from './inbox.ts'
import type { WorkerEnv } from './webhook.ts'

export type McpRole = 'read' | 'admin' | 'recovery'

type DeliveryControls = Pick<
  DurableObjectStub<Inbox>,
  | 'status'
  | 'breakerStatus'
  | 'rearmBreaker'
  | 'sources'
  | 'listSideChats'
  | 'getSetupStatus'
  | 'beginPairing'
  | 'createBrowserSetupLink'
  | 'createSettingsLink'
  | 'sendTestNotification'
  | 'queueTelegramDownload'
  | 'downloadStatus'
>

const readOnly = { readOnlyHint: true, openWorldHint: false }
const changeRule = { readOnlyHint: false, idempotentHint: true, openWorldHint: false }

function result(data: object): CallToolResult {
  return { structuredContent: { ...data }, content: [{ type: 'text', text: JSON.stringify(data) }] }
}

function failure(text: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text }] }
}

export async function handleMcp(
  request: Request,
  inbox: DeliveryControls,
  role: McpRole,
  env?: WorkerEnv['Bindings'],
): Promise<Response> {
  // Bearer token already verified by caller; Muse egress adds a foreign Origin.
  if (request.method !== 'POST') {
    return new Response(null, { status: 405, headers: { Allow: 'POST' } })
  }

  const server = new McpServer({ name: 'museknock', version: '0.1.0' })
  server.registerTool(
    'get_setup_status',
    {
      description:
        'Check local webhook readiness, including device credentials, encrypted storage, the active destination and circuit breaker configuration. Use get_delivery_breaker to inspect remaining delivery attempts. This check makes no request to Muse.',
      annotations: readOnly,
    },
    async () => result(await inbox.getSetupStatus()),
  )

  server.registerTool(
    'list_sources',
    {
      description:
        'List webhook sources, their pause settings, and allowed event types. An empty list of types allows all types.',
      annotations: readOnly,
    },
    async () => result({ sources: await inbox.sources() }),
  )

  server.registerTool(
    'list_side_chats',
    {
      description:
        'List side chats registered with this Worker, their session IDs and the active webhook destination.',
      annotations: readOnly,
    },
    async () => result(await inbox.listSideChats()),
  )

  server.registerTool(
    'get_delivery_status',
    {
      description:
        'Look up a webhook delivery by its receipt ID. Sent means Muse acknowledged the chat post.',
      inputSchema: { id: z.uuid() },
      annotations: readOnly,
    },
    async ({ id }) => {
      const delivery = await inbox.status(id.toLowerCase())
      if (!delivery) return failure('No delivery found for this receipt ID.')
      return result(delivery)
    },
  )

  server.registerTool(
    'get_delivery_breaker',
    {
      description: 'Read the global delivery budget and the attempts used by each source.',
      annotations: readOnly,
    },
    async () => result(await inbox.breakerStatus()),
  )

  if (role === 'recovery') {
    server.registerTool(
      'rearm_delivery_breaker',
      {
        description:
          'When a source or the global budget reaches its limit, fix the loop and wait for in-flight sends to finish. Use the current generation to reset all delivery budgets.',
        inputSchema: { expectedGeneration: z.number().int().positive() },
        annotations: changeRule,
      },
      async ({ expectedGeneration }) => {
        const outcome = await inbox.rearmBreaker(expectedGeneration)
        return { ...result(outcome), isError: !outcome.ok }
      },
    )
  }

  if (role === 'admin') {
    server.registerTool(
      'create_settings_link',
      {
        description: 'Issue a ten-minute, one-use link to manage side chats, source pauses and event filters in a browser. Show the link only to the account owner. The user must open the link and submit changes on the page; this tool does not change settings.',
        annotations: { readOnlyHint: false, openWorldHint: false },
      },
      async () => {
        const issued = await inbox.createSettingsLink()
        return result({
          url: new URL('/v1/setup/settings/' + issued.token, request.url).toString(),
          expiresAt: new Date(issued.expiresAt).toISOString(),
        })
      },
    )

    server.registerTool(
      'create_browser_setup_link',
      {
        description: 'Issue a one-use, ten-minute browser link to authorize this Worker as a Muse Gadget. Pass the session ID of the side chat where the user requested setup. Muse does not send the chat ID in MCP request metadata; include it as sessionId. Successful setup registers that chat and sends a completion notification there. If the ID is unknown, ask the user for the side chat URL. The Worker must have MUSE_SDK_TOKEN configured. A paired Worker must be reset before another link can be issued. Show the link only to the account owner.',
        inputSchema: { sessionId: z.string().regex(sideChatId).describe('Session ID of the requesting Muse side chat.') },
        annotations: { readOnlyHint: false, openWorldHint: false },
      },
      async ({ sessionId }) => {
        const issued = await inbox.createBrowserSetupLink(sessionId)
        if (issued.state !== 'issued') return failure(
          issued.state === 'missing_sdk_token' ? 'Set MUSE_SDK_TOKEN in the Worker secrets.' :
          issued.state === 'configured' ? 'This Worker is already paired. Reset the setup before requesting another browser link.' :
          'Browser setup is unavailable. Check the Worker credential encryption key and pairing settings.',
        )
        return result({
          url: new URL('/v1/setup/browser/' + issued.token, request.url).toString(),
          expiresAt: new Date(issued.expiresAt).toISOString(),
          nodeId: issued.nodeId,
          sessionId,
        })
      },
    )

    server.registerTool(
      'begin_muse_pairing',
      {
        description: 'Get setup instructions or the existing pairing and its last verification result. Set replace only when the operator requests reauthorization. Takes no credentials.',
        inputSchema: { replace: z.boolean().optional() },
        annotations: readOnly,
      },
      async ({ replace }) => {
        const pairing = await inbox.beginPairing(replace)
        if (pairing.state === 'managed_by_secrets') return {
          ...failure('Correct the three Muse bootstrap secrets in Cloudflare, or remove all three together before replacing this stored pairing.'),
          structuredContent: { state: pairing.state },
        }
        if (pairing.state === 'unavailable') return failure('Check the Worker encryption key and Muse credential configuration.')
        if (pairing.state === 'configured') return result(pairing)
        return result({
          ...pairing,
          instructions: [
            'On a Bluetooth-enabled Mac with Node.js and uv, open the MuseKnock repository in Finder and double-click Pair MuseKnock.command.',
            pairing.replaces ? 'Select Replace existing pairing on the local page.' : 'Select Start pairing on the local page after entering the credentials.',
            'For the terminal alternative, install dependencies with npm ci first.',
            pairing.replaces ? 'Run npm run pair -- --replace.' : 'Run npm run pair.',
            'Enter the Worker URL, admin token and Gadget SDK token in the local pairing interface.',
            'On your phone, use a Bluetooth LE tool to write the one-time code shown on the Mac.',
            'When the Mac confirms the phone, disconnect the tool and select the printed gadget name in the Muse app on that phone.',
            'Then ask Muse for a settings link and register your existing side chat in the browser.',
          ].join(' '),
        })
      },
    )

    server.registerTool(
      'send_test_notification',
      {
        description:
          'When the user asks for a test, queue a fixed test notification to the active side chat. Use get_delivery_status with the returned receipt ID to check delivery.',
        inputSchema: {
          requestId: z
            .uuid()
            .describe('Generate a UUID for each new test and reuse it when retrying that test.'),
        },
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
        },
      },
      async ({ requestId }) => {
        const receipt = await inbox.sendTestNotification(requestId)
        if ('invalidBreaker' in receipt) return failure('Correct CIRCUIT_BREAKER and retry with the same request ID.')
        if ('credentialStorageUnavailable' in receipt)
          return failure('Check CREDENTIAL_ENCRYPTION_KEY and saved credentials in the Worker deployment.')
        if ('missingDevice' in receipt)
          return failure('Configure valid Muse device credentials in the Worker secrets first.')
        if ('noDestination' in receipt)
          return failure('Register a destination side chat on the settings page first, using an existing side chat ID.')
        if ('limited' in receipt)
          return failure(
            'Test notification rate limit reached. Retry in 60 seconds with the same request ID.',
          )
        return result(receipt)
      },
    )

    server.registerTool(
      'send_telegram_message',
      {
        description:
          'Send a Telegram message from the bot to the configured owner chat. Give text for a plain message, and/or photo_url, video_url or audio_url (direct public HTTPS file links) with an optional caption. Use this to answer the owner in Telegram after a Telegram notification arrives in a side chat.',
        inputSchema: {
          text: z.string().min(1).max(4000).optional().describe('Plain text message, or the caption when a photo, video or audio is sent.'),
          photo_url: z.string().url().optional().describe('Direct HTTPS URL of a photo to send.'),
          video_url: z.string().url().optional().describe('Direct HTTPS URL of a video to send.'),
          audio_url: z.string().url().optional().describe('Direct HTTPS URL of an audio file to send.'),
        },
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: true,
        },
      },
      async ({ text, photo_url, video_url, audio_url }) => {
        const token = env?.TELEGRAM_BOT_TOKEN
        const chat = (env?.TELEGRAM_CHAT_ID ?? env?.TELEGRAM_ALLOWED_USER_ID ?? '').split(',')[0]?.trim()
        if (!token) return failure('Set TELEGRAM_BOT_TOKEN in the Worker secrets.')
        if (!chat) return failure('Set TELEGRAM_CHAT_ID or TELEGRAM_ALLOWED_USER_ID in the Worker secrets.')
        if (!text && !photo_url && !video_url && !audio_url) return failure('Give text, photo_url, video_url or audio_url.')
        const method = audio_url ? 'sendAudio' : video_url ? 'sendVideo' : photo_url ? 'sendPhoto' : 'sendMessage'
        const payload: Record<string, unknown> = { chat_id: chat }
        if (audio_url) payload.audio = audio_url
        if (video_url) payload.video = video_url
        if (photo_url) payload.photo = photo_url
        if (text) {
          if (video_url || photo_url || audio_url) payload.caption = text.slice(0, 1024)
          else payload.text = text
        }
        const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        })
        const body = (await response.json().catch(() => null)) as
          | { ok?: boolean; result?: { message_id?: number }; description?: string }
          | null
        if (!response.ok || !body?.ok) {
          return failure(`Telegram refused the ${method}: ${body?.description ?? 'HTTP ' + response.status}`)
        }
        return result({ sent: true, kind: method, message_id: body.result?.message_id ?? null })
      },
    )

    server.registerTool(
      'setup_telegram_webhook',
      {
        description:
          'Register this Worker as the Telegram bot webhook using the bot token and webhook secret already stored in Worker secrets. Takes no credentials and returns only whether Telegram accepted it. Use once after configuring Telegram secrets so the owner never has to paste the bot token into a URL.',
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
        },
      },
      async () => {
        const token = env?.TELEGRAM_BOT_TOKEN
        const secret = env?.TELEGRAM_WEBHOOK_SECRET
        if (!token) return failure('Set TELEGRAM_BOT_TOKEN in the Worker secrets.')
        if (!secret) return failure('Set TELEGRAM_WEBHOOK_SECRET in the Worker secrets.')
        const webhookUrl = new URL('/v1/hooks/telegram', request.url).toString()
        const response = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            url: webhookUrl,
            secret_token: secret,
            allowed_updates: [
              'message',
              'edited_message',
              'channel_post',
              'edited_channel_post',
              'callback_query',
            ],
          }),
        })
        const body = (await response.json().catch(() => null)) as
          | { ok?: boolean; description?: string }
          | null
        if (!response.ok || !body?.ok) {
          return failure(`Telegram refused setWebhook: ${body?.description ?? 'HTTP ' + response.status}`)
        }
        return result({ ok: true, webhook: 'set' })
      },
    )

    server.registerTool(
      'telegram_diagnostics',
      {
        description:
          'Report which bot the stored token belongs to (username/id from getMe), the registered webhook URL, pending update count and last webhook error from getWebhookInfo, plus the configured chat/allowed IDs. Returns no token or secret.',
        annotations: { readOnlyHint: true, openWorldHint: true },
      },
      async () => {
        const token = env?.TELEGRAM_BOT_TOKEN
        if (!token) return failure('Set TELEGRAM_BOT_TOKEN in the Worker secrets.')
        const [meRes, hookRes] = await Promise.all([
          fetch(`https://api.telegram.org/bot${token}/getMe`),
          fetch(`https://api.telegram.org/bot${token}/getWebhookInfo`),
        ])
        const me = (await meRes.json().catch(() => null)) as
          | { ok?: boolean; result?: { id?: number; username?: string; first_name?: string }; description?: string }
          | null
        const hook = (await hookRes.json().catch(() => null)) as
          | {
              ok?: boolean
              result?: {
                url?: string
                pending_update_count?: number
                last_error_date?: number
                last_error_message?: string
                allowed_updates?: string[]
              }
              description?: string
            }
          | null
        return result({
          bot: me?.ok
            ? { id: me.result?.id ?? null, username: me.result?.username ?? null, name: me.result?.first_name ?? null }
            : { error: me?.description ?? 'HTTP ' + meRes.status },
          webhook: hook?.ok
            ? {
                url: hook.result?.url ?? null,
                pending: hook.result?.pending_update_count ?? null,
                lastError: hook.result?.last_error_message ?? null,
                lastErrorDate: hook.result?.last_error_date
                  ? new Date(hook.result.last_error_date * 1000).toISOString()
                  : null,
                allowedUpdates: hook.result?.allowed_updates ?? null,
              }
            : { error: hook?.description ?? 'HTTP ' + hookRes.status },
          configuredChatId: (env?.TELEGRAM_CHAT_ID ?? '').split(',')[0]?.trim() || null,
          configuredAllowedUserId: (env?.TELEGRAM_ALLOWED_USER_ID ?? '').split(',')[0]?.trim() || null,
          downloads: await inbox.downloadStatus(),
        })
      },
    )
  }

  server.registerTool(
    'telegram_download_test',
    {
      description:
        'Queue a video/audio download job exactly like a Telegram link message, sending the result to the configured owner chat. Use to verify the downloader end to end.',
      inputSchema: {
        url: z.string().url(),
        choice: z.enum(['video', 'audio', 'both']).default('video'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    async ({ url, choice }) => {
      const chatId = Number((env?.TELEGRAM_CHAT_ID ?? '').split(',')[0]?.trim())
      if (!chatId) return failure('Set TELEGRAM_CHAT_ID in the Worker secrets.')
      const queued = await inbox.queueTelegramDownload({
        id: `test:${Date.now()}`, chatId, url, choice,
      })
      return result({ queued: true, duplicate: queued.duplicate })
    },
  )

  server.registerTool(
    'telegram_resolve_test',
    {
      description: 'One cobalt resolve call from inside the Worker for a URL; returns HTTP status and cobalt status/error code only, never the download URL.',
      inputSchema: { url: z.string().url(), base: z.string().url().default('https://api.cobalt.liubquanti.click') },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ url, base }) => {
      try {
        const r = await fetch(`${base.replace(/\/+$/, '')}/`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json', Accept: 'application/json',
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          },
          body: JSON.stringify({ url, videoQuality: '480' }),
          signal: AbortSignal.timeout(45_000),
        })
        const text = await r.text()
        let j: any = null
        try { j = JSON.parse(text) } catch {}
        return result({
          http: r.status, status: j?.status ?? null,
          error: j?.error?.code ?? null, hasUrl: Boolean(j?.url),
          bodyStart: j ? null : text.slice(0, 160),
        })
      } catch (e) {
        return result({ http: null, error: e instanceof Error ? e.message : String(e) })
      }
    },
  )

  const transport = new WebStandardStreamableHTTPServerTransport({
    enableJsonResponse: true,
    maxRequestBodySize: 32 * 1024,
  })
  await server.connect(transport)
  try {
    return await transport.handleRequest(request)
  } finally {
    await server.close()
  }
}
