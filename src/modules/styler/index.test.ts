import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Message, Update } from "grammy/types";

import { createBot } from "../../core/bot";
import { Env } from "../../types";
import type { Style } from "../../types/database";
import { getTranslator } from "../../utils/i18n";
import { useFetchBytes } from "./file";

// =============================================================================
// The Styler's handlers through the real bot: every Telegram call is recorded and
// answered by a stub, and the module's own table is an in-memory map.
// =============================================================================

const store = vi.hoisted(() => new Map<string, Style>());

vi.mock("./repo", () => ({
  STYLES_KEPT_PER_USER: 100,
  createStyle: async (_db: unknown, s: { id: string; userId: number; format: Style["format"]; source: string; isRtl: boolean; title: string }) => {
    store.set(s.id, {
      id: s.id,
      user_id: s.userId,
      format: s.format,
      source: s.source,
      is_rtl: s.isRtl ? 1 : 0,
      title: s.title,
      created_at: "2026-01-01 00:00:00",
    });
    return true;
  },
  findStyle: async (_db: unknown, id: string) => store.get(id) ?? null,
  pruneStyles: async () => {},
}));

const fa = getTranslator("fa");

/** A D1 stub with no rows: every user is unknown, so every reply is in Persian. */
const db = {
  prepare: () => {
    const stmt = {
      bind: () => stmt,
      first: async () => null,
      all: async () => ({ results: [] }),
      run: async () => ({ meta: { changes: 0 } }),
    };
    return stmt;
  },
} as unknown as D1Database;

const BOT_INFO = {
  id: 1,
  is_bot: true,
  first_name: "Test",
  username: "test_bot",
} as unknown as NonNullable<Parameters<typeof createBot>[2]>["botInfo"];

interface Call {
  method: string;
  payload: Record<string, any>;
}

type Failure = { error_code: number; description: string };

function harness(fail: Partial<Record<string, Failure | ((payload: any) => Failure | null)>> = {}) {
  const env = { DB: db, BOT_TOKEN: "0:test", OWNER: "999" } as unknown as Env;
  const bot = createBot(env.BOT_TOKEN, env, { botInfo: BOT_INFO });
  const calls: Call[] = [];

  bot.api.config.use(async (_prev, method, payload) => {
    calls.push({ method, payload: payload as Record<string, any> });
    const rule = fail[method];
    const failure = typeof rule === "function" ? rule(payload) : rule;
    if (failure) return { ok: false, ...failure } as never;

    const results: Record<string, unknown> = {
      getFile: { file_id: "f", file_unique_id: "u", file_path: "documents/file" },
      sendRichMessage: { message_id: 100, date: 0, chat: { id: 0, type: "private" } },
      sendMessage: { message_id: 101, date: 0, chat: { id: 0, type: "private" } },
    };
    return { ok: true, result: results[method] ?? true } as never;
  });

  const errors: unknown[] = [];
  bot.catch((err) => {
    errors.push(err.error);
  });

  const sent = (method: string) => calls.filter((c) => c.method === method);
  return { bot, calls, errors, sent };
}

const USER = { id: 42, is_bot: false, first_name: "U" };
const OTHER = { id: 43, is_bot: false, first_name: "O" };
const PRIVATE = { id: 42, type: "private", first_name: "U" } as const;
const GROUP = { id: -100500, type: "supergroup", title: "G", is_forum: true } as const;

type Reply = NonNullable<Message["reply_to_message"]>;

let updateId = 0;

function messageUpdate(fields: Partial<Message>): Update {
  updateId++;
  return {
    update_id: updateId,
    message: { message_id: 10, date: 0, chat: PRIVATE, from: USER, ...fields } as NonNullable<Update["message"]>,
  };
}

function commandUpdate(text: string, fields: Partial<Message> = {}): Update {
  const length = text.match(/^\/\S+/)![0].length;
  return messageUpdate({ text, entities: [{ type: "bot_command", offset: 0, length }], ...fields });
}

function inlineUpdate(from: typeof USER, query: string): Update {
  updateId++;
  return { update_id: updateId, inline_query: { id: "q", from, query, offset: "" } };
}

/** The style id carried by a sent message's Share button. */
function shareId(call: Call): string {
  return call.payload.reply_markup.inline_keyboard[0][0].switch_inline_query;
}

beforeEach(() => {
  store.clear();
});

afterEach(() => {
  useFetchBytes(async () => new Uint8Array());
});

