# Muse on Telegram

**Talk to your Muse AI agent from Telegram — text, photos and video, both ways.**

Muse on Telegram is a small Cloudflare Worker (plus a one-click deploy) that puts your muse.ai agent behind your own Telegram bot. You write to the bot from your phone; Muse reads it in a side chat of your muse.ai account and answers you in the same Telegram chat. She can send you finished videos and photos there too. Only you can reach her through the bot.

Built on **[MuseKnock](https://github.com/Code-Hex/MuseKnock)** by **[Code-Hex](https://github.com/Code-Hex)** — all the webhook plumbing and the Muse Gadget device layer that make this possible come from that project. This repository is a fork of it with Telegram features added on top (see [What this adds](#what-this-adds)).

## Features

- **Two-way Telegram**: your messages reach Muse; her replies come back to you in the same Telegram chat.
- **Photos, videos, voice notes, files** — in and out. Send her a photo and ask what it is; ask for a video and get the video in Telegram.
- **Owner-only**: messages from anyone but your Telegram user ID are ignored.
- **No public links**: incoming media is handed to Muse through a short-lived signed link served by your own Worker; outgoing media is uploaded straight from Muse to your Worker and forwarded to Telegram, so no one else can download your files and no "allow this public link?" prompt appears.
- **No leftovers**: one cron a few minutes, no accounts, no database to manage, your own Cloudflare account and your own muse.ai account.

## Quick start

Full step-by-step instructions are in **[QUICKSTART.md](QUICKSTART.md)**. In short:

1. Click **Deploy to Cloudflare** and follow the wizard: <https://deploy.workers.cloudflare.com/?url=https://github.com/deondevin9218-maker/muse-on-telegram>
2. Create a bot with **@BotFather** in Telegram and copy its token.
3. In Cloudflare add 2 secrets (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`) and 2 variables (`TELEGRAM_ALLOWED_USER_ID`, `TELEGRAM_CHAT_ID` = your numeric Telegram ID from @userinfobot).
4. Ask Muse to add a custom connector for `https://YOUR-WORKER/mcp` with your `MCP_ADMIN_TOKEN`, then open the browser setup link she gives you in a side chat named **Alerts**.
5. Open Telegram's `setWebhook` link once (in QUICKSTART.md) and tell Muse to refresh her tools and answer via `send_telegram_message`.
6. Message your bot. Done.

## What this adds

On top of MuseKnock's webhook-to-side-chat core:

| Feature | Where |
|---|---|
| Owner-only Telegram sender check | `src/providers/telegram.ts` (`TELEGRAM_ALLOWED_USER_ID`) |
| Signed 24-hour media link for incoming Telegram media | `src/media.ts`, `GET /v1/media/:token` |
| `send_telegram_message` MCP tool (text, photo/video by URL) | `src/mcp.ts` |
| Direct upload endpoint for Muse media: `POST /v1/telegram/media` | `src/telegram-media.ts` |

## How it works

- `POST /v1/hooks/telegram` — Telegram webhook (verified by `TELEGRAM_WEBHOOK_SECRET`); only messages from `TELEGRAM_ALLOWED_USER_ID` are forwarded to Muse.
- `GET /v1/media/<signed token>` — 24-hour signed link to a Telegram file; the Worker fetches it from Telegram on demand and never reveals the bot token.
- `POST /v1/telegram/media?kind=video|photo|document|audio|voice&caption=...&filename=...` — Muse uploads raw file bytes with `Authorization: Bearer <MCP_ADMIN_TOKEN>`; the Worker forwards it to Telegram as a multipart send (up to 49 MB).
- `/mcp` — MCP server (Bearer token) with setup and delivery tools plus `send_telegram_message`.

## Requirements and costs

- A Cloudflare account (free plan is enough for personal use).
- A muse.ai account (Free plan works; Muse needs to offer Copse Settings > Connectors for custom connectors).
- A Telegram account and a bot you create with @BotFather.

## Credits and license

- Original project: **[MuseKnock](https://github.com/Code-Hex/MuseKnock)** by [Code-Hex](https://github.com/Code-Hex) — the webhook receiver, Durable Object queue, Muse Gadget pairing, browser setup flow, and MCP server. Its original README translations are kept here as `README.ja.md` and `README.zh-CN.md`; see the upstream repository for the full original documentation and license terms.
- This fork is an independent community project and is not affiliated with Meta or Telegram. Use it in line with Muse's and Telegram's terms.
