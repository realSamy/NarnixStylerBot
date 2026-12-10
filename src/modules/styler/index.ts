import { Composer, InlineKeyboard } from "grammy";
import type { InlineQueryResultArticle, InputRichMessageContent } from "grammy/types";
import { MyContext } from "../../types/context";
import { BotModule } from "../../core/module";
import type { TranslationPath } from "../../types/i18n";
import { Style, StyleFormat } from "../../types/database";
import { randomToken } from "../../utils/random";
import { hardenLineBreaks, toSource } from "./serialize";
import {
  hasCallbackButton,
  hasExternalMedia,
  isRtl,
  measure,
  sizeProblem,
  titleOf,
} from "./detect";
import { checkDocument, decodeText, downloadFile, FileProblem } from "./file";
import { classifySendError, Problem } from "./errors";
import { Request, resolveCommand, resolvePrivate } from "./source";
import { createStyle, findStyle, pruneStyles } from "./repo";

// =============================================================================
// Styler: Markdown/HTML → Telegram rich message, with a Share button.
//
//  - Private chat: any text or `.md`/`.txt` file is converted.
//  - Any chat: `/rich` as a reply, or `/rich <text>`.
//  - The converted message is the final result, sent as a reply to its source. Its
//    Share button is a `switch_inline_query` carrying the style id; the inline
//    answer shows the article to the style's owner only, and invites everyone else
//    to make their own.
//
// There is no edit or delete: converting again sends a new message with a new id.
// =============================================================================

/** Style ids are this many lowercase alphanumerics: 36^12 ≈ 4.7e18, not guessable. */
export const STYLE_ID_LENGTH = 12;
const STYLE_ID = new RegExp(`^[a-z0-9]{${STYLE_ID_LENGTH}}$`);

/** `/start` payload of the inline invitation button. */
export const INVITE_START_PARAMETER = "styler";

const FILE_PROBLEMS: Record<FileProblem, TranslationPath> = {
  file_type: "styler.file_type",
  file_too_big: "styler.file_too_big",
  file_not_utf8: "styler.file_not_utf8",
  file_failed: "styler.file_failed",
};

/** An `InputRichMessage` with no uploads — the only kind an inline result may carry. */
type RichMessage = InputRichMessageContent["rich_message"];

/** The rich message for one stored or freshly built source. */
export function richMessage(format: StyleFormat, source: string, rtl: boolean): RichMessage {
  const message: RichMessage = format === "html" ? { html: source } : { markdown: source };
  if (rtl) message.is_rtl = true;
  return message;
}

// -----------------------------------------------------------------------------
// Building the source
// -----------------------------------------------------------------------------

type Built = { source: string; format: StyleFormat } | { problem: Problem };

/**
 * The final source string for a request: entities re-injected, the file
 * downloaded and decoded, and hard line breaks where the text was typed.
 *
 * HTML is never hardened — HTML mode collapses newlines by design, and anyone
 * choosing it writes `<br>`.
 */
async function buildSource(ctx: MyContext, request: Request): Promise<Built> {
  const format = request.format ?? "markdown";
  const { input } = request;

  if (input.kind === "text") {
    const source = toSource(input.text, input.entities, format);
    return { source: format === "markdown" ? hardenLineBreaks(source) : source, format };
  }

  const checked = checkDocument(input.document);
  if ("problem" in checked) return { problem: { key: FILE_PROBLEMS[checked.problem] } };

  let bytes: Uint8Array;
  try {
    bytes = await downloadFile(() => ctx.api.getFile(input.document.file_id), ctx.api.token);
  } catch (err) {
    console.error("styler: could not download a document:", err);
    return { problem: { key: "styler.file_failed" } };
  }

  const decoded = decodeText(bytes);
  if ("problem" in decoded) return { problem: { key: FILE_PROBLEMS[decoded.problem] } };

  const harden = format === "markdown" && checked.kind === "text";
  return { source: harden ? hardenLineBreaks(decoded.text) : decoded.text, format };
}

/** Pre-flight: the reasons to refuse a source without asking Telegram. */
export function checkSource(source: string): Problem | null {
  if (!source.trim()) return { key: "styler.empty" };

  const size = sizeProblem(source);
  if (size?.kind === "chars") {
    return { key: "styler.too_long_chars", args: { count: size.count, max: size.max } };
  }
  if (size?.kind === "bytes") {
    const percent = Math.max(1, Math.ceil(((size.count - size.max) / size.max) * 100));
    return { key: "styler.too_long_bytes", args: { percent } };
  }

  if (hasCallbackButton(source)) return { key: "styler.callback_button" };
  return null;
}

// -----------------------------------------------------------------------------
// Replies
// -----------------------------------------------------------------------------

/**
 * Tells the author why nothing was converted, as plain text (no parse mode, so the
 * copy needs no escaping and Telegram's quoted descriptions cannot break it).
 *
 * In a group the message is ephemeral — only the author sees it — so a failed
 * conversion does not leave noise in the chat. Failures here are logged and
 * dropped: there is nobody else to tell.
 */
