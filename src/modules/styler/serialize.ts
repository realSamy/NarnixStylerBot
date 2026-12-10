import type { MessageEntity } from "grammy/types";
import { esc } from "../../core/wizard";
import { StyleFormat } from "../../types/database";

// =============================================================================
// Message text + entities → a rich-message source string.
//
// Official clients convert `**bold**`, `` `code` ``, `~~strike~~`, `||spoiler||`…
// into entities as the user types and *strip the markers*; Ctrl+B and the
// formatting menu do the same. The bot receives the text without them, so
// passing `message.text` through would silently drop all of that. Everything the
// client does not recognise — `# headings`, `- lists`, tables, `==mark==`, HTML —
// arrives untouched and is the user's own markup, which is left exactly as typed.
//
// Entities are re-injected as *inline HTML tags*, not Markdown markers, even in a
// markdown source: a tag cannot be confused with `__` (bold in Rich Markdown,
// italic in Telegram's), and no stray `*` in the user's text can close it. Rich
// Markdown parses Markdown inside inline tags, so the user's own markup still works
// inside them. Measured with `pnpm probe:rich` (the `ser_*` cases); each rule below
// that looks fussy is one a probe case showed to be necessary.
//
// Offsets are UTF-16 code units, which is what Telegram uses and what JS strings
// index by, so plain `slice` is correct here.
// =============================================================================

/**
 * Line-start Markdown block markers that must stay *outside* a re-injected tag:
 * `<b># Title</b>` renders as a paragraph reading "# Title", while `# <b>Title</b>`
 * is a bold heading (probe: `ser_md_bold_heading_*`). Repeats, for nesting like
 * `> - item`.
 */
