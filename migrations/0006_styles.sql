-- =============================================================================
-- 0006 — Styles
--
-- One row per rich message the Styler module sent successfully. The row exists so
-- an inline query can turn a Share button's id back into content: the button is a
-- plain `switch_inline_query` carrying `id`, and the inline answer needs the source.
--
--  * `id` is a 12-character random token (`randomToken` in `src/utils/random.ts`),
--    used verbatim as the inline query and as the inline result id (1–64 bytes).
--  * `user_id` is whoever triggered the conversion, and the only account the inline
--    answer will show the article to. Deliberately **no** foreign key to `users`:
--    `/rich` works in groups, and someone using it there may never have started the
--    bot. Giving them a `users` row would put them in the broadcast audience, where
--    every send to them fails.
--  * `source` is exactly what goes into `InputRichMessage.markdown` / `.html`, after
--    the client's entities were re-injected — so a share renders what the chat got.
--  * Only successful sends are stored; refused attempts leave nothing behind.
--  * The newest 100 per user are kept (`pruneStyles`); the index serves both that
--    and any per-user listing.
-- =============================================================================

CREATE TABLE IF NOT EXISTS styles
(
    id         TEXT PRIMARY KEY,
    user_id    INTEGER  NOT NULL,
    format     TEXT     NOT NULL CHECK (format IN ('markdown', 'html')),
    source     TEXT     NOT NULL,
    is_rtl     INTEGER  NOT NULL DEFAULT 0,
    title      TEXT     NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_styles_user_created ON styles (user_id, created_at DESC);