async function report(ctx: MyContext, problem: Problem): Promise<void> {
  const text = ctx._(problem.key, problem.args);
  const userId = ctx.from?.id;

  try {
    if (ctx.chat?.type === "private" || !userId) {
      await ctx.reply(text, {
        parse_mode: undefined,
        reply_parameters: ctx.msgId
          ? { message_id: ctx.msgId, allow_sending_without_reply: true }
          : undefined,
      });
    } else {
      await ctx.reply(text, {
        parse_mode: undefined,
        ephemeral_message_parameters: { receiver_user_id: userId },
      });
    }
  } catch (err) {
    console.error(`styler: could not report ${problem.key}:`, err);
  }
}

/**
 * Converts one request and sends the result.
 *
 * Sent first, stored second: the message is what the user asked for, and a failed
 * write only costs the Share button its article (it then answers with an
 * invitation). Sources with external media get no Share button —
 * `InputRichMessageContent` takes "only previously uploaded files" — and so are not
 * stored either.
 */
async function convert(ctx: MyContext, request: Request): Promise<void> {
  const userId = ctx.from?.id;
  if (!userId) return;

  const built = await buildSource(ctx, request);
  if ("problem" in built) return report(ctx, built.problem);

  const { source, format } = built;
  const refused = checkSource(source);
  if (refused) return report(ctx, refused);

  const id = randomToken(STYLE_ID_LENGTH);
  const rtl = isRtl(source);
  const shareable = !hasExternalMedia(source);

  try {
    await ctx.replyWithRichMessage(richMessage(format, source, rtl), {
      reply_parameters: { message_id: request.replyTo, allow_sending_without_reply: true },
      reply_markup: shareable
        ? new InlineKeyboard().switchInline(ctx._("styler.share"), id)
        : undefined,
    });
  } catch (err) {
    const problem = classifySendError(err, measure(source).codePoints);
    if (problem) await report(ctx, problem);
    return;
  }

  if (!shareable) return;

  const stored = await createStyle(ctx.env.DB, {
    id,
    userId,
    format,
    source,
    isRtl: rtl,
    title: titleOf(source),
  });
  if (stored) await pruneStyles(ctx.env.DB, userId);
}

// -----------------------------------------------------------------------------
// Inline sharing
// -----------------------------------------------------------------------------

export function styleArticle(ctx: MyContext, style: Style): InlineQueryResultArticle {
  return {
    type: "article",
    id: style.id,
    title: style.title,
    description: ctx._("styler.article_description", {
      format: style.format === "html" ? "HTML" : "Markdown",
      count: measure(style.source).codePoints,
    }),
    input_message_content: {
      rich_message: richMessage(style.format, style.source, style.is_rtl === 1),
    },
  };
}

async function lookup(ctx: MyContext, query: string): Promise<Style | null> {
  if (!STYLE_ID.test(query)) return null;
  try {
    return await findStyle(ctx.env.DB, query);
  } catch (err) {
    console.error("styler: could not look up a style:", err);
    return null;
  }
}

/**
 * Answers `@bot <id>`.
 *
 * The owner gets their article; anyone else — someone who typed or was forwarded
 * the id, or an empty query — gets no results and the invitation button.
 * `is_personal` with `cache_time: 0` keeps Telegram from serving one user's answer
 * to another, which is the whole access check.
 *
 * If Telegram refuses the article (it validates the content here too), the answer
 * is retried without it, so the user is not left with a spinner.
 */
export async function answerInline(ctx: MyContext): Promise<void> {
  const inline = ctx.inlineQuery;
  if (!inline) return;

  const style = await lookup(ctx, inline.query.trim());
  const results = style && style.user_id === inline.from.id ? [styleArticle(ctx, style)] : [];
  const options = {
    is_personal: true,
    cache_time: 0,
    button: { text: ctx._("styler.inline_invite"), start_parameter: INVITE_START_PARAMETER },
  };

  try {
    await ctx.answerInlineQuery(results, options);
  } catch (err) {
    if (!results.length) throw err;
    console.error(`styler: inline article ${style?.id} was refused:`, err);
    await ctx.answerInlineQuery([], options);
  }
}

// -----------------------------------------------------------------------------
// Routes
// -----------------------------------------------------------------------------

const composer = new Composer<MyContext>();

composer.command("rich", async (ctx) => {
  // Channel posts match `command` too; they have no author to own a style.
  if (!ctx.from || !ctx.message) return;

  const resolved = resolveCommand(ctx.message);
  if (!resolved.ok) return report(ctx, resolved.problem);
  await convert(ctx, resolved.request);
});

composer
  .chatType("private")
  .on(["message:text", "message:document"], async (ctx, next) => {
    const request = resolvePrivate(ctx.message);
    if (!request) return next();
    await convert(ctx, request);
  });

composer.on("inline_query", answerInline);

export const StylerModule: BotModule = {
  id: "styler",
  name: "Styler: Markdown/HTML to rich messages",
  composer,
};