describe("private chat", () => {
  it("converts a text message, replies to it, and stores what it sent", async () => {
    const { bot, errors, sent } = harness();

    await bot.handleUpdate(messageUpdate({ message_id: 7, text: "# Title\nline one\nline two" }));

    expect(errors).toEqual([]);
    const [call] = sent("sendRichMessage");
    expect(call.payload.rich_message).toEqual({ markdown: "# Title  \nline one  \nline two" });
    expect(call.payload.reply_parameters).toEqual({ message_id: 7, allow_sending_without_reply: true });

    const id = shareId(call);
    expect(id).toMatch(/^[a-z0-9]{12}$/);
    expect(call.payload.reply_markup.inline_keyboard[0][0].text).toBe(fa("styler.share"));
    expect(store.get(id)).toMatchObject({ user_id: 42, format: "markdown", title: "Title", is_rtl: 0 });
  });

  it("re-injects Telegram formatting as tags", async () => {
    const { bot, sent } = harness();

    await bot.handleUpdate(messageUpdate({ text: "a bold word", entities: [{ type: "bold", offset: 2, length: 4 }] }));

    expect(sent("sendRichMessage")[0].payload.rich_message).toEqual({ markdown: "a <b>bold</b> word" });
  });

  it("lays out Persian right-to-left", async () => {
    const { bot, sent } = harness();

    await bot.handleUpdate(messageUpdate({ text: "**سلام** دنیا" }));

    expect(sent("sendRichMessage")[0].payload.rich_message).toEqual({ markdown: "**سلام** دنیا", is_rtl: true });
  });

  it("leaves commands alone", async () => {
    const { bot, sent } = harness();

    await bot.handleUpdate(commandUpdate("/language"));

    expect(sent("sendRichMessage")).toEqual([]);
  });

  it("converts a .md file as written", async () => {
    useFetchBytes(async () => new TextEncoder().encode("# Doc\r\nsoft\nwrap\n"));
    const { bot, sent } = harness();

    await bot.handleUpdate(messageUpdate({
      document: { file_id: "f", file_unique_id: "u", file_name: "notes.md", file_size: 20 },
    }));

    expect(sent("getFile")).toHaveLength(1);
    expect(sent("sendRichMessage")[0].payload.rich_message).toEqual({ markdown: "# Doc\nsoft\nwrap\n" });
  });

  it("gives a .txt file hard line breaks, like typed text", async () => {
    useFetchBytes(async () => new TextEncoder().encode("one\ntwo"));
    const { bot, sent } = harness();

    await bot.handleUpdate(messageUpdate({
      document: { file_id: "f", file_unique_id: "u", file_name: "notes.txt" },
    }));

    expect(sent("sendRichMessage")[0].payload.rich_message).toEqual({ markdown: "one  \ntwo" });
  });

  it("refuses other file types without downloading them", async () => {
    const { bot, sent } = harness();

    await bot.handleUpdate(messageUpdate({
      message_id: 8,
      document: { file_id: "f", file_unique_id: "u", file_name: "a.pdf" },
    }));

    expect(sent("getFile")).toEqual([]);
    const [reply] = sent("sendMessage");
    expect(reply.payload.text).toBe(fa("styler.file_type"));
    expect(reply.payload.reply_parameters).toMatchObject({ message_id: 8 });
  });

  it("explains a failed download", async () => {
    useFetchBytes(async () => {
      throw new Error("boom");
    });
    const { bot, errors, sent } = harness();

    await bot.handleUpdate(messageUpdate({
      document: { file_id: "f", file_unique_id: "u", file_name: "a.md" },
    }));

    expect(errors).toEqual([]);
    expect(sent("sendMessage")[0].payload.text).toBe(fa("styler.file_failed"));
  });

  it("refuses callback_data buttons before sending", async () => {
    const { bot, sent } = harness();

    await bot.handleUpdate(messageUpdate({ text: '<tg-button type="callback_data" data="user_language">x</tg-button>' }));

    expect(sent("sendRichMessage")).toEqual([]);
    expect(sent("sendMessage")[0].payload.text).toBe(fa("styler.callback_button"));
  });

  it("refuses text over the size limit before sending", async () => {
    const { bot, sent } = harness();

    await bot.handleUpdate(messageUpdate({ text: "س".repeat(20000) }));

    expect(sent("sendRichMessage")).toEqual([]);
    expect(sent("sendMessage")[0].payload.text).toBe(fa("styler.too_long_bytes", { percent: 15 }));
  });

  it("sends error replies as plain text", async () => {
    const { bot, sent } = harness();

    await bot.handleUpdate(messageUpdate({ text: "   " }));

    const [reply] = sent("sendMessage");
    expect(reply.payload.text).toBe(fa("styler.empty"));
    expect(reply.payload.parse_mode).toBeUndefined();
  });

  it("gives media linked by URL no Share button and stores nothing", async () => {
    const { bot, sent } = harness();

    await bot.handleUpdate(messageUpdate({ text: "![cat](https://example.com/cat.jpg)" }));

    expect(sent("sendRichMessage")[0].payload.reply_markup).toBeUndefined();
    expect(store.size).toBe(0);
  });

  it("explains Telegram's refusal and stores nothing", async () => {
    const { bot, errors, sent } = harness({
      sendRichMessage: { error_code: 400, description: "Bad Request: RICH_MESSAGE_DEPTH_INVALID" },
    });

    await bot.handleUpdate(messageUpdate({ text: "> > > deep" }));

    expect(errors).toEqual([]);
    expect(sent("sendMessage")[0].payload.text).toBe(fa("styler.too_deep"));
    expect(store.size).toBe(0);
  });
});