const BLOCK_PREFIX =
  /^[ \t]*(?:(?:#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+(?:\[[ xX]\][ \t]+)?|\d{1,9}[.)][ \t]+)[ \t]*)*/;

/** Inline styles whose tags are the same in both formats. */
const INLINE_TAGS: Partial<Record<MessageEntity["type"], [string, string]>> = {
  bold: ["<b>", "</b>"],
  italic: ["<i>", "</i>"],
  underline: ["<u>", "</u>"],
  strikethrough: ["<s>", "</s>"],
  spoiler: ["<tg-spoiler>", "</tg-spoiler>"],
};

/** HTML-escapes an attribute value (`esc` covers `&<>`; attributes need `"` too). */
function attr(value: string): string {
  return esc(value).replace(/"/g, "&quot;");
}

/**
 * Builds the source for `InputRichMessage[format]` from a message's text and entities.
 *
 * Plain text between entities is passed through unchanged in both formats — it is
 * the user's own markup. Only `code` and `pre` contents are transformed, because
 * those must arrive literally.
 */
export function toSource(
  text: string,
  entities: readonly MessageEntity[] | undefined,
  format: StyleFormat,
): string {
  // Outer entities first: Telegram guarantees entities nest properly (two entities
  // sharing characters means one contains the other), so offset-ascending with
  // longer-first is exactly a pre-order walk of the nesting tree.
  const sorted = [...(entities ?? [])]
    .filter((e) => e.length > 0 && e.offset >= 0 && e.offset + e.length <= text.length)
    .sort((a, b) => a.offset - b.offset || b.length - a.length);

  return render(text, sorted, 0, text.length, format);
}

function render(
  text: string,
  entities: MessageEntity[],
  from: number,
  to: number,
  format: StyleFormat,
): string {
  let out = "";
  let pos = from;
  let i = 0;

  while (i < entities.length) {
    const entity = entities[i];
    const end = entity.offset + entity.length;

    // Everything after `entity` that starts inside it is its descendant.
    let j = i + 1;
    while (j < entities.length && entities[j].offset < end) j++;
    const children = entities.slice(i + 1, j);

    // A malformed overlap (not containment) would make the slices disagree; skip the
    // entity rather than emit text twice.
    if (entity.offset < pos) {
      i = j;
      continue;
    }

    out += text.slice(pos, entity.offset);
    out += wrap(text, entity, children, format);
    pos = end;
    i = j;
  }

  return out + text.slice(pos, to);
}

function wrap(
  text: string,
  entity: MessageEntity,
  children: MessageEntity[],
  format: StyleFormat,
): string {
  const start = entity.offset;
  const end = start + entity.length;
  const raw = text.slice(start, end);
  const atLineStart = start === 0 || text[start - 1] === "\n";
  const atLineEnd = end === text.length || text[end] === "\n";
  const inner = () => render(text, children, start, end, format);

  const tags = INLINE_TAGS[entity.type];
  if (tags) return wrapInline(tags[0], tags[1], inner(), atLineStart, format);

  switch (entity.type) {
    case "text_link":
      return wrapInline(`<a href="${attr(entity.url)}">`, "</a>", inner(), atLineStart, format);

    case "text_mention":
      return wrapInline(`<a href="tg://user?id=${entity.user.id}">`, "</a>", inner(), atLineStart, format);

    case "custom_emoji":
      return `<tg-emoji emoji-id="${attr(entity.custom_emoji_id)}">${inner()}</tg-emoji>`;

    case "date_time": {
      const fmt = entity.date_time_format ? ` format="${attr(entity.date_time_format)}"` : "";
      return `<tg-time unix="${entity.unix_time}"${fmt}>${inner()}</tg-time>`;
    }

    // Code is literal: children (which Telegram does not allow inside code anyway)
    // are ignored and the raw slice is used.
    case "code":
      return format === "markdown" ? codeSpan(raw) : `<code>${esc(raw)}</code>`;

    case "pre": {
      const language = (entity.language ?? "").replace(/[^\w+#.-]/g, "");
      if (format === "html") {
        return language
          ? `<pre><code class="language-${language}">${esc(raw)}</code></pre>`
          : `<pre>${esc(raw)}</pre>`;
      }
      const block = fencedBlock(raw, language);
      return (atLineStart ? "" : "\n") + block + (atLineEnd ? "" : "\n");
    }

    case "blockquote":
      return format === "html"
        ? `<blockquote>${inner()}</blockquote>`
        : (atLineStart ? "" : "\n") +
            inner()
              .split("\n")
              .map((line) => (line.trim() ? `> ${line}` : ">"))
              .join("\n") +
            (atLineEnd ? "" : "\n");

    case "expandable_blockquote": {
      if (format === "html") return `<blockquote expandable>${inner()}</blockquote>`;
      // A block HTML tag in Markdown: it must start its own line, and Markdown keeps
      // reading it as HTML until a blank line — so the content is one line joined by
      // `<br>` and a blank line follows (probe: `ser_md_expandable`).
      const body = inner().split("\n").join("<br>");
      return (
        (atLineStart ? "" : "\n") +
        `<blockquote expandable>${body}</blockquote>` +
        (end === text.length ? "" : atLineEnd ? "\n" : "\n\n")
      );
    }

    // url, mention, hashtag, cashtag, email, phone_number, bot_command,
    // bank_card_number, ton_address…: Telegram re-detects these from the text.
    default:
      return inner();
  }
}

/**
 * Wraps an inline style around rendered content, line by line.
 *
 *  - Per line, because an inline tag does not survive a blank line in Markdown
 *    (`<b>p1\n\np2</b>` bolds only "p1" — probe: `ser_md_bold_paras`).
 *  - Line-start block markers stay outside the tag (see `BLOCK_PREFIX`).
 *  - Leading/trailing whitespace stays outside too: a line holding nothing but an
 *    open tag would start a Markdown HTML block.
 */
function wrapInline(
  open: string,
  close: string,
  content: string,
  atLineStart: boolean,
  format: StyleFormat,
): string {
  return content
    .split("\n")
    .map((line, index) => {
      if (!line.trim()) return line;

      const lineStart = index > 0 || atLineStart;
      const prefix =
        format === "markdown" && lineStart
          ? (line.match(BLOCK_PREFIX)?.[0] ?? "")
          : (line.match(/^\s*/)?.[0] ?? "");

      const rest = line.slice(prefix.length);
      const trailing = rest.match(/\s*$/)?.[0] ?? "";
      const body = rest.slice(0, rest.length - trailing.length);

      return body ? `${prefix}${open}${body}${close}${trailing}` : line;
    })
    .join("\n");
}

/** A Markdown code span that cannot be closed early by backticks in its content. */
function codeSpan(content: string): string {
  const longestRun = Math.max(0, ...(content.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longestRun + 1);
  // CommonMark strips one space from each side when both are present, so a content
  // that starts or ends with a backtick (or is space-padded itself) needs padding.
  const pad = /^[ `]|[ `]$/.test(content) ? " " : "";
  return `${fence}${pad}${content}${pad}${fence}`;
}

/** A fenced code block whose fence cannot occur inside the content. */
function fencedBlock(content: string, language: string): string {
  // Prefer backticks; switch to tildes when the content has a backtick fence and no
  // tilde one (probe: `ser_md_pre_tilde`). Either way the fence is longer than any
  // run of its character in the content.
  const char = /`{3,}/.test(content) && !/~{3,}/.test(content) ? "~" : "`";
  const runs = content.match(char === "`" ? /`+/g : /~+/g) ?? [];
  const length = Math.max(3, ...runs.map((run) => run.length + 1));
  const fence = char.repeat(length);
  const body = content.endsWith("\n") ? content : content + "\n";
  return `${fence}${language}\n${body}${fence}`;
}

/**
 * Makes every line break the user typed a real line break.
 *
 * In Rich Markdown, as in CommonMark, a single newline inside a paragraph is a *soft*
 * break and renders as a space (probe: `ser_md_bold_lines`). Someone typing in Telegram
 * means Enter as a new line, so each line followed by another non-blank line gets the
 * two-space hard break — which the probe (`brk_*`) showed is harmless where it does not
 * apply: list items, table rows, quote lines, headings, setext underlines.
 *
 * Skipped inside fenced code (the spaces would be content) and `$$` math blocks.
 * Not applied to `.md` files: an editor hard-wraps paragraphs, and those soft breaks
 * are meant to be soft.
 */
export function hardenLineBreaks(markdown: string): string {
  const lines = markdown.split("\n");
  let fence: { char: string; length: number } | null = null;
  let inMath = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (fence) {
      const close = line.match(/^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/);
      if (close && close[1][0] === fence.char && close[1].length >= fence.length) fence = null;
      continue;
    }

    const open = line.match(/^[ \t]{0,3}(`{3,}|~{3,})/);
    if (open) {
      fence = { char: open[1][0], length: open[1].length };
      continue;
    }

    if (/^[ \t]*\$\$/.test(line) && (line.match(/\$\$/g)?.length ?? 0) % 2 === 1) {
      inMath = !inMath;
      continue;
    }
    if (inMath) continue;

    const next = lines[i + 1];
    if (next === undefined || !line.trim() || !next.trim()) continue;
    if (/(?: {2}|\\)$/.test(line)) continue;

    lines[i] = line.replace(/[ \t]*$/, "") + "  ";
  }

  return lines.join("\n");
}
