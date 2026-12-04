-- Self-paced quizzes: a game the players take alone on their own phones, with no host.
-- 'live' games keep running in the GameRoom Durable Object; 'self' games have no Durable Object at all.
ALTER TABLE game_sessions ADD COLUMN mode TEXT NOT NULL DEFAULT 'live' CHECK (mode IN ('live', 'self'));

-- One row per player who takes a self-paced quiz. Only the hash of the player's secret is stored.
CREATE TABLE self_attempts (
  id                  TEXT PRIMARY KEY,
  game_id             TEXT NOT NULL REFERENCES game_sessions (id) ON DELETE CASCADE,
  nickname            TEXT NOT NULL,
  avatar              TEXT NOT NULL,
  token_hash          TEXT NOT NULL UNIQUE,
  question_order_json TEXT NOT NULL CHECK (json_valid(question_order_json)),
  position            INTEGER NOT NULL DEFAULT 0 CHECK (position >= 0),
  phase               TEXT NOT NULL DEFAULT 'ask' CHECK (phase IN ('ask', 'feedback', 'done')),
  served_at_ms        INTEGER,
  served_options_json TEXT CHECK (served_options_json IS NULL OR json_valid(served_options_json)),
  answer_option_id    TEXT,
  answer_correct      INTEGER CHECK (answer_correct IS NULL OR answer_correct IN (0, 1)),
  answer_points       INTEGER NOT NULL DEFAULT 0,
  points              INTEGER NOT NULL DEFAULT 0,
  correct_count       INTEGER NOT NULL DEFAULT 0,
  max_points          INTEGER NOT NULL DEFAULT 0,
  finished_at         TEXT,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_self_attempts_game ON self_attempts (game_id, created_at);
