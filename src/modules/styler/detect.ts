// =============================================================================
// Pure checks on a finished source string: size limits, direction, title, and the
// content this bot refuses to send. No I/O — everything here is unit-tested.
// =============================================================================

/**
 * Telegram refuses a rich message over this many characters, counted in **code
 * points** (`RICH_MESSAGE_TEXT_TOO_LONG`; 16 385 emoji = 32 770 UTF-16 units was
 * accepted — probe: `len_emoji_*`).
 */
export const MAX_CODE_POINTS = 32_768;

/**
 * Telegram *silently truncates* rich-message text past about 35 000 UTF-8 bytes:
 * the message is accepted with its tail missing. Every probed case — Persian, emoji,
 * mixed, multi-paragraph — came back at 34 993–34 996 bytes. A source under this cap
 * cannot render to more visible text than that (markup only shrinks when rendered),
 * so checking the source is enough; the margin covers the measured spread.
 *
 * For Persian (2 bytes per letter) this, not `MAX_CODE_POINTS`, is the real limit:
 * about 17 000 characters.
 */
export const MAX_UTF8_BYTES = 34_900;

export interface SourceSize {
  codePoints: number;
  bytes: number;
}

export function measure(source: string): SourceSize {
  let codePoints = 0;
  for (const _ of source) codePoints++;
  return { codePoints, bytes: new TextEncoder().encode(source).length };
}

export type SizeProblem =
  | { kind: "chars"; count: number; max: number }
  | { kind: "bytes"; count: number; max: number };

/** The first limit the source breaks, or null. Characters first: that one is the familiar unit. */
export function sizeProblem(source: string): SizeProblem | null {
  const { codePoints, bytes } = measure(source);
  if (codePoints > MAX_CODE_POINTS) return { kind: "chars", count: codePoints, max: MAX_CODE_POINTS };
  if (bytes > MAX_UTF8_BYTES) return { kind: "bytes", count: bytes, max: MAX_UTF8_BYTES };
  return null;
}

/**
 * Whether the source contains an inline button that would call **this bot**.
 *
 * Rich content may carry `<tg-button type="callback_data" data="…">`, and Telegram
 * renders it as a working button (probe: `btn_callback`). Pressing it sends a callback
 * query to whoever sent the message — this bot — with data the *author* chose. Data
 * like `user_language` or `action_cancel` would run the bot's own handlers against its
 * own output: in a group, or in a stranger's chat via inline sharing. Such sources are
 * refused. Rich Markdown passes raw HTML through, so one pattern covers both formats.
 * `url`, `copy_text`, and the inline-switch button types never call the bot and are fine.
 */
export function hasCallbackButton(source: string): boolean {
  return /<tg-button\b[^>]*\btype\s*=\s*["']?\s*callback_data\b/i.test(source);
}

/**
 * Whether the source embeds media by http(s) URL.
 *
 * Such media renders when the bot sends the message, but `InputRichMessageContent`
 * only accepts "previously uploaded files", so sharing it inline is expected to fail.
 * Items with external media get no Share button until that is tested end to end.
 * `![](tg://emoji?id=…)` is a custom emoji, not media, and does not count.
 */
export function hasExternalMedia(source: string): boolean {
  return (
    /!\[[^\]]*\]\(\s*<?https?:/i.test(source) ||
    /<(?:img|video|audio|tg-document)\b[^>]*\bsrc\s*=\s*["']?\s*https?:/i.test(source)
  );
}

/** Hebrew, Arabic (Persian included), Syriac, Thaana, N'Ko and their presentation forms. */
const RTL = /[֐-ࣿיִ-﷿ﹰ-﻿]/u;
const LETTER = /\p{L}/u;

/**
 * Whether the message should be laid out right-to-left: its first strong-direction
 * letter is from an RTL script.
 *
 * Markup is stripped first — the `b` in `<b>` and the `https` in a link would
 * otherwise decide every Persian message is left-to-right.
 */
export function isRtl(source: string): boolean {
  const visible = source
    .replace(/<[^>]*>/g, " ")
    .replace(/\]\([^)]*\)/g, "]")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/&[a-z]+;/gi, " ");

  for (const char of visible) {
    if (RTL.test(char)) return true;
    if (LETTER.test(char)) return false;
  }
  return false;
}

const NAMED_ENTITIES: Record<string, string> = {
  lt: "<", gt: ">", amp: "&", quot: '"', apos: "'", nbsp: " ",
  hellip: "…", mdash: "—", ndash: "–", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”",
};

/** Title used when no line has any visible text. */
export const FALLBACK_TITLE = "📝";

/**
 * The inline article's title: the first line with visible text, markup removed,
 * at most `max` code points.
 */
export function titleOf(source: string, max = 64): string {
  for (const raw of source.split("\n")) {
    if (/^\s*(?:`{3,}|~{3,})/.test(raw)) continue; // fence lines

    const line = raw
      .replace(/<[^>]*>/g, "")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/^[ \t]*(?:(?:#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+(?:\[[ xX]\][ \t]+)?|\d{1,9}[.)][ \t]+)[ \t]*)*/, "")
      // Paired markers (`==mark==`, `||spoiler||`, `~~strike~~`) only: a lone `=`
      // or `~` is text. Then table cell pipes become spaces.
      .replace(/={2,}|\|{2,}|~{2,}|[*_`$\\]/g, "")
      .replace(/\s*\|\s*/g, " ")
      .replace(/&([a-z]+);/gi, (match, name: string) => NAMED_ENTITIES[name.toLowerCase()] ?? match)
      .replace(/\s+/g, " ")
      .trim();

    if (!line || /^[-:| ]*$/.test(line)) continue; // table separators, rules
    return clip(line, max);
  }
  return FALLBACK_TITLE;
}

function clip(text: string, max: number): string {
  const chars = [...text];
  return chars.length > max ? chars.slice(0, max - 1).join("").trimEnd() + "…" : text;
}
