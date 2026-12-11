/**
 * Rich-message probe — what Telegram actually accepts, refuses, and renders.
 *
 * The Bot API reference documents rich-message *syntax* and *limits* exhaustively and
 * says nothing about what a refusal looks like: no error strings, no word on whether a
 * description carries a position, no statement that Markdown mode is lenient where HTML
 * mode is strict. The Styler module's error handling and its Markdown-by-default choice
 * both rest on those answers, so this script asks Telegram directly.
 *
 * It sends a fixed corpus to the OWNER's private chat with `sendRichMessage` and prints,
 * per case, either the refusal (`error_code` + `description`) or a compact rendering of
 * the blocks Telegram parsed the input into — `bold⟨x⟩` means `x` came back bold, so an
 * unclosed `**` that renders literally is visible without opening Telegram at all.
 * A few cases go through `savePreparedInlineMessage` instead, as the closest thing to
 * the inline path (`InputRichMessageContent`) that does not need a live inline query.
 *
 * NOT part of CI and not a gate: it talks to the real Bot API with your real token and
 * puts ~45 silent messages in your own chat. Run it by hand:
 *
 *   pnpm probe:rich                  # whole corpus
 *   pnpm probe:rich --only=html_     # cases whose id contains "html_"
 *   pnpm probe:rich --clean          # delete the accepted messages afterwards
 *   pnpm probe:rich --delay=1500     # ms between calls (default 1100)
 *
 * Reads BOT_TOKEN, OWNER and LOCAL_PROXY from `.dev.vars` (via `getPlatformProxy`, the
 * same way `src/poll.ts` does). The owner must have started the bot. Full results,
 * including every parsed message as JSON, are written to `.wrangler/probe-rich.json`
 * (gitignored).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { getPlatformProxy } from "wrangler";
import { Api, GrammyError, HttpError } from "grammy";
import type { InlineQueryResult, InputRichMessage } from "grammy/types";
import { SocksProxyAgent } from "socks-proxy-agent";

// -----------------------------------------------------------------------------
// The corpus
// -----------------------------------------------------------------------------

type Via = "send" | "inline";

interface Case {
  id: string;
  /** What the case is meant to find out. */
  question: string;
  message: InputRichMessage;
  via?: Via;
}

const md = (markdown: string): InputRichMessage => ({ markdown });
const html = (h: string): InputRichMessage => ({ html: h });

const paragraphs = (n: number) => Array.from({ length: n }, (_, i) => `p${i + 1}`).join("\n\n");
const table = (cols: number) =>
  [
    "| " + Array.from({ length: cols }, (_, i) => `c${i + 1}`).join(" | ") + " |",
    "|" + "---|".repeat(cols),
    "| " + Array.from({ length: cols }, () => "x").join(" | ") + " |",
  ].join("\n");

/** Persian prose with spaces, cut to exactly `n` UTF-16 units. */
const persian = (n: number) => "سلام دنیا این یک متن آزمایشی است ".repeat(Math.ceil(n / 30)).slice(0, n);

/** `n` paragraphs of `each` Persian characters, separated by blank lines. */
const persianParagraphs = (n: number, each: number) =>
  Array.from({ length: n }, () => persian(each).trim()).join("\n\n");

/** A public image that certainly exists, for the media cases. */
const IMAGE = "https://telegram.org/img/t_logo.png";

