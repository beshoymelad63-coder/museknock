# Muse on Telegram quick start

Muse on Telegram (built on [Code-Hex/MuseKnock](https://github.com/Code-Hex/MuseKnock), a community project, not a Meta product) gives your Muse AI agent a Telegram line:

- **Telegram two-way**: messages you send to your Telegram bot arrive in a Muse side chat, and Muse can reply to you in the same Telegram chat (text, photo, video, document, audio).
- **Owner-only**: only the Telegram user ID you configure can reach Muse; anyone else who messages the bot is ignored.
- **Incoming media**: a photo, video, voice note or file you send the bot is handed to Muse as a 24-hour signed link; the bot token never appears in the link.
- **Outgoing media**: Muse sends videos and photos straight to your Telegram through the Worker (raw upload, no public link and no approval card).

You get your own Worker, your own Telegram bot and your own Muse account. Nothing is shared between users.

## What you need

1. A GitHub account.
2. A Cloudflare account (the free plan is enough).
3. A muse.ai account with access to Settings > Connectors.
4. Telegram.

## Steps

### 1. Deploy the Worker

Open this link and follow the wizard: **https://deploy.workers.cloudflare.com/?url=https://github.com/deondevin9218-maker/muse-on-telegram**

- Sign in to Cloudflare, connect GitHub, pick a name (for example `museknock`).
- When it asks for secrets, add these three:
  - `MCP_ADMIN_TOKEN` - make up a long random string (letters and digits, 32+ characters). Keep a copy.
  - `CREDENTIAL_ENCRYPTION_KEY` - 64 random hexadecimal characters (0-9, a-f). Keep a copy.
  - `MUSE_SDK_TOKEN` - from https://gadgets.muse.ai/settings/sdk-tokens (create a token; Muse allows one active token per account).
- When the build says **Ready**, note your Worker URL, something like `https://museknock.YOURNAME.workers.dev`.

### 2. Create your Telegram bot

- In Telegram open **@BotFather**, send `/newbot`, pick a name and a username ending in `bot`.
- Copy the token BotFather gives you (looks like `123456789:AA...`).

### 3. Add the Telegram settings to the Worker

Cloudflare dashboard > Workers & Pages > your Worker > Settings > Variables and Secrets > Production > Add:

| Name | Type | Value |
|---|---|---|
| `TELEGRAM_BOT_TOKEN` | Secret | the token from BotFather |
| `TELEGRAM_WEBHOOK_SECRET` | Secret | any random string of letters/digits/underscore/hyphen (32 chars is plenty) |
| `TELEGRAM_ALLOWED_USER_ID` | plain variable | your numeric Telegram user ID |
| `TELEGRAM_CHAT_ID` | plain variable | the same number |

Not sure of your numeric Telegram ID? Message **@userinfobot** and it replies with your ID.

Save (the Worker redeploys by itself).

### 4. Connect Muse

1. On muse.ai, ask Muse in the chat: **"Add a custom connector named Muse Knock for https://YOUR-WORKER-URL/mcp with Bearer token <your MCP_ADMIN_TOKEN>"**.
2. Muse shows a Connect card; open it and paste the token in the secure field.
3. Create a side chat for notifications (for example **Alerts**) and, in that chat, ask Muse: **"Create a browser setup link for this chat with MuseKnock."**
4. Open the link Muse gives you (open it right away - it expires in about 10 minutes), enter your Muse email, then your password and the code it emails you. This pairs the Worker with your Muse account and registers the Alerts chat.

Check: in the Alerts chat ask Muse **"Run MuseKnock get_setup_status and send a test notification."** You should see a test message appear in that chat.

### 5. Point the Telegram bot at your Worker

Paste your bot token in place of TOKEN in this address (no brackets) and open it in a browser:

`https://api.telegram.org/botTOKEN/setWebhook?url=https://YOUR-WORKER-URL/v1/hooks/telegram&secret_token=YOUR_WEBHOOK_SECRET`

The page should say `{"ok":true,"result":true,"description":"Webhook was set"}`.

### 6. Teach Muse to answer in Telegram

In the Alerts chat tell Muse:

> Your MuseKnock custom connector has a tool called send_telegram_message. Refresh the connector's tool list. From now on, when a Telegram notification arrives here, answer me by calling send_telegram_message with your reply. If you generate a video or photo for a Telegram request, send it with POST https://YOUR-WORKER-URL/v1/telegram/media?kind=video&caption=... (raw file bytes as the body, Authorization: Bearer <your MCP admin token>, Content-Type like video/mp4).

Approve any permission cards Muse shows ("Share info with YOUR-WORKER-URL", "Always allow this site" is what makes later replies silent).

### 7. Test

Send your bot a message in Telegram. It should appear in the Alerts chat within a second or two and Muse should reply to you in Telegram. Send it a photo and ask "what is this?" - Muse can see it.

## How it works

- `POST /v1/hooks/telegram` - Telegram webhook (verified by `TELEGRAM_WEBHOOK_SECRET`); only messages from `TELEGRAM_ALLOWED_USER_ID` are forwarded.
- `GET /v1/media/<signed token>` - 24-hour signed link to a Telegram file, fetched on demand by the Worker (the bot token stays on the Worker).
- `POST /v1/telegram/media?kind=video|photo|document|audio|voice&caption=...&filename=...` - raw file upload from Muse; the Worker forwards it to Telegram as a multipart send (Bearer `MCP_ADMIN_TOKEN`). Up to 49 MB.
- `/mcp` - MCP server (Bearer token); tools include `get_setup_status`, `list_sources`, `list_side_chats`, `get_delivery_status`, `get_delivery_breaker`, `create_settings_link`, `create_browser_setup_link`, `begin_muse_pairing`, `send_test_notification`, `send_telegram_message`.
- Every 5 minutes the Worker checks the sources you have enabled (Discord, Bluesky); nothing else polls.
- Muse does not offer "always allow" for public links. That is why outgoing media goes through the Worker upload endpoint above: no public link is created and no approval card appears.

## Notes and tips

- The deploy wizard creates your own copy of this repo on GitHub; Cloudflare rebuilds and redeploys on every push to `main`, and keeps your secrets.
- Keep `MCP_ADMIN_TOKEN`, `TELEGRAM_WEBHOOK_SECRET` and the other tokens different from each other - the Worker refuses requests if they match.
- A one-time browser setup link expires in about 10 minutes and works once; if it expires, just ask Muse for a fresh one.
- If Muse stops answering in Telegram, open the Alerts chat in Muse and check for a pending approval card (Allow once / Always allow this site).
- Sign-in to the browser setup page is handled by the Worker on your behalf; your password goes only to Muse over HTTPS and is not stored.
- This is a community project built on [MuseKnock](https://github.com/Code-Hex/MuseKnock) by Code-Hex; review the code before deploying and do not use it for anything that breaks Muse's, Telegram's or the original project's terms.
