-- Pidgin mode removed (owner request 2026-12-25). Drop the stored
-- language_style preference for every user; Biz now uses clear
-- professional English by default and only matches Pidgin when the
-- user writes that way or explicitly asks in conversation.
UPDATE user_settings
SET preferences = preferences - 'language_style',
    updated_at = now()
WHERE preferences ? 'language_style';
