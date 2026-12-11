import { InlineKeyboard } from "grammy";
import { MyContext } from "../../types/context";
import { esc } from "../../core/wizard";
import { normalizeLanguage } from "../../utils/i18n";
import {
  ensureUser as ensureUserRecord,
} from "../../core/db/repositories/users";

/** Credit granted to the inviter the first time a referral link is redeemed. */

/**
 * Whether a redeemed referral actually pays `REFERRAL_BONUS` into the inviter's
 * balance.
 *
 * Off in this base on purpose. The wallet itself exists — the admin panel's
 * balance lever and the `toman` formatter are built on it — but a template that
 * moves real money the moment someone shares a link is a decision, not a
 * default. Turn this on in a bot that has a wallet and `processReferral` below
 * behaves exactly as it reads.
 *
 * Off, nothing is lost: the link still records the inviter, and the inviter
 * still gets the join notice — only without the amount line.
 *
 * Same shape as the channel lock's `ON_CHECK_FAILURE`: one named constant, one
 * documented flip, no hidden configuration.
 */
export const CREDIT_REFERRAL_BONUS = false;

/**
 * Ensures the user exists in D1 and keeps their name/username updated.
 *
 * `lang` is written on insert only. It is the user's *choice* once they have one,
 * and the value here is derived from the Telegram client language, so updating it
 * on every `/start` would silently revert a deliberate switch. The value comes from
 * `ctx.session.lang` — already resolved by the binder in `core/bot.ts` — so the
 * derivation exists in exactly one place and the session cache and the stored row
 * cannot disagree about a brand-new user.
 *
 * `blocked_at` is cleared, because the only way back into this function is a message
 * from the user, which is proof they have not blocked the bot. Without this a user
 * who blocked, was marked by a failed broadcast, and then came back would stay
 * excluded from every future broadcast forever.
 */
export async function ensureUser(ctx: MyContext): Promise<void> {
  const from = ctx.from;
  if (!from) return;

  const lang = ctx.session.lang ?? normalizeLanguage(from.language_code);

  await ensureUserRecord(ctx.env.DB, {
    id: from.id,
    firstName: from.first_name,
    lastName: from.last_name || null,
    username: from.username || null,
    lang,
  });
}

/**
 * Displays the main menu to the user
 */
export async function showMainMenu(ctx: MyContext, isEdit = false): Promise<void> {
  const userId = ctx.from?.id;
  if (!userId) return;

  // 1. Ensure user is in D1
  await ensureUser(ctx);

  // 2. Build Main Menu Keyboard
  //
  // This is the one place a new bot almost always has to edit, so it is kept deliberately
  // thin: the rows below are the ones every module in the base actually handles.
  // Add your feature entry points above the share row and keep language last —
  // users learn menu positions, and a settings row that moves between releases is worse
  // than one that is slightly out of the way.
  const keyboard = new InlineKeyboard()
      // Handled by the language module, not this one. A user whose Telegram client
      // reports a language the bot has no copy for silently lands on the default,
      // so there has to be a way to change it from inside the bot.
      .text(ctx._("language.button"), "user_language").row();

  const welcomeText = ctx._("welcome", {
    name: esc(ctx.from?.first_name || ctx._("common.user")),
  });

  if (isEdit && ctx.callbackQuery) {
    await ctx.editMessageText(welcomeText, {
      reply_markup: keyboard,
      parse_mode: "HTML",
    });
  } else {
    await ctx.reply(welcomeText, {
      reply_markup: keyboard,
      parse_mode: "HTML",
    });
  }
}