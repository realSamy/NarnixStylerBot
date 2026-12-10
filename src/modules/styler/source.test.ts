import { describe, expect, it } from "vitest";
import type { Message, MessageEntity } from "grammy/types";
import { resolveCommand, resolvePrivate, sliceText } from "./source";

const CHAT = { id: -100, type: "supergroup", title: "G" } as const;
const FROM = { id: 7, is_bot: false, first_name: "U" };

function message(fields: Partial<Message> & { message_id?: number }): Message {
  return { message_id: 1, date: 0, chat: CHAT, from: FROM, ...fields } as Message;
}

/** `/rich…` with its command entity, as a client sends it. */
function command(text: string, extra: Partial<Message> = {}, entities: MessageEntity[] = []): Message {
  const length = text.match(/^\/\S+/)![0].length;
  return message({
    message_id: 50,
    text,
    entities: [{ type: "bot_command", offset: 0, length }, ...entities],
    ...extra,
  });
}

type Reply = NonNullable<Message["reply_to_message"]>;

const replied = (fields: Partial<Message>) => message({ message_id: 9, ...fields }) as Reply;

describe("sliceText", () => {
  it("shifts entities after the cut and clips ones across it", () => {
    const sliced = sliceText("/rich **hi** there", [
      { type: "bot_command", offset: 0, length: 5 },
      { type: "bold", offset: 4, length: 4 },
      { type: "italic", offset: 12, length: 5 },
    ], 6);

    expect(sliced).toEqual({
      kind: "text",
      text: "**hi** there",
      entities: [
        { type: "bold", offset: 0, length: 2 },
        { type: "italic", offset: 6, length: 5 },
      ],
    });
  });

  it("leaves no empty entity list behind", () => {
    expect(sliceText("/rich x", [{ type: "bot_command", offset: 0, length: 5 }], 6).entities).toBeUndefined();
  });
});

describe("resolveCommand without a reply", () => {
  it("converts its arguments and replies to the command", () => {
    const result = resolveCommand(command("/rich # Title\nbody", {}, [{ type: "bold", offset: 8, length: 5 }]));

    expect(result).toEqual({
      ok: true,
      request: {
        input: { kind: "text", text: "# Title\nbody", entities: [{ type: "bold", offset: 2, length: 5 }] },
        replyTo: 50,
      },
    });
  });

  it("handles the @username form and a newline after the command", () => {
    const result = resolveCommand(command("/rich@test_bot\n- a"));
    expect(result.ok && result.request.input).toEqual({ kind: "text", text: "- a", entities: undefined });
  });

  it("treats a would-be flag as text", () => {
    const result = resolveCommand(command("/rich md files are great"));
    expect(result.ok && result.request.input).toMatchObject({ text: "md files are great" });
    expect(result.ok && result.request.format).toBeUndefined();
  });

  it("shows usage with nothing to convert", () => {
    expect(resolveCommand(command("/rich   "))).toEqual({ ok: false, problem: { key: "styler.usage" } });
  });
});

describe("resolveCommand as a reply", () => {
  it("converts the replied text and replies to it", () => {
    const entities: MessageEntity[] = [{ type: "italic", offset: 0, length: 2 }];
    const result = resolveCommand(command("/rich", { reply_to_message: replied({ text: "hi", entities }) }));

    expect(result).toEqual({
      ok: true,
      request: { input: { kind: "text", text: "hi", entities }, format: undefined, replyTo: 9 },
    });
  });

  it("prefers a quote over the whole message", () => {
    const result = resolveCommand(command("/rich", {
      reply_to_message: replied({ text: "one two three" }),
      quote: { text: "two", position: 4 },
    }));

    expect(result.ok && result.request.input).toEqual({ kind: "text", text: "two", entities: undefined });
  });

  it("prefers a document, then text, then a caption", () => {
    const document = { file_id: "f", file_unique_id: "u", file_name: "a.md" };
    const withDoc = resolveCommand(command("/rich", { reply_to_message: replied({ document, caption: "c" }) }));
    expect(withDoc.ok && withDoc.request.input).toEqual({ kind: "file", document });

    const withCaption = resolveCommand(command("/rich", {
      reply_to_message: replied({ photo: [], caption: "*cap*" }),
    }));
    expect(withCaption.ok && withCaption.request.input).toMatchObject({ kind: "text", text: "*cap*" });
  });

  it.each([
    ["html", "html"],
    ["HTML", "html"],
    ["md", "markdown"],
    ["markdown", "markdown"],
  ])("takes %s as a format flag", (flag, format) => {
    const result = resolveCommand(command(`/rich ${flag}`, { reply_to_message: replied({ text: "x" }) }));
    expect(result.ok && result.request.format).toBe(format);
  });

  it("refuses other arguments", () => {
    const result = resolveCommand(command("/rich # Title", { reply_to_message: replied({ text: "x" }) }));
    expect(result).toEqual({ ok: false, problem: { key: "styler.reply_args" } });
  });

  it("says so when the replied message has nothing to convert", () => {
    const result = resolveCommand(command("/rich", { reply_to_message: replied({ sticker: {} as never }) }));
    expect(result).toEqual({ ok: false, problem: { key: "styler.nothing_to_convert" } });
  });

  it("does not treat a forum topic's creation message as a reply", () => {
    const topicRoot = replied({ forum_topic_created: { name: "T", icon_color: 0 } });
    expect(resolveCommand(command("/rich", { reply_to_message: topicRoot, is_topic_message: true }))).toEqual({
      ok: false,
      problem: { key: "styler.usage" },
    });

    const withArgs = resolveCommand(command("/rich hi", { reply_to_message: topicRoot }));
    expect(withArgs.ok && withArgs.request).toMatchObject({ input: { text: "hi" }, replyTo: 50 });
  });
});

describe("resolvePrivate", () => {
  it("converts text and documents, replying to them", () => {
    expect(resolvePrivate(message({ message_id: 3, text: "# hi" }))).toEqual({
      input: { kind: "text", text: "# hi", entities: undefined },
      replyTo: 3,
    });

    const document = { file_id: "f", file_unique_id: "u", file_name: "a.txt" };
    expect(resolvePrivate(message({ document }))?.input).toEqual({ kind: "file", document });
  });

  it("leaves commands to other handlers", () => {
    expect(resolvePrivate(command("/start"))).toBeNull();
  });

  it("does not mistake a command later in the text for a command message", () => {
    const text = "Run /start first";
    const result = resolvePrivate(message({ text, entities: [{ type: "bot_command", offset: 4, length: 6 }] }));
    expect(result?.input).toMatchObject({ text });
  });
});