describe("/rich in a group", () => {
  it("converts the replied message, replying to it in the same topic", async () => {
    const { bot, sent } = harness();

    await bot.handleUpdate(commandUpdate("/rich", {
      chat: GROUP,
      is_topic_message: true,
      message_thread_id: 77,
      reply_to_message: { message_id: 5, date: 0, chat: GROUP, from: OTHER, text: "- a\n- b" } as Reply,
    }));

    const [call] = sent("sendRichMessage");
    expect(call.payload.chat_id).toBe(GROUP.id);
    expect(call.payload.message_thread_id).toBe(77);
    expect(call.payload.reply_parameters).toMatchObject({ message_id: 5 });
    expect(call.payload.rich_message).toEqual({ markdown: "- a  \n- b" });
    // The one who asked owns it, not the replied message's author.
    expect(store.get(shareId(call))?.user_id).toBe(USER.id);
  });

  it("converts HTML on request, without hardening line breaks", async () => {
    const { bot, sent } = harness();

    await bot.handleUpdate(commandUpdate("/rich html", {
      chat: GROUP,
      reply_to_message: { message_id: 5, date: 0, chat: GROUP, text: "<b>x</b>\ny" } as Reply,
    }));

    expect(sent("sendRichMessage")[0].payload.rich_message).toEqual({ html: "<b>x</b>\ny" });
  });

  it("converts its own arguments", async () => {
    const { bot, sent } = harness();

    await bot.handleUpdate(commandUpdate("/rich@test_bot ## Hi", { chat: GROUP, message_id: 12 }));

    const [call] = sent("sendRichMessage");
    expect(call.payload.rich_message).toEqual({ markdown: "## Hi" });
    expect(call.payload.reply_parameters).toMatchObject({ message_id: 12 });
  });

  it("shows problems only to the one who asked", async () => {
    const { bot, sent } = harness();

    await bot.handleUpdate(commandUpdate("/rich", { chat: GROUP }));

    const [reply] = sent("sendMessage");
    expect(reply.payload.text).toBe(fa("styler.usage"));
    expect(reply.payload.ephemeral_message_parameters).toEqual({ receiver_user_id: USER.id });
    expect(reply.payload.parse_mode).toBeUndefined();
  });

  it("does not convert plain group messages", async () => {
    const { bot, sent } = harness();

    await bot.handleUpdate(messageUpdate({ chat: GROUP, text: "# not for me" }));

    expect(sent("sendRichMessage")).toEqual([]);
    expect(sent("sendMessage")).toEqual([]);
  });
});

describe("inline sharing", () => {
  async function storedStyle(): Promise<string> {
    const { bot, sent } = harness();
    await bot.handleUpdate(messageUpdate({ text: "# Shared\nbody" }));
    return shareId(sent("sendRichMessage")[0]);
  }

  it("gives the owner their article", async () => {
    const id = await storedStyle();
    const { bot, sent } = harness();

    await bot.handleUpdate(inlineUpdate(USER, id));

    const [answer] = sent("answerInlineQuery");
    expect(answer.payload.results).toEqual([
      {
        type: "article",
        id,
        title: "Shared",
        description: fa("styler.article_description", { format: "Markdown", count: 15 }),
        input_message_content: { rich_message: { markdown: "# Shared  \nbody" } },
      },
    ]);
    expect(answer.payload).toMatchObject({
      is_personal: true,
      cache_time: 0,
      button: { text: fa("styler.inline_invite"), start_parameter: "styler" },
    });
  });

  it("invites anyone else instead", async () => {
    const id = await storedStyle();
    const { bot, sent } = harness();

    await bot.handleUpdate(inlineUpdate(OTHER, id));

    const [answer] = sent("answerInlineQuery");
    expect(answer.payload.results).toEqual([]);
    expect(answer.payload).toMatchObject({ is_personal: true, cache_time: 0, button: { start_parameter: "styler" } });
  });

  it.each([["an empty query", ""], ["an unknown id", "zzzzzzzzzzzz"], ["free text", "hello there"]])(
    "invites on %s",
    async (_label, query) => {
      const { bot, errors, sent } = harness();

      await bot.handleUpdate(inlineUpdate(USER, query));

      expect(errors).toEqual([]);
      expect(sent("answerInlineQuery")[0].payload).toMatchObject({ results: [], is_personal: true });
    },
  );

  it("still answers when Telegram refuses the article", async () => {
    const id = await storedStyle();
    const { bot, errors, sent } = harness({
      answerInlineQuery: (payload) =>
        payload.results.length ? { error_code: 400, description: "Bad Request: RICH_MESSAGE_PHOTO_NO_MEDIA_FOUND" } : null,
    });

    await bot.handleUpdate(inlineUpdate(USER, id));

    expect(errors).toEqual([]);
    const answers = sent("answerInlineQuery");
    expect(answers).toHaveLength(2);
    expect(answers[1].payload).toMatchObject({ results: [], button: { start_parameter: "styler" } });
  });
});
