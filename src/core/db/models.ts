// =============================================================================
// Model definitions — one per D1 table, mirroring `types/database.d.ts`.
//
// `defineModel` makes the `columns` record exhaustive: a column added to the
// row interface without being declared here (or the reverse) is a compile
// error. Table names must match `migrations/0001_baseline.sql` exactly — they
// are inlined into every generated query, and D1 has no way to validate them.
//
// SQLite stores booleans as 0/1 (`SQLiteBoolean` in `types/database.d.ts`);
// write `1`/`0` through this layer, never `true`/`false`.
// =============================================================================

import {
  Admin,
  Broadcast,
  ConversationRow,
  Style,
  User,
} from "../../types/database";
import { defineModel } from "./model";

/** Telegram bot users (`users`). */
export const Users = defineModel<User>({
  table: "users",
  key: "id",
  columns: {
    id: 1,
    first_name: 1,
    last_name: 1,
    username: 1,
    balance: 1,
    lang: 1,
    referral: 1,
    created_at: 1,
    blocked_at: 1,
  },
});

/** Dynamically granted admins (`admins`). */
export const Admins = defineModel<Admin>({
  table: "admins",
  key: "user_id",
  columns: { user_id: 1, added_by: 1, created_at: 1 },
});

/**
 * Broadcast jobs (`broadcasts`).
 *
 * Deliberately *no* `touch`: the drain advances `cursor_user_id` every minute
 * and that is not a modification anyone reads. `finished_at` is written
 * explicitly by the completion path, which is a different event from an update.
 */
export const Broadcasts = defineModel<Broadcast>({
  table: "broadcasts",
  key: "id",
  columns: {
    id: 1,
    message: 1,
    parse_mode: 1,
    created_by: 1,
    status: 1,
    cursor_user_id: 1,
    sent_count: 1,
    failed_count: 1,
    created_at: 1,
    finished_at: 1,
    lease_until: 1,
  },
});

/**
 * Conversation replay log for @grammyjs/conversations (`conversations`).
 *
 * Written by the storage adapter in `core/conversationStorage.ts` through the
 * `conversations` repository; the `updated_at` index exists so abandoned
 * conversations can be swept.
 */
export const Conversations = defineModel<ConversationRow>({
  table: "conversations",
  key: "key",
  columns: { key: 1, data: 1, updated_at: 1 },
});

/** Rich messages sent by the Styler (`styles`), owned by `modules/styler/repo.ts`. */
export const Styles = defineModel<Style>({
  table: "styles",
  key: "id",
  columns: {
    id: 1,
    user_id: 1,
    format: 1,
    source: 1,
    is_rtl: 1,
    title: 1,
    created_at: 1,
  },
});
