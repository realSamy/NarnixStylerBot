-- =============================================================================
-- 0005 — Remove the support-ticket system
--
-- This bot has no ticket module: support threads in private-chat forum topics were
-- more machinery than it needs, and their relay claimed every threaded message in any
-- chat it saw. This drops everything 0001–0003 created for it:
--
--  * `ticket_messages` (0001, extended by 0002) and `tickets` (0001). Their indexes go
--    with them. `ticket_messages` first: it references `tickets`.
--  * `users.simple_messages_at` / `users.style_hint_at` (0003), the per-reader
--    "rich vs. plain" preference that only the ticket recap read.
--
-- Earlier migrations are left as they are, per the convention in 0001: a database
-- that already applied them reaches the same schema as a fresh one by applying this.
-- `ALTER TABLE … DROP COLUMN` needs SQLite 3.35+, which D1 and miniflare both have;
-- neither column is indexed or constrained, which DROP COLUMN would refuse.
-- =============================================================================

DROP TABLE IF EXISTS ticket_messages;
DROP TABLE IF EXISTS tickets;

ALTER TABLE users DROP COLUMN simple_messages_at;
ALTER TABLE users DROP COLUMN style_hint_at;
