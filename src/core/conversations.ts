import { Bot, NextFunction } from "grammy";
import { conversations, createConversation } from "@grammyjs/conversations";

import { MyContext, MyConversationContext } from "../types/context";
import { Env } from "../types";
import { ConversationSpec } from "./module";
import { d1ConversationStorage } from "./conversationStorage";
import { defaultParseMode } from "./parseMode";
import { getTranslator } from "../utils/i18n";

/**
 * How long a wizard may sit idle before it gives up on the user.
 *
 * Without a limit an abandoned form is immortal: the next thing that person types
 * — days later, about something unrelated — gets swallowed as an answer to a
 * question they have long forgotten. On timeout the plugin halts the conversation
 * with `next: true`, so the late update flows on to the normal handlers as if no
 * wizard had ever been open.
 */
const WIZARD_IDLE_TIMEOUT_MS = 30 * 60 * 1000;

/**
 * Installs the conversations plugin and mounts every module's wizards.
 *
 * Must run *before* the module composers are attached: while a wizard is active
 * it consumes the update, and if a module's `on("message:text")` handler were
 * mounted first it would swallow the user's answer instead.
 *
 * ## Why each wizard is mounted inside a wrapper middleware
 *
 * Conversations build their context objects from scratch on every replay, so
 * `ctx.env` and `ctx._` — which the outside middleware in `core/bot.ts` attaches —
 * do not exist inside a wizard. They are re-attached via the `plugins` option.
 *
 * `env` comes from the closure (a Worker calls `createBot` per request, so it is
 * always the current request's bindings). The *language* is the interesting part:
 * the outer middleware resolved it into `ctx._`, which conversations cannot see.
 *
 * Resolving it with `conversation.external()` inside a `plugins` factory would work
 * — but the factory is invoked once per consumed update, from inside `wait()`
 * (`conversation.js`: `const middleware = await this.plugins(this)`), so a lookup
 * there would repeat for every step of every wizard and add an entry to the replay
 * log each time.
 *
 * Mounting each wizard behind a thin wrapper instead means the translator is taken
 * once, from the *outside* context the binder in `core/bot.ts` already prepared, and
 * captured in a plain closure. It used to be rebuilt from `ctx.session.lang`, which
 * is per *chat*: in a group that is one language for everybody. `ctx._` is already
 * per user. The `plugins` array is then static data with no replay interaction at
 * all. Building the middleware per update costs a few closures.
 */
export function installConversations(
  bot: Bot<MyContext>,
  env: Env,
  specs: ConversationSpec[],
): void {
  // Only updates that belong to a chat. A wizard is a dialogue in one chat, so a
  // chatless update (`inline_query`, `chosen_inline_result`) can neither enter nor
  // advance one — and letting it through costs two things:
  //
  //  - The wrappers below read `ctx.session`, which *throws* when there is no chat
  //    (the session key is the chat id). `ctx.session?.lang` does not help: the
  //    getter is what throws, not a property of `undefined`.
  //  - The plugin computes its storage key as `prefix + getStorageKey(ctx)`, and
  //    `"" + undefined` is the string `"undefined"`, so its own no-key guard never
  //    fires and every inline query — one per keystroke — would read a replay log
  //    stored under that literal key.
  //
  // The consequence for handlers: `ctx.conversation` does not exist on chatless
  // updates, even though `MyContext` types it as present. Inline handlers have no
  // reason to touch it.
  const chatScoped = bot.filter((ctx) => ctx.chatId !== undefined);

  // NOTE: this middleware reads the conversation store on *every* update, not just
  // updates that involve a wizard (`plugin.js`: `const state = await
  // storage.read() ?? {}` runs unconditionally). That is one extra D1 lookup per
  // update, by primary key. Writes are conditional and only happen when a
  // conversation is actually entered or advanced.
  chatScoped.use(
    conversations<MyContext, MyConversationContext>({
      storage: d1ConversationStorage(env.DB),
    }),
  );

  for (const spec of specs) {
    chatScoped.use(async (ctx, next) => {
      // Bound by the language binder in `core/bot.ts`, which runs before this layer.
      // The fallback only matters for a context built without that binder (tests).
      const translate = typeof ctx._ === "function" ? ctx._ : getTranslator("fa");

      const middleware = createConversation<MyContext, MyConversationContext>(
        spec.builder,
        {
          id: spec.id,
          maxMillisecondsToWait: WIZARD_IDLE_TIMEOUT_MS,
          plugins: [
            async (
              conversationCtx: MyConversationContext,
              conversationNext: NextFunction,
            ) => {
              conversationCtx.env = env;
              conversationCtx._ = translate;
              conversationCtx.api.config.use(defaultParseMode);
              await conversationNext();
            },
          ],
        },
      );

      return middleware(ctx, next);
    });
  }
}
