// noinspection SqlResolve

import { afterEach, describe, expect, it, vi } from "vitest";
import type { Bot } from "grammy";
import type { Update } from "grammy/types";

import { createBot } from "./bot";
import { ModuleRegistry } from "./registry";
import { MyContext } from "../types/context";
import { Env } from "../types";

// =============================================================================
// Chatless updates through the real middleware stack.
//
// `inline_query` and `chosen_inline_result` carry no chat, so grammY's default
// session key (`ctx.chatId`) is undefined and *reading* `ctx.session` throws.
// Two places read it on every update — the language binder in `bot.ts` and the
// wizard wrappers in `conversations.ts` — so before the fix every inline query
// died in middleware and never reached a handler.
// =============================================================================

interface Statement {
  sql: string;
  binds: unknown[];
}

/** A D1 stub that records every statement and answers `users` lookups from `users`. */
function stubDb(users: Record<number, { lang: string | null }>) {
  const queries: Statement[] = [];

  const makeStmt = (sql: string) => {
    const entry: Statement = { sql, binds: [] };
    const stmt = {
      bind(...binds: unknown[]) {
        entry.binds = binds;
        return stmt;
      },
      async first<R>(): Promise<R | null> {
        queries.push(entry);
        if (/\bFROM users\b/i.test(sql)) {
          const row = users[Number(entry.binds[0])];
          return (row ? { id: entry.binds[0], ...row } : null) as R | null;
        }
        return null;
      },
      async all<R>(): Promise<{ results: R[] }> {
        queries.push(entry);
        return { results: [] };
      },
      async run() {
        queries.push(entry);
        return { meta: { changes: 0 } };
      },
    };
    return stmt;
  };

  const db = { prepare: makeStmt } as unknown as D1Database;
  return { db, queries };
}

const BOT_INFO = {
  id: 1,
  is_bot: true,
  first_name: "Test",
  username: "test_bot",
} as unknown as NonNullable<Parameters<typeof createBot>[2]>["botInfo"];

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * Builds the production bot around a stub D1 and no KV (in-memory sessions), with a
 * probe mounted where the modules start — after every piece of core middleware,
 * before the first module. It must sit there rather than after the modules: a module
 * that handles the update (the Styler answers inline queries and converts private
 * text) would otherwise keep it from ever being seen. The probe calls `next()`, so
 * the real modules still run behind it. Errors are collected instead of going to the
 * production error handler, which only logs them.
 */
function harness(users: Record<number, { lang: string | null }> = {}) {
  const { db, queries } = stubDb(users);
  const env = { DB: db, BOT_TOKEN: "0:test", OWNER: "999" } as unknown as Env;

  const seen: MyContext[] = [];
  const attachModules = ModuleRegistry.prototype.attachToBot;
  vi.spyOn(ModuleRegistry.prototype, "attachToBot").mockImplementation(function (
    this: ModuleRegistry,
    bot: Bot<MyContext>,
  ) {
    bot.use((ctx, next) => {
      seen.push(ctx);
      return next();
    });
    attachModules.call(this, bot);
  });

  const bot = createBot(env.BOT_TOKEN, env, { botInfo: BOT_INFO });
  bot.api.config.use(async () => ({ ok: true, result: true }) as never);

  const errors: unknown[] = [];
  bot.catch((err) => {
    errors.push(err.error);
  });

  return { bot, queries, errors, seen };
}

function inlineQuery(from: { id: number; language_code?: string }, query = ""): Update {
  return {
    update_id: 1,
    inline_query: {
      id: "q1",
      from: { id: from.id, is_bot: false, first_name: "U", language_code: from.language_code },
      query,
      offset: "",
    },
  };
}

describe("chatless updates (inline mode)", () => {
  it("reach handlers instead of throwing on the session", async () => {
    const { bot, errors, seen } = harness();

    await bot.handleUpdate(inlineQuery({ id: 42 }));

    expect(errors).toEqual([]);
    expect(seen).toHaveLength(1);
  });

  it("use the stored language preference", async () => {
    const { bot, seen } = harness({ 42: { lang: "en" } });

    await bot.handleUpdate(inlineQuery({ id: 42, language_code: "fa" }));

    expect(seen[0]._("common.text_direction")).toBe("ltr");
  });

  it("fall back to the client language for a user with no row", async () => {
    const { bot, seen } = harness();

    await bot.handleUpdate(inlineQuery({ id: 42, language_code: "en" }));

    expect(seen[0]._("common.text_direction")).toBe("ltr");
  });

  it("fall back to Persian when nothing is known", async () => {
    const { bot, seen } = harness();

    await bot.handleUpdate(inlineQuery({ id: 42 }));

    expect(seen[0]._("common.text_direction")).toBe("rtl");
  });

  it("skip the conversations layer — no replay-log read under a bogus key", async () => {
    const { bot, queries } = harness();

    await bot.handleUpdate(inlineQuery({ id: 42 }));

    expect(queries.filter((q) => /\bconversations\b/i.test(q.sql))).toEqual([]);
  });
});

describe("chat updates (regression)", () => {
  it("still hydrate the session and still consult the conversations layer", async () => {
    const { bot, errors, seen, queries } = harness({ 42: { lang: "en" } });

    await bot.handleUpdate({
      update_id: 2,
      message: {
        message_id: 10,
        date: 0,
        chat: { id: 42, type: "private", first_name: "U" },
        from: { id: 42, is_bot: false, first_name: "U" },
        text: "hello",
      },
    });

    expect(errors).toEqual([]);
    expect(seen).toHaveLength(1);
    expect(seen[0].session.lang).toBe("en");
    expect(seen[0]._("common.text_direction")).toBe("ltr");
    expect(queries.some((q) => /\bconversations\b/i.test(q.sql))).toBe(true);
  });
});

describe("group updates", () => {
  const groupMessage = (fromId: number, updateId: number): Update => ({
    update_id: updateId,
    message: {
      message_id: updateId,
      date: 0,
      chat: { id: -100123, type: "supergroup", title: "G" },
      from: { id: fromId, is_bot: false, first_name: "U" },
      text: "hello",
    },
  });

  it("give each member their own language, not the first speaker's", async () => {
    const { bot, errors, seen } = harness({ 1: { lang: "en" }, 2: { lang: "fa" } });

    await bot.handleUpdate(groupMessage(1, 10));
    await bot.handleUpdate(groupMessage(2, 11));

    expect(errors).toEqual([]);
    expect(seen.map((ctx) => ctx._("common.text_direction"))).toEqual(["ltr", "rtl"]);
  });

  it("do not cache a language in the group's shared session", async () => {
    const { bot, seen } = harness({ 1: { lang: "en" } });

    await bot.handleUpdate(groupMessage(1, 12));

    expect(seen[0].session.lang).toBeUndefined();
  });
});
