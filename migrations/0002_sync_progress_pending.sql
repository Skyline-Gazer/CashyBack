-- Pending in-window pagination resume for JD auto sync
ALTER TABLE provider_sync_cursor ADD COLUMN pending_window_start TEXT;
ALTER TABLE provider_sync_cursor ADD COLUMN pending_window_end TEXT;
ALTER TABLE provider_sync_cursor ADD COLUMN pending_next_page INTEGER;