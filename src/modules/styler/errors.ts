import { GrammyError } from "grammy";
import type { TranslationPath } from "../../types/i18n";
import { MAX_CODE_POINTS } from "./detect";

// =============================================================================
// Telegram's refusals of a rich message → what to tell the author.
//
// Rich content has no syntax errors (probe: Markdown renders broken input
// literally, HTML auto-closes tags), so a refusal is always about a limit or a
// resource. The descriptions carry no offsets, so the reply names the limit and
// stops there.
// =============================================================================

/** A reply for the author: a locale key and its slots. `null` means "say nothing". */
export interface Problem {
  key: TranslationPath;
  args?: Record<string, string | number>;
}

/** Refusal codes with a dedicated explanation, matched against the description. */
const KNOWN: readonly [RegExp, TranslationPath][] = [
  [/RICH_MESSAGE_TEXT_TOO_LONG/, "styler.too_long_chars"],
  [/RICH_MESSAGE_BLOCKS_TOO_MANY/, "styler.too_many_blocks"],
  [/RICH_MESSAGE_DEPTH_INVALID/, "styler.too_deep"],
  [/RICH_MESSAGE_TABLE_COLS_TOO_MANY/, "styler.too_many_columns"],
  [/RICH_MESSAGE_\w*NO_MEDIA_FOUND/, "styler.media_failed"],
  [/\bBUTTON_\w+/, "styler.button_invalid"],
];

/** Longest Telegram description quoted back to the user. */
const MAX_DESCRIPTION = 200;

/**
 * Classifies a failed `sendRichMessage`.
 *
 *  - Known refusal codes get their own explanation.
 *  - 429 → "try again in N seconds".
 *  - 403 → `null`: the bot was blocked or removed, so there is no one to tell.
 *  - Any other Telegram error → `send_failed` with Telegram's own description.
 *  - Anything that is not a Telegram error (network, bug) → rethrown, so the global
 *    error handler logs it and shows its generic message.
 *
 * `too_long_chars` here is the server-side backstop of the pre-flight check, so
 * the caller passes the source's length for the message.
 */
export function classifySendError(err: unknown, codePoints: number): Problem | null {
  if (!(err instanceof GrammyError)) throw err;

  if (err.error_code === 403) return null;

  if (err.error_code === 429) {
    return { key: "styler.flood", args: { seconds: err.parameters.retry_after ?? 30 } };
  }

  for (const [pattern, key] of KNOWN) {
    if (pattern.test(err.description)) {
      return key === "styler.too_long_chars"
        ? { key, args: { count: codePoints, max: MAX_CODE_POINTS } }
        : { key };
    }
  }

  const description = err.description.replace(/^Bad Request:\s*/i, "").slice(0, MAX_DESCRIPTION);
  return { key: "styler.send_failed", args: { error: description } };
}