const CASES: Case[] = [
  // --- Controls: if these fail, nothing below means anything.
  { id: "ctl_md", question: "baseline markdown renders", message: md("# Title\n\n**bold** _italic_ ~~strike~~ ==mark== ||spoiler|| `code`\n\n- one\n- two") },
  { id: "ctl_html", question: "baseline html renders", message: html("<h1>Title</h1><p><b>bold</b> <i>italic</i> <mark>mark</mark></p><ul><li>one</li></ul>") },
  { id: "ctl_blocks", question: "baseline blocks render", message: { blocks: [{ type: "paragraph", text: "plain <b>not a tag</b> **not bold**" }] } },

  // --- Markdown leniency: does broken Markdown 400, or render literally?
  { id: "md_unclosed_bold", question: "unclosed ** — error or literal?", message: md("Hello **world") },
  { id: "md_unclosed_code", question: "unclosed backtick", message: md("Hello `world") },
  { id: "md_unclosed_fence", question: "unclosed ``` fence", message: md("```js\nconst a = 1;") },
  { id: "md_star_math", question: "stray * in arithmetic — silently italic?", message: md("Price: 5*3 = 15 and 2*4 = 8") },
  { id: "md_snake_case", question: "underscores inside words", message: md("snake_case_name and __init__ and file_name.py") },
  { id: "md_lt_gt", question: "bare < and > in markdown", message: md("a < b > c, and 3 <5") },
  { id: "md_amp", question: "bare & and unknown entity in markdown", message: md("AT&T &foo; &copy; &amp;") },
  { id: "md_bad_latex", question: "broken LaTeX inline", message: md("Formula: $\\frac{1$ end") },
  { id: "md_dollars", question: "two prices on one line — accidental $math$?", message: md("It costs $5 or $10 today") },

  // --- HTML inside Markdown: superset, or partial?
  { id: "md_html_doc", question: "a whole HTML document sent as markdown", message: md("<h1>Title</h1><p>Para with <b>bold</b></p><ul><li>one</li></ul>") },
  { id: "md_div", question: "unsupported block tag in markdown", message: md("<div>inside div</div>\n\n**bold after**") },
  { id: "md_span", question: "unsupported inline tag in markdown", message: md("a <span>span</span> b") },
  { id: "md_unknown_tag", question: "made-up tag in markdown", message: md("a <foo>bar</foo> b") },
  { id: "md_misnested_html", question: "mis-nested inline HTML in markdown", message: md("<b><i>x</b></i> after") },
  { id: "md_unclosed_html", question: "unclosed inline HTML in markdown", message: md("<b>never closed\n\nnext paragraph") },

  // --- Escaping in Markdown: which characters can a backslash neutralise?
  { id: "md_esc_core", question: "backslash escapes for CommonMark punctuation", message: md("\\*not italic\\* \\_not italic\\_ \\`not code\\` \\# not heading") },
  { id: "md_esc_ext", question: "backslash escapes for Telegram's extensions", message: md("\\=\\=not mark\\=\\= \\|\\|not spoiler\\|\\| \\$not math\\$ \\~\\~not strike\\~\\~") },
  { id: "md_esc_html", question: "escaping a tag in markdown", message: md("\\<b>not bold\\</b> and &lt;b&gt;also not&lt;/b&gt;") },
  { id: "md_esc_linestart", question: "escaping line-start markers", message: md("\\- not a list\n\n1\\. not a list\n\n\\> not a quote\n\n\\| not | a table |") },
  { id: "md_esc_autodetect", question: "can auto-detected entities be escaped?", message: md("\\#nottag \\@notmention \\/notcommand") },

  // --- HTML strictness: which mistakes 400?
  { id: "html_unclosed_b", question: "unclosed <b>", message: html("<b>bold") },
  { id: "html_div", question: "unsupported block tag", message: html("<div>x</div>") },
  { id: "html_span", question: "unsupported inline tag", message: html("a <span>x</span> b") },
  { id: "html_misnested", question: "mis-nested tags", message: html("<b><i>x</b></i>") },
  { id: "html_bare_lt", question: "bare <", message: html("a < b") },
  { id: "html_bare_amp", question: "bare &", message: html("AT&T") },
  { id: "html_bad_entity", question: "unsupported named entity", message: html("&copy; &foo;") },
  { id: "html_markdown_text", question: "markdown syntax inside html mode", message: html("**not bold** # not heading") },
  { id: "html_late_error", question: "does the description carry a byte offset?", message: html("<p>ok</p>".repeat(20) + "<b>unclosed") },
  { id: "html_late_error_fa", question: "offset in bytes or characters? (Persian = 2 bytes/char)", message: html("<p>سلام</p>".repeat(20) + "<b>unclosed") },

  // --- Limits: exact boundaries and what crossing them says.
  { id: "lim_len_ok", question: "32 768 ASCII chars — accepted?", message: md("a".repeat(32768)) },
  { id: "lim_len_over", question: "32 769 ASCII chars", message: md("a".repeat(32769)) },
  { id: "lim_len_fa", question: "32 768 Persian chars (65 536 bytes) — chars or bytes?", message: md("س".repeat(32768)) },
  // Silent truncation: 32 768 unbroken Persian chars were *accepted* but came back as
  // 17 498. These find where, and whether it is per paragraph or per message.
  { id: "len_fa_words_32k", question: "32 768 chars of Persian prose (with spaces)", message: md(persian(32768)) },
  { id: "len_fa_words_17k", question: "17 000 chars of Persian prose", message: md(persian(17000)) },
  { id: "len_fa_words_18k", question: "18 000 chars of Persian prose", message: md(persian(18000)) },
  { id: "len_fa_paras_4x8k", question: "4 paragraphs × 8 000 Persian chars", message: md(persianParagraphs(4, 8000)) },
  { id: "len_fa_unbroken_16k", question: "16 000 unbroken Persian chars", message: md("س".repeat(16000)) },
  { id: "len_fa_unbroken_20k", question: "20 000 unbroken Persian chars", message: md("س".repeat(20000)) },
  { id: "len_ascii_unbroken_32k", question: "32 768 unbroken ASCII — control for the above", message: md("a".repeat(32768)) },
  { id: "len_mixed_words_32k", question: "32 768 chars, half Persian half English words", message: md(("hello world " + "سلام دنیا ").repeat(1600).slice(0, 32768)) },
  // Code points or UTF-16 units? 16 385 emoji = 16 385 code points but 32 770 units.
  { id: "len_emoji_16384", question: "16 384 emoji (32 768 UTF-16 units)", message: md("😀".repeat(16384)) },
  { id: "len_emoji_16385", question: "16 385 emoji (32 770 UTF-16 units)", message: md("😀".repeat(16385)) },
  { id: "lim_blocks_ok", question: "500 paragraphs", message: md(paragraphs(500)) },
  { id: "lim_blocks_over", question: "501 paragraphs", message: md(paragraphs(501)) },
  { id: "lim_nest_ok", question: "16 nested quotes", message: md("> ".repeat(16) + "deep") },
  { id: "lim_nest_over", question: "17 nested quotes", message: md("> ".repeat(17) + "deep") },
  { id: "lim_cols_ok", question: "20-column table", message: md(table(20)) },
  { id: "lim_cols_over", question: "21-column table", message: md(table(21)) },

  // --- Media: fetch failures, and whether file ids come back (Styler phase 2).
  { id: "media_ok", question: "real image by URL — and is a file_id returned?", message: md(`![](${IMAGE} "caption")`) },
  { id: "media_unreachable", question: "unresolvable host", message: md("![](https://nonexistent.invalid/x.jpg)") },
  { id: "media_not_image", question: "URL that returns an HTML page", message: md("![](https://telegram.org/)") },
  { id: "media_http_html", question: "image via <img> in html mode", message: html(`<img src="${IMAGE}"/>`) },

  // --- Buttons authored inside content (10.3).
  { id: "btn_url", question: "url button in content", message: html('<p>x <tg-button type="url" url="https://t.me">open</tg-button></p>') },
  { id: "btn_callback", question: "callback button in content", message: html('<p>x <tg-button type="callback_data" data="probe">tap</tg-button></p>') },
  { id: "btn_callback_nodata", question: "callback button without data", message: html('<p>x <tg-button type="callback_data">tap</tg-button></p>') },

  // --- Serializer strategy: how re-injected client formatting behaves (Styler §3.1).
  { id: "ser_html_newlines", question: "html mode: are raw newlines kept?", message: html("line1\nline2\n\npara2") },
  { id: "ser_md_bold_heading_out", question: "tag outside the heading marker", message: md("# <b>Title</b>\n\ntext") },
  { id: "ser_md_bold_heading_in", question: "tag wrapping the heading marker", message: md("<b># Title</b>\n\ntext") },
  { id: "ser_md_bold_lines", question: "inline tag across a single newline", message: md("<b>line1\nline2</b> end") },
  { id: "ser_md_bold_paras", question: "inline tag across a blank line", message: md("<b>p1\n\np2</b> end") },
  { id: "ser_md_bold_list", question: "tag outside list markers", message: md("- <b>one</b>\n- <b>two</b>") },
  { id: "ser_md_nested_md", question: "markdown inside an inline tag", message: md("<b>`code` and *it*</b>") },
  { id: "ser_md_code_newline", question: "backtick span across a newline", message: md("`a\nb` end") },
  { id: "ser_md_code_ticks", question: "double-backtick span containing a backtick", message: md("`` a`b `` end") },
  { id: "ser_md_link_amp", question: "<a href> with & and _ inside markdown", message: md('<a href="https://t.me/a_b?x=1&amp;y=2">link</a>') },
  { id: "ser_md_mention", question: "tg://user mention via <a> in markdown", message: md('<a href="tg://user?id=777000">telegram</a>') },
  { id: "ser_md_emoji", question: "<tg-emoji> in markdown", message: md('<tg-emoji emoji-id="5368324170671202286">👍</tg-emoji> ok') },
  { id: "ser_md_time", question: "<tg-time> in markdown", message: md('<tg-time unix="1647531900" format="wDT">x</tg-time>') },
  { id: "ser_md_quote_tag", question: "inline tag inside > quote lines", message: md("> <b>quoted bold</b>\n> line2") },
  { id: "ser_md_expandable", question: "<blockquote expandable> with <br> in markdown", message: md("before\n\n<blockquote expandable>line1<br>line2<br><b>line3</b></blockquote>\n\nafter") },
  { id: "ser_md_pre_tilde", question: "~~~ fence containing ```", message: md("~~~js\nconst s = '```';\n~~~") },

  // --- Line breaks: a single "\n" is a soft break (rendered as a space) in markdown.
  { id: "brk_spaces", question: "hard break: two trailing spaces", message: md("a  \nb") },
  { id: "brk_backslash", question: "hard break: trailing backslash", message: md("a\\\nb") },
  { id: "brk_br", question: "hard break: inline <br>", message: md("a<br>b") },
  { id: "brk_quote", question: "two-space breaks inside a > quote", message: md("> a  \n> b") },
  { id: "brk_table", question: "two-space breaks on table rows", message: md("| a | b |  \n|---|---|  \n| 1 | 2 |  ") },
  { id: "brk_list", question: "two-space breaks on list items + lazy line", message: md("- a  \n- b  \ncontinued") },
  { id: "brk_setext", question: "two-space break before a setext underline", message: md("Title  \n===") },
  { id: "brk_heading_after", question: "paragraph line, then a # heading", message: md("intro  \n# Heading  \nbody") },
  { id: "brk_html_br", question: "html mode: <br>", message: html("a<br>b<br/>c") },

  // --- The inline path, via savePreparedInlineMessage.
  { id: "inl_plain", via: "inline", question: "inline control — plain markdown accepted?", message: md("**inline** works") },
  { id: "inl_http_media", via: "inline", question: "external media in InputRichMessageContent", message: md(`text\n\n![](${IMAGE})`) },
  { id: "inl_unclosed_html", via: "inline", question: "is content parsed at save time?", message: html("<b>never closed") },
];

