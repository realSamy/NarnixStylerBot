# Narnix Styler Bot

Write in Markdown or HTML, get back a Telegram **rich message**: real headings,
tables, lists, quotes, code blocks and formulas, then share it to any chat.

**Try it: [@NarnixRichBot](https://t.me/NarnixRichBot)**

Rich messages are a paid feature when you send them from your own account. Bots can
send them freely. This bot sends them for you: you write the text, it posts the rich
version, and its Share button lets you drop it into any chat through inline mode.

## How to use it

**In the bot's private chat**, send any text, or a `.md` / `.txt` file. The bot
replies with the rich version. No commands needed.

**In a group**, add the bot, then:

- reply to a message (or a file) with `/rich`, or
- write `/rich` followed by your text: `/rich # Meeting notes …`

You can also quote part of a message and reply with `/rich` to convert just that
part. In forum groups the result lands in the same topic.

**To share**, tap **📤 Share** under a result, pick a chat, and tap the article that
shows up. Only you see your own article: if someone else taps your Share button, or
types the same thing, they get an invitation to the bot instead.

**HTML** works as is in most cases, because rich Markdown accepts raw HTML. To
convert a message strictly as HTML, reply to it with `/rich html`.

## What you can write

Standard Markdown (GitHub flavour) and Telegram's additions:

```markdown
# Heading
**bold**, *italic*, ~~strike~~, ==highlight==, ||spoiler||, `code`
- lists and 1. numbered lists
> quotes
| tables | with | columns |
$E = mc^2$ inline math, and $$ blocks $$
```

Formatting you apply in Telegram itself (bold, italic, links, custom emoji, quotes,
code) is kept as well, so you can mix both.

A few things behave differently from what you might expect:

- **Line breaks.** In Markdown a single line break normally becomes a space. Text you
  type in Telegram and `.txt` files keep your line breaks anyway. `.md` files follow
  the standard rule: leave an empty line between paragraphs.
- **HTML mode** ignores line breaks entirely, as HTML does. Use `<br>`.
- **Typos don't fail.** Telegram never refuses a message for broken syntax. It shows
  what it could not parse as plain text. If something looks off, check for a stray
  `*` or `_`: `__init__` turns bold, and `2*3 and 4*5` turns italic. Put a `\` in
  front of a symbol to keep it literal.

## Limits

| | |
|---|---|
| Length | 32,768 characters. Telegram also caps the size, which works out to about **17,000 characters for Persian** text (and emoji-heavy text). |
| Files | `.md` and `.txt`, saved as UTF-8 |
| Structure | at most 500 blocks (paragraphs, list items, table rows…), 16 levels of nesting, 20 table columns |
| Buttons | `<tg-button>` link, copy, and inline buttons work. `callback_data` buttons are refused: pressing one would trigger this bot. |
| Images by URL | sent fine, but the result gets no Share button yet |

When something doesn't fit, the bot tells you which limit it hit. In groups only you
see that message.

## What the bot stores

- For every result with a Share button, the text you sent, so the Share button can
  re-send it. Only the **latest 100 per person** are kept; older ones are deleted
  automatically.
- For people who open the bot's private chat: their Telegram id, name, username and
  chosen language.

Results can't be edited or deleted through the bot. To fix one, edit your text and
convert it again, which makes a new message.

## Running your own

It runs on Cloudflare Workers (free plan is enough), with D1 for storage and KV for
sessions. You need Node 20+, pnpm, and a Cloudflare account.

```bash
pnpm install
cp .dev.vars.example .dev.vars   # BOT_TOKEN from @BotFather, your Telegram id as OWNER
pnpm db:migrate                  # local database
pnpm poll                        # run the bot locally, no public URL needed
```

Then in [@BotFather](https://t.me/BotFather):

- `/setinline`: **required**. Without inline mode the Share button opens the chat
  and nothing appears.
- `/setcommands`: optional, but it's how group members find `/rich`:
  ```text
  rich - Turn Markdown or HTML into a rich message
  language - Change language
  start - Main menu
  ```

Group privacy mode can stay on. The bot only reacts to commands in groups.

To deploy, create the D1 database and KV namespace, put their ids in
`wrangler.jsonc` (and the database name in the `db:*` scripts in `package.json`), and
then:

```bash
npx wrangler d1 migrations apply <your-db-name> --remote
npx wrangler deploy
npx wrangler secret put BOT_TOKEN
npx wrangler secret put OWNER
npx wrangler secret put WEBHOOK_SECRET
```

and point Telegram at the Worker with `setWebhook`, passing the same
`WEBHOOK_SECRET` as `secret_token`. [docs/setup.md](docs/setup.md) walks through every
step, including how to check each one worked.

As the owner you also get an admin panel (`/admin`): user lookup, adding admins, and
broadcasts to everyone who has started the bot.

## Under the hood

```text
src/
  modules/styler/   the converter: source picking, serializer, limits, inline sharing
  modules/          start · language · admin
  core/             bot assembly, module registry, wizards, the data layer
  jobs/             the cron-driven broadcast drain
  locales/          fa.json (source of truth) + en.json
migrations/         D1 schema, applied in order
scripts/            checks, the wizard smoke test, and the rich-message probe
```

How a message becomes a rich message:

1. **Pick the source:** the message, the replied message, a quote, or a file.
2. **Rebuild the markup.** Telegram strips `**`, `` ` `` and friends from what you
   type and sends them as separate formatting data. The bot puts that formatting back
   as inline tags, so `**bold**` typed in Telegram survives.
3. **Check limits** before sending, including the byte cap. Telegram cuts off longer
   text without saying so, so the bot refuses it instead.
4. **Send** with `sendRichMessage`, and store the source under a random 12-character
   id that the Share button carries.
5. **Answer inline queries** for that id. Only the owner gets the article back.

Several of these rules come from measuring the real API rather than from the docs.
`pnpm probe:rich` sends a set of test messages to the owner's chat and reports how
Telegram parsed or refused each one.

Checks run in CI:

```bash
pnpm typecheck
pnpm check:i18n      # locale files agree, no hard-coded Persian strings
pnpm check:layer     # SQL only in the data layer
pnpm test
pnpm smoke:wizards   # needs `pnpm db:migrate` first
```

Built on [Narnix](https://github.com/realSamy/narnix), a template for Telegram bots
on Cloudflare Workers. [docs/adding-a-module.md](docs/adding-a-module.md) shows how
to add a feature of your own.

## License

MIT. See [LICENSE](LICENSE).
