# Setup

🌐 **English** · [فارسی](setup.fa.md) · [README](../README.md)

Zero to a running bot. Roughly 20 minutes, most of it waiting on Cloudflare and
@BotFather.

Two steps in here are easy to miss and both fail quietly rather than loudly: enabling
inline mode for your bot ([step 2](#2-create-the-bot-in-botfather)), and replacing
the placeholder resource ids in `wrangler.jsonc` ([step 3](#3-create-the-d1-database-and-kv-namespace)).

## Contents

1. [Prerequisites](#1-prerequisites)
2. [Create the bot in @BotFather](#2-create-the-bot-in-botfather)
   - [Inline mode](#inline-mode)
3. [Create the D1 database and KV namespace](#3-create-the-d1-database-and-kv-namespace)
4. [Secrets](#4-secrets)
   - [Locally](#locally)
   - [In production](#in-production)
5. [Apply migrations](#5-apply-migrations)
   - [Verifying that migrations landed](#verifying-that-migrations-landed)
6. [Run it](#6-run-it)
   - [Locally: long polling](#locally-long-polling)
   - [Deploying](#deploying)
7. [The gates](#7-the-gates)
   - [Not a gate: the rich-message probe](#not-a-gate-the-rich-message-probe)

## 1. Prerequisites

- **Node.js 22 or newer.** Wrangler 4 declares `engines: { node: ">=22.0.0" }`. There
  is no `engines` field in this repo's `package.json` pinning it, so nothing will stop
  you on an older Node — it will just fail somewhere less obvious.
- **pnpm.** This project is pnpm-only: `pnpm-lock.yaml` (lockfile format 9.0) and
  `pnpm-workspace.yaml`, which is where the build allowlist for `esbuild`/`workerd`
  lives. `package-lock.json` is gitignored on purpose — a second lockfile installs a
  different tree. Install with `npm i -g pnpm` or `corepack enable pnpm`.
- **A Cloudflare account.** The free plan is enough: Workers, D1, KV and 5 Cron
  Triggers are all included.
- **A Telegram account**, for @BotFather and for being the bot's owner.

```bash
pnpm install
npx wrangler login
```

`wrangler login` opens a browser and stores an OAuth token for your machine. You only
need it for the `--remote` and `deploy` steps; everything local works without it.

## 2. Create the bot in @BotFather

Talk to [@BotFather](https://t.me/BotFather):

1. `/newbot`, then follow the prompts for a display name and a username. It replies
   with a token that looks like `123456789:AAxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx`. That
   is your `BOT_TOKEN`. Treat it as a password — anyone holding it fully controls the
   bot.
2. **Enable inline mode.** The Styler's Share button does not work without it — see
   [Inline mode](#inline-mode) below.
3. **Set the command list** (optional, but it is how group members discover `/rich`).
   `/setcommands`, pick the bot, and send:

   ```text
   rich - Turn Markdown or HTML into a rich message
   language - Change language
   start - Main menu
   ```

   Group privacy mode can stay **on**: the bot only needs commands in groups, and
   Telegram delivers those — including the message a `/rich` replies to — with privacy
   mode enabled.

### Inline mode

Sharing a styled message works through inline mode: the Share button opens a chat with
`@yourbot <id>` already typed, and the bot answers that inline query with the rich
message. With inline mode off, Telegram never sends the query — the chat opens, the
text is typed, and nothing appears above the input field. Nothing errors anywhere.

Enable it with `/setinline` in [@BotFather](https://t.me/BotFather): pick the bot, then
send the placeholder text shown after the bot's name in the input field (for example
`Search your styled messages…`). Since Bot API 10.5 the bot can also do this itself,
with `setMySettings` and the parameters `supports_inline_queries` and
`inline_query_placeholder`.

Verify it with `getMe`:

```bash
curl -s "https://api.telegram.org/bot<YOUR_TOKEN>/getMe"
```

You are looking for `"supports_inline_queries": true`.

Inline *feedback* (`/setinlinefeedback`, or `setMySettings` with
`inline_feedback_share_denominator`) is a separate, optional setting. It only matters
if you want `chosen_inline_result` updates, e.g. to count shares.

## 3. Create the D1 database and KV namespace

```bash
npx wrangler d1 create my-styler-db --binding DB
npx wrangler kv namespace create SESSION_KV --binding SESSION_KV
```

The database name (`my-styler-db`) is yours to choose. The binding names are not: the
code refers to `DB` and `SESSION_KV` through `src/types/index.d.ts`, and
`wrangler.jsonc` already has one entry for each, holding a placeholder id.

With `--binding`, wrangler writes the result into the config itself, without asking.
It looks for an entry with the same `binding`:

- **Found:** that entry gets the new `database_name` / `database_id` (or `id`). Its
  other fields, such as `migrations_dir`, are kept.
- **Not found:** a *new* entry is appended, and the placeholder entry stays as it was.
  The bot keeps reading the placeholder, and `wrangler deploy` fails on it.

Without the flag, wrangler asks the same thing interactively:

| Prompt | Answer |
| --- | --- |
| Would you like Wrangler to add it on your behalf? | Yes |
| What binding name would you like to use? | `DB` for the database. The default is the database name made into an identifier (`my_styler_db`), which appends a second entry. For KV the default is the namespace name, so `SESSION_KV` is already right. |
| For local dev, do you want to connect to the remote resource instead of a local resource? | No. `pnpm poll` and the smoke test write to the database. |

If you answer No to the first question, wrangler prints the snippet instead. Copy the
id into the matching entry by hand:

| Field in `wrangler.jsonc` | Placeholder to replace | Comes from |
| --- | --- | --- |
| `d1_databases[0].database_id` | `REPLACE_WITH_YOUR_D1_DATABASE_ID` | `wrangler d1 create` |
| `kv_namespaces[0].id` | `REPLACE_WITH_YOUR_KV_NAMESPACE_ID` | `wrangler kv namespace create` |

Afterwards, `wrangler.jsonc` should have exactly one `d1_databases` entry (`DB`) and
one `kv_namespaces` entry (`SESSION_KV`), both with real ids. Writing to the file also
re-indents it. That is cosmetic.

The `db:*` scripts in `package.json` pass the binding (`DB`) to wrangler, not the
database name, so they keep working whatever you call the database.

Also set `name` at the top of `wrangler.jsonc`: it is the Worker's name, and becomes
part of its `*.workers.dev` hostname.

There is deliberately **no `vars` block** in `wrangler.jsonc`. The owner id and channel
lock are configuration specific to one operator, and `vars` is plaintext in a file that
belongs in source control — see the comment in the file itself.

## 4. Secrets

The names are documented in `.dev.vars.example`. Required:

| Name | What it is |
| --- | --- |
| `BOT_TOKEN` | The token @BotFather gave you. |
| `OWNER` | Your numeric Telegram user id, as a string. Super-admin (always an admin, regardless of the `admins` table). |

Optional — each one's absence disables a feature rather than breaking the bot:

| Name | What it is |
| --- | --- |
| `CHANNEL_LOCK` | Channel users must join before the bot answers them. A `@username` or numeric id. Leave empty to disable the gate entirely. |
| `CHANNEL_LOCK_LINK` | The invite link shown on the "join first" screen. |
| `WEBHOOK_SECRET` | Shared secret for the webhook: updates whose `X-Telegram-Bot-Api-Secret-Token` header does not match are rejected before any handler runs. See [step 6](#6-run-it). |
| `LOCAL_PROXY` | SOCKS proxy for reaching Telegram from a network that blocks it. Read only by `src/poll.ts`; never set this in production. |

If you do not know your own user id, message [@userinfobot](https://t.me/userinfobot),
or start your bot and read the id out of `wrangler tail`.

### Locally

```bash
cp .dev.vars.example .dev.vars
```

Then fill in the real values. **`.dev.vars` is gitignored and must never be committed
— it holds a live bot token.** The `.gitignore` covers `.dev.vars` and `.dev.vars.*`
while keeping `.dev.vars.example` tracked, so the template stays in the repo and your
secrets do not. If you ever do commit a token, rotate it immediately with `/token` in
@BotFather; a token in git history is compromised even after you delete the file.

Both `wrangler dev` and `getPlatformProxy()` (used by `src/poll.ts` and by
`scripts/smoke.wizards.ts`) read `.dev.vars` automatically.

### In production

Worker secrets, one at a time:

```bash
npx wrangler secret put BOT_TOKEN
npx wrangler secret put OWNER
npx wrangler secret put CHANNEL_LOCK        # only if you want the gate
npx wrangler secret put CHANNEL_LOCK_LINK
```

Each prompts for the value and does not echo it.

A forgotten secret does not throw. `assertEnv` in `src/core/env.ts` logs the exact
missing names at the top of every invocation — `console.error` for required ones,
`console.warn` for optional — and lets the bot keep serving. That is deliberate: a bot
with a broken channel lock is better than one that 500s on every update. The
consequence is that you have to look. Run `npx wrangler tail` after your first deploy
and read the first few lines.

Bindings (`DB`, `SESSION_KV`) are not checked there, because a missing binding is an
error in Cloudflare's own config and fails loudly on first use.

## 5. Apply migrations

```bash
pnpm db:migrate          # local (.wrangler/state — no Cloudflare credentials needed)
pnpm db:migrate:remote   # the real D1
```

`migrations/` currently holds six files:

- `0001_baseline.sql` — users, admins, conversations, broadcasts, plus two support-ticket
  tables inherited from the template, and their indexes.
- `0002_ticket_message_backlog.sql` and `0003_user_message_style.sql` — template
  history: columns for the ticket tables and a per-user rich/plain preference.
- `0004_broadcast_lease.sql` — adds `lease_until` to `broadcasts`, so two overlapping
  cron invocations cannot deliver the same batch twice. The claim is a conditional
  UPDATE; see `claimBatch` in `src/core/db/repositories/broadcasts.ts`.
- `0005_remove_tickets.sql` — drops everything `0001`–`0003` created for tickets: this
  bot has no ticket module. The earlier files stay as they are rather than being edited,
  per the convention below, so a fresh database and an old one end up identical.
- `0006_styles.sql` — the Styler's `styles` table: one row per converted message that
  has a Share button, keyed by the id the button carries. No foreign key to `users`: a
  group member who used `/rich` may never have started the bot, and a `users` row would
  put them in the broadcast audience.

Conventions, spelled out at the top of `0001`: never edit an applied migration — add a
new numbered file. `wrangler d1 migrations apply` records which files it has run, so
changing a recorded one leaves your local and remote schemas silently divergent.

### Verifying that migrations landed

`wrangler d1 migrations list` is **not** a reliable status check. It prints
`No migrations to apply!` both when everything really is applied *and* when the
migrations bookkeeping table is broken — the two states you most need to tell apart
look identical.

Query the schema instead. The tables:

```bash
npx wrangler d1 execute DB --local \
  --command "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
```

Expect `admins`, `broadcasts`, `conversations`, `styles` and `users` (plus wrangler's own
`d1_migrations`, and `_cf_*` internals). A `tickets` or `ticket_messages` row means
`0005` has not run; no `styles` row means `0006` has not.

`0004` and `0005` change columns, which the query above cannot see. Ask for them by name:

```bash
npx wrangler d1 execute DB --local \
  --command "SELECT 'broadcasts' AS tbl, name FROM pragma_table_info('broadcasts') WHERE name = 'lease_until' UNION ALL SELECT 'users', name FROM pragma_table_info('users') WHERE name IN ('simple_messages_at','style_hint_at')"
```

Exactly one row back — `broadcasts | lease_until` — means all applied. Any `users` row
means `0005` is still pending. Swap `--local` for `--remote` to check production.

## 6. Run it

### Locally: long polling

```bash
pnpm poll        # or pnpm poll:watch to restart on changes under src/
```

This is the normal development loop. `src/poll.ts` pulls your local D1 and KV bindings
through `getPlatformProxy()` and runs the real bot — same middleware, same modules — in
long polling mode. No public URL, no tunnel, no webhook. It starts with
`drop_pending_updates: true`, so messages sent while it was down are discarded rather
than replayed at you.

Do not run `pnpm poll` and a deployed webhook against the same bot token at once.
Telegram delivers each update to one of them, so half your messages will vanish into
the other.

`pnpm dev` runs `wrangler dev` instead, which serves the actual Worker. Useful for
testing the Worker runtime itself, but Telegram cannot reach `localhost` — you need a
public URL and a webhook for it to receive anything.

### Deploying

```bash
pnpm deploy
```

Wrangler prints the deployed URL (`https://<name>.<subdomain>.workers.dev`). Visit it
in a browser: a `GET` returns `Narnix Bot Worker Online`, which is a quick check that
the Worker is up before you point Telegram at it.

Then register the webhook:

```bash
curl -s "https://api.telegram.org/bot<YOUR_TOKEN>/setWebhook?url=https://<name>.<subdomain>.workers.dev"
```

Check it took:

```bash
curl -s "https://api.telegram.org/bot<YOUR_TOKEN>/getWebhookInfo"
```

`pending_update_count` climbing along with a `last_error_message` means Telegram is
reaching the Worker but the Worker is failing; `npx wrangler tail` will show why.

The endpoint as shipped still degrades gracefully rather than breaking: with
`WEBHOOK_SECRET` unset it accepts any POST, and the URL — not secret; it is your
`workers.dev` hostname — is the only thing keeping strangers from injecting updates.
Set a `secret_token` on `setWebhook` and the same value as the `WEBHOOK_SECRET`
secret (`wrangler secret put WEBHOOK_SECRET`), and grammY rejects everything else
with a 401 before any handler runs:

```bash
curl -s "https://api.telegram.org/bot<YOUR_TOKEN>/setWebhook?url=https://<name>.<subdomain>.workers.dev&secret_token=<YOUR_SECRET>"
```

Cron Triggers are registered by `wrangler deploy` from the `triggers.crons` array. One
expression ships: `* * * * *`, which drains the broadcast queue and is a no-op when
nothing is queued. To exercise it locally, `wrangler dev --test-scheduled` and hit
`/__scheduled`.

## 7. The gates

```bash
pnpm typecheck       # tsc --noEmit
pnpm check:i18n      # locale audit
pnpm check:layer     # data-layer audit
pnpm test            # vitest unit tests
pnpm smoke:wizards   # drives every wizard against local D1
```

These five are what CI runs (`.github/workflows/ci.yml`). Run them before pushing.

- **`pnpm typecheck`** covers `src/**` only. Note that translation keys are typed, so a
  mistyped `ctx._("...")` key is a compile error here rather than a raw key appearing
  in someone's chat.
- **`pnpm check:i18n`** fails on keys used in code but missing from `fa.json`, and on
  keys in `en.json` with no `fa.json` counterpart. It also *reports*, without failing,
  keys missing from `en.json`, unused keys, and Persian string literals still inline in
  `src/`. Those three are debt reports, not build breakers.
- **`pnpm check:layer`** fails if SQL is prepared anywhere outside the data layer —
  `src/core/db/` for shared tables, a module's own `repo.ts` for the tables it owns.
  If it fails on your new handler, that query belongs in a repository function; see
  [step 3 of the module guide](adding-a-module.md#3-the-modules-data-handlers).
- **`pnpm test`** runs the vitest suite: query construction against a recording D1
  stub, plus the wizard/i18n helpers. Needs no credentials, no migrations, no network.
- **`pnpm smoke:wizards`** needs the local database migrated first (`pnpm db:migrate`) —
  it reads and writes real tables in `.wrangler/state`. It does not need `.dev.vars`,
  real credentials, or network access: every Bot API call is answered by a stub and it
  overrides `OWNER` with its own synthetic id. It cleans up the rows it creates.

If `smoke:wizards` fails with an error about a missing table, that is the migration step
you skipped.

### Not a gate: the rich-message probe

```bash
pnpm probe:rich              # or --only=<id fragment>, --clean, --delay=<ms>
```

`scripts/probe.rich.ts` sends a corpus of valid, broken and over-limit rich messages to
the `OWNER` chat with your real `BOT_TOKEN`, and prints what Telegram refused (with its
error description) or how it parsed what it accepted. It exists because the reference
documents rich-message syntax and limits but not what a refusal looks like. It needs
`.dev.vars`, talks to the real Bot API, and leaves around 45 silent messages in your chat
unless you pass `--clean` — which is why it is not in CI. Results also land in
`.wrangler/probe-rich.json`.