// -----------------------------------------------------------------------------
// Rendering what came back
// -----------------------------------------------------------------------------

/** `bold⟨x⟩` for formatted runs, plain text as-is. Works on any RichText shape. */
function richText(value: unknown): string {
  if (value == null) return "";
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(richText).join("");
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const inner = richText(obj.text ?? obj.texts ?? "");
    return typeof obj.type === "string" ? `${obj.type}⟨${inner}⟩` : inner;
  }
  return String(value);
}

/** One line per top-level block: `type(text)`, children nested, media flagged. */
function summarizeBlocks(blocks: unknown[], depth = 0): string[] {
  const lines: string[] = [];
  for (const raw of blocks) {
    if (!raw || typeof raw !== "object") continue;
    const block = raw as Record<string, unknown>;
    const text = richText(block.text ?? block.caption ?? "");
    const hasFile = JSON.stringify(block).includes('"file_id"');
    lines.push(
      "  ".repeat(depth) +
        String(block.type) +
        (text ? `(${clip(text, 100)})` : "") +
        (hasFile ? " [file_id ✓]" : ""),
    );
    for (const [key, child] of Object.entries(block)) {
      if (key === "text" || key === "caption" || !Array.isArray(child)) continue;
      const nested = child.filter((c) => c && typeof c === "object" && "type" in c);
      if (nested.length) lines.push(...summarizeBlocks(nested, depth + 1));
    }
  }
  return lines;
}

