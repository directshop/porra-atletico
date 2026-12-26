-- Porra Atlético de Madrid Forever: esquema inicial

CREATE TABLE players (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  pin_hash      TEXT    NOT NULL,
  pin_salt      TEXT    NOT NULL,
  is_admin      INTEGER NOT NULL DEFAULT 0,
  failed        INTEGER NOT NULL DEFAULT 0,   -- PIN fallados seguidos
  locked_until  INTEGER NOT NULL DEFAULT 0,   -- ms epoch
  created_at    INTEGER NOT NULL
);

CREATE TABLE sessions (
  token_hash  TEXT    PRIMARY KEY,            -- sha-256 del token de la cookie
  player_id   INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  created_at  INTEGER NOT NULL,
  last_seen   INTEGER NOT NULL
);
CREATE INDEX sessions_player ON sessions(player_id);

CREATE TABLE matches (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  espn_id         TEXT    UNIQUE,             -- NULL si lo ha creado el admin a mano
  competition     TEXT    NOT NULL,
  stage           TEXT,
  kickoff         INTEGER NOT NULL,           -- ms epoch UTC
  time_tbc        INTEGER NOT NULL DEFAULT 0, -- hora por confirmar
  home_name       TEXT    NOT NULL,
  away_name       TEXT    NOT NULL,
  home_logo       TEXT,
  away_logo       TEXT,
  atleti_home     INTEGER NOT NULL,
  home_goals      INTEGER,
  away_goals      INTEGER,
  status          TEXT    NOT NULL DEFAULT 'scheduled', -- scheduled | live | final | postponed | canceled
  manual_kickoff  INTEGER NOT NULL DEFAULT 0, -- el admin fijó la fecha: la sincronización no la toca
  manual_result   INTEGER NOT NULL DEFAULT 0, -- el admin fijó el resultado: la sincronización no lo toca
  hidden          INTEGER NOT NULL DEFAULT 0, -- fuera de la porra
  updated_at      INTEGER NOT NULL
);
CREATE INDEX matches_kickoff ON matches(kickoff);

CREATE TABLE predictions (
  player_id   INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  match_id    INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  home_goals  INTEGER NOT NULL,
  away_goals  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (player_id, match_id)
);
CREATE INDEX predictions_match ON predictions(match_id);

CREATE TABLE settings (
  key    TEXT PRIMARY KEY,
  value  TEXT NOT NULL
);

-- Contador de intentos (login y código de grupo) por IP
CREATE TABLE throttle (
  key       TEXT    PRIMARY KEY,
  count     INTEGER NOT NULL,
  reset_at  INTEGER NOT NULL
);

-- La porra empieza el 13/10/2026: los partidos anteriores no se importan.
INSERT INTO settings (key, value) VALUES ('since', '2026-10-13');
