import type { Document, Message, MessageEntity } from "grammy/types";
import { StyleFormat } from "../../types/database";
import type { Problem } from "./errors";

// =============================================================================
// Which part of an update is the thing to convert.
//
// Pure: takes a message, returns either what to convert (and where to put the
// result) or the problem to report. Downloading a file and building the final
// source string happen later, in `index.ts`.
// =============================================================================

/**
 * Text to convert, with its entities: a message, caption, quote, or `/rich`
 * arguments. All of it was typed in a Telegram client, where Enter sends a single
 * newline — which Rich Markdown renders as a space — so it always gets hard line
 * breaks (`hardenLineBreaks`).
 */
export interface TextInput {
  kind: "text";
  text: string;
  entities?: MessageEntity[];
}

/** A document to download. A `.txt` gets hard line breaks like typed text; a `.md` does not. */
export interface FileInput {
  kind: "file";
  document: Document;
}

export interface Request {
  input: TextInput | FileInput;
  /** Format override from `/rich html|md`; undefined means the default (Markdown). */
  format?: StyleFormat;
  /** The message the result is sent as a reply to. */
  replyTo: number;
}

export type Resolution = { ok: true; request: Request } | { ok: false; problem: Problem };

const FLAGS: Record<string, StyleFormat> = { html: "html", md: "markdown", markdown: "markdown" };

/**
 * A message in a forum topic that is not a reply still carries `reply_to_message`:
 * the topic's creation service message. That is not something to convert.
 */
function realReply(message: Message): Message | undefined {
  const reply = message.reply_to_message;
  if (!reply || reply.forum_topic_created) return undefined;
  return reply;
}

/** The command entity at offset 0, if the message starts with a command. */
function leadingCommand(message: Message): MessageEntity | undefined {
  return message.entities?.find((e) => e.type === "bot_command" && e.offset === 0);
}

/** Whether a message starts with a bot command (`/start`, `/rich`, …). */
export function startsWithCommand(message: Message): boolean {
  return leadingCommand(message) !== undefined;
}

/**
 * The part of `text` from `start` on, with its entities shifted to match. Entities
 * that straddle `start` are clipped; ones entirely before it are dropped.
 */
export function sliceText(
  text: string,
  entities: readonly MessageEntity[] | undefined,
  start: number,
): TextInput {
  const shifted: MessageEntity[] = [];
  for (const entity of entities ?? []) {
    const end = entity.offset + entity.length;
    if (end <= start) continue;
    const offset = Math.max(entity.offset, start);
    shifted.push({ ...entity, offset: offset - start, length: end - offset });
  }
  return { kind: "text", text: text.slice(start), entities: shifted.length ? shifted : undefined };
}

/** What a replied-to message offers, in order of preference. */
function fromReply(message: Message, reply: Message): TextInput | FileInput | undefined {
  // A quote is the user saying exactly which part they meant.
  if (message.quote?.text) {
    return { kind: "text", text: message.quote.text, entities: message.quote.entities };
  }
  if (reply.document) return { kind: "file", document: reply.document };
  if (reply.text) return { kind: "text", text: reply.text, entities: reply.entities };
  if (reply.caption) return { kind: "text", text: reply.caption, entities: reply.caption_entities };
  return undefined;
}

/**
 * `/rich`, in any chat.
 *
 *  - As a reply: converts the quote, document, text, or caption it replies to, and
 *    sends the result as a reply to *that* message. The only arguments allowed are a
 *    format flag (`html`, `md`); anything else is probably text the user meant to
 *    convert, and silently ignoring it would be worse than saying so.
 *  - Not a reply: converts its own arguments — `/rich # Title` — and replies to the
 *    command. No flags here: `/rich md files are great` is text, and rich Markdown
 *    passes raw HTML through anyway.
 *  - Neither: usage.
 */
export function resolveCommand(message: Message): Resolution {
  const text = message.text ?? "";
  const command = leadingCommand(message);
  let argsStart = command ? command.offset + command.length : 0;
  while (argsStart < text.length && /\s/.test(text[argsStart])) argsStart++;
  const args = text.slice(argsStart).trim();

  const reply = realReply(message);
  if (reply) {
    let format: StyleFormat | undefined;
    if (args) {
      format = FLAGS[args.toLowerCase()];
      if (!format) return { ok: false, problem: { key: "styler.reply_args" } };
    }

    const input = fromReply(message, reply);
    if (!input) return { ok: false, problem: { key: "styler.nothing_to_convert" } };
    return { ok: true, request: { input, format, replyTo: reply.message_id } };
  }

  if (!args) return { ok: false, problem: { key: "styler.usage" } };

  return {
    ok: true,
    request: { input: sliceText(text, message.entities, argsStart), replyTo: message.message_id },
  };
}

/**
 * A message in the bot's private chat: its text or document is converted as is.
 * Returns null for anything else (commands, photos, stickers…), which the caller
 * passes on to other handlers.
 */
export function resolvePrivate(message: Message): Request | null {
  if (message.document) {
    return { input: { kind: "file", document: message.document }, replyTo: message.message_id };
  }
  if (message.text && !startsWithCommand(message)) {
    return {
      input: { kind: "text", text: message.text, entities: message.entities },
      replyTo: message.message_id,
    };
  }
  return null;
}
