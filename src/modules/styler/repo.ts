// =============================================================================
// Data handlers for the Styler's own table (`styles`, migration 0006).
//
// The table belongs to this module alone, so its queries live here and nowhere
// else — `pnpm check:layer` fails the build if SQL turns up in a handler.
// =============================================================================

import { D1Database } from "@cloudflare/workers-types";
import { repo } from "../../core/db/model";
import { Styles } from "../../core/db/models";
import { Style, StyleFormat } from "../../types/database";

/** How many styles are kept per user; older ones are pruned on every insert. */
export const STYLES_KEPT_PER_USER = 100;

export interface NewStyle {
  id: string;
  userId: number;
  format: StyleFormat;
  source: string;
  isRtl: boolean;
  title: string;
}

/**
 * Records a style that was just sent. Returns whether the row landed.
 *
 * Never throws: by the time this runs the message — with its Share button — is
 * already in the chat, so a failed write must not turn into an error reply for
 * something that visibly worked. The caller logs; the button then answers like an
 * unknown id (an invitation), which is the honest outcome.
 */
export async function createStyle(db: D1Database, style: NewStyle): Promise<boolean> {
  try {
    const result = await repo(db, Styles).insert({
      id: style.id,
      user_id: style.userId,
      format: style.format,
      source: style.source,
      is_rtl: style.isRtl ? 1 : 0,
      title: style.title,
    });
    return result.meta.changes > 0;
  } catch (err) {
    console.error(`styler: could not store style ${style.id}:`, err);
    return false;
  }
}

/** One style by id, or null. The id is whatever the user's inline query said. */
export function findStyle(db: D1Database, id: string): Promise<Style | null> {
  return repo(db, Styles).get(id);
}

/**
 * Keeps only the newest `keep` styles for one user.
 *
 * `rowid` breaks ties within the same second — `created_at` has one-second
 * resolution and a user converting several messages quickly would otherwise make
 * "newest" ambiguous. Best-effort: a failed prune costs storage, not correctness.
 */
export async function pruneStyles(
  db: D1Database,
  userId: number,
  keep: number = STYLES_KEPT_PER_USER,
): Promise<void> {
  try {
    await db
      .prepare(
        `DELETE FROM styles
          WHERE user_id = ?
            AND id NOT IN (SELECT id FROM styles WHERE user_id = ?
                           ORDER BY created_at DESC, rowid DESC LIMIT ?)`,
      )
      .bind(userId, userId, keep)
      .run();
  } catch (err) {
    console.error(`styler: could not prune styles for ${userId}:`, err);
  }
}