/** Characters of visible text Telegram sent back, in code points — truncation shows here. */
function returnedChars(value: unknown): number {
  if (value == null) return 0;
  if (typeof value === "string") return [...value].length;
  if (Array.isArray(value)) return value.reduce((n: number, v) => n + returnedChars(v), 0);
  if (typeof value === "object") {
    let n = 0;
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      if (key === "text" || key === "expression" || key === "blocks" || key === "items") n += returnedChars(v);
    }
    return n;
  }
  return 0;
}

/** Characters of visible text that went in, for markdown/html sources made of plain prose. */
function sentChars(message: InputRichMessage): number | null {
  const source = message.markdown ?? message.html;
  if (source === undefined || /[<>*_`#|$=~\[\]]/.test(source)) return null; // markup changes the count
  return [...source.replace(/\n\n+/g, "")].length;
}

function clip(s: string, max: number): string {
  const flat = s.replace(/\s+/g, " ");
  return flat.length > max ? flat.slice(0, max) + `… (+${flat.length - max})` : flat;
}

// -----------------------------------------------------------------------------
// Runner
// -----------------------------------------------------------------------------

interface Outcome {
  id: string;
  question: string;
  via: Via;
  ok: boolean;
  error_code?: number;
  description?: string;
  message_id?: number;
  summary?: string[];
  /** Visible characters in / back, when the input is plain prose. Unequal = truncated. */
  chars?: { sent: number; returned: number };
  raw?: unknown;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function arg(name: string): string | undefined {
  const hit = process.argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return undefined;
  return hit.includes("=") ? hit.slice(hit.indexOf("=") + 1) : "";
}

async function attempt(api: Api, owner: number, c: Case): Promise<Outcome> {
  const via = c.via ?? "send";
  const base = { id: c.id, question: c.question, via };

  for (let tries = 0; ; tries++) {
    try {
      if (via === "inline") {
        const result = {
          type: "article",
          id: c.id,
          title: c.id,
          input_message_content: { rich_message: c.message },
        } as InlineQueryResult;
        const prepared = await api.savePreparedInlineMessage(owner, result, { allow_user_chats: true });
        return { ...base, ok: true, summary: [`prepared ${prepared.id}`], raw: prepared };
      }

      const sent = await api.sendRichMessage(owner, c.message, { disable_notification: true });
      const blocks = (sent.rich_message?.blocks ?? []) as unknown[];
      const sentCount = sentChars(c.message);
      return {
        ...base,
        ok: true,
        message_id: sent.message_id,
        summary: summarizeBlocks(blocks),
        ...(sentCount !== null && sentCount >= 1000
          ? { chars: { sent: sentCount, returned: returnedChars(blocks) } }
          : {}),
        raw: sent.rich_message,
      };
    } catch (err) {
      if (err instanceof GrammyError && err.error_code === 429 && tries < 3) {
        const wait = (err.parameters.retry_after ?? 5) + 1;
        console.log(`   … 429, waiting ${wait}s`);
        await sleep(wait * 1000);
        continue;
      }
      if (err instanceof GrammyError) {
        return { ...base, ok: false, error_code: err.error_code, description: err.description };
      }
      if (err instanceof HttpError) {
        return { ...base, ok: false, description: `network: ${String(err.error)}` };
      }
      return { ...base, ok: false, description: `unexpected: ${String(err)}` };
    }
  }
}

async function main() {
  const { env, dispose } = await getPlatformProxy();
  try {
    const token = env.BOT_TOKEN as string | undefined;
    const owner = Number(env.OWNER);
    if (!token || !Number.isSafeInteger(owner) || owner <= 0) {
      throw new Error("BOT_TOKEN and a numeric OWNER are required in .dev.vars");
    }

    const proxy = env.LOCAL_PROXY as string | undefined;
    const api = new Api(
      token,
      proxy ? { baseFetchConfig: { agent: new SocksProxyAgent(proxy) } } : undefined,
    );

    const only = arg("only");
    const delay = Number(arg("delay") ?? 1100);
    const cases = only ? CASES.filter((c) => c.id.includes(only)) : CASES;

    const me = await api.getMe();
    console.log(`probe: @${me.username} → owner ${owner}, ${cases.length} cases, ${delay}ms apart\n`);

    // Plain text, no parse_mode: a marker that cannot itself fail to parse.
    await api.sendMessage(owner, `🔬 rich-message probe: ${cases.length} cases follow`, {
      disable_notification: true,
    });

    const outcomes: Outcome[] = [];
    for (const c of cases) {
      await sleep(delay);
      const o = await attempt(api, owner, c);
      outcomes.push(o);

      const mark = o.ok ? "✅" : "❌";
      console.log(`${mark} ${o.id.padEnd(20)} ${o.question}`);
      if (o.chars) {
        const cut = o.chars.returned < o.chars.sent;
        console.log(
          `     ${cut ? "⚠️  TRUNCATED" : "chars"}: sent ${o.chars.sent}, returned ${o.chars.returned}` +
            (cut ? ` (lost ${o.chars.sent - o.chars.returned})` : ""),
        );
      }
      if (o.ok) for (const line of (o.summary ?? []).slice(0, 8)) console.log(`     ${line}`);
      if (o.ok && (o.summary?.length ?? 0) > 8) console.log(`     … ${o.summary!.length - 8} more blocks`);
      if (!o.ok) console.log(`     ${o.error_code ?? "—"} ${o.description}`);
    }

    if (arg("clean") !== undefined) {
      for (const o of outcomes) {
        if (!o.message_id) continue;
        await api.deleteMessage(owner, o.message_id).catch(() => undefined);
        await sleep(200);
      }
      console.log("\ncleaned up accepted messages");
    }

    mkdirSync(".wrangler", { recursive: true });
    writeFileSync(".wrangler/probe-rich.json", JSON.stringify(outcomes, null, 2));

    const refused = outcomes.filter((o) => !o.ok);
    console.log(
      `\n${outcomes.length - refused.length} accepted, ${refused.length} refused — full results in .wrangler/probe-rich.json`,
    );
  } finally {
    await dispose();
  }
}

main().catch((err) => {
  console.error("probe failed:", err);
  process.exit(1);
});
