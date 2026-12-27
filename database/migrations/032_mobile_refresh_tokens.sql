-- Jetons de rafraîchissement pour l'application mobile.
-- Table NOUVELLE : aucune table existante n'est modifiée.
-- ON DELETE CASCADE : supprimer un utilisateur (admin) supprime aussi ses jetons,
-- donc cette table ne peut jamais bloquer une suppression existante.

CREATE TABLE IF NOT EXISTS mobile_refresh_tokens (
  id          SERIAL PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  TEXT NOT NULL UNIQUE,
  famille     TEXT NOT NULL,
  appareil    VARCHAR(100),
  cree_le     TIMESTAMP NOT NULL DEFAULT now(),
  expire_le   TIMESTAMP NOT NULL,
  utilise_le  TIMESTAMP,
  revoque     BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE INDEX IF NOT EXISTS idx_mrt_user    ON mobile_refresh_tokens (user_id);
CREATE INDEX IF NOT EXISTS idx_mrt_famille ON mobile_refresh_tokens (famille);