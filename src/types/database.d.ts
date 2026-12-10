/**
 * Row shapes for the tables created by `migrations/`.
 *
 * These are hand-maintained: D1 has no codegen step, so a column added by a migration
 * must be added here too or `first<T>()` will hand you a type that quietly lies. When you
 * add a table, add its interface here in the same order the migration creates it.
 */

/**
 * SQLite boolean representation in Cloudflare D1 (0 = false, 1 = true)
 */
export type SQLiteBoolean = 0 | 1;

// ============================================================================
// Database Tables
// ============================================================================

/**
 * Telegram bot user record
 */
export interface User {
  id: number; // Telegram numeric ID
  first_name: string;
  last_name: string | null;
  username: string | null;
  balance: number; // Account balance, in the unit `common.toman` names
  lang: string; // e.g. 'fa' or 'en'
  referral: number | null; // Referrer user ID
  created_at: string; // ISO 8601 string / SQLite DATETIME
  /** Set when Telegram reported the user blocked the bot; NULL = reachable */
  blocked_at: string | null;
}

/**
 * System administrators
 *
 * The owner is **not** in this table — they come from `env.OWNER`, so the bot has an
 * admin before the first migration has ever run.
 */
export interface Admin {
  user_id: number;
  added_by: number | null;
  created_at: string;
}

/**
 * A queued/running/finished broadcast job
 */
export type BroadcastStatus = "queued" | "running" | "done" | "cancelled";

export interface Broadcast {
  id: number;
  /** The message body, already rendered in the language it will be sent in. */
  message: string;
  /** 'HTML' or NULL. Validated against Telegram before the job was queued. */
  parse_mode: string | null;
  created_by: number;
  status: BroadcastStatus;
  /** Keyset cursor: the highest users.id already attempted. 0 = nothing yet. */
  cursor_user_id: number;
  sent_count: number;
  failed_count: number;
  created_at: string;
  finished_at: string | null;
  /**
   * While a drain invocation is working on this job, the instant its claim
   * expires. NULL = unclaimed. See `claimBatch` in the broadcasts repository.
   */
  lease_until: string | null;
}

/**
 * One row of the conversation replay log (`conversations`).
 *
 * Named `…Row` because the conversations plugin already owns the name
 * `Conversation` in this codebase.
 */
export interface ConversationRow {
  key: string; // ctx.chatId, the plugin's default storage key
  data: string; // JSON-serialised VersionedState<ConversationData>
  updated_at: string;
}

/**
 * The container a style's `source` is sent in: `InputRichMessage.markdown` or `.html`.
 * Markdown unless the user asked for HTML with `/rich html`.
 */
export type StyleFormat = "markdown" | "html";

/**
 * A rich message the Styler sent, kept so its Share button can be answered
 * (`migrations/0006_styles.sql`).
 */
export interface Style {
  /** 12-character random token: the inline query text and the inline result id. */
  id: string;
  /** Whoever triggered the conversion — the only account the inline answer serves. */
  user_id: number;
  format: StyleFormat;
  /** Exactly what is sent as the rich message's markdown/html. */
  source: string;
  is_rtl: SQLiteBoolean;
  /** Plain first line, at most 64 characters — the inline article's title. */
  title: string;
  created_at: string;
}
