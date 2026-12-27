-- Espace « Application mobile ». Tables NOUVELLES : rien d'existant n'est modifié.
CREATE TABLE IF NOT EXISTS mobile_parametres (
  cle    VARCHAR(40) PRIMARY KEY,
  valeur TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mobile_installations (
  installation_id VARCHAR(32) PRIMARY KEY,
  user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  plateforme VARCHAR(10) NOT NULL DEFAULT 'android',
  version    VARCHAR(20),
  build      INTEGER NOT NULL DEFAULT 0,
  premiere   TIMESTAMP NOT NULL DEFAULT now(),
  derniere   TIMESTAMP NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_mobile_inst_user ON mobile_installations (user_id);

CREATE TABLE IF NOT EXISTS mobile_telechargements (
  id            BIGSERIAL PRIMARY KEY,
  visiteur_hash VARCHAR(64) NOT NULL,
  created_at    TIMESTAMP NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_mobile_dl_date ON mobile_telechargements (created_at);

CREATE TABLE IF NOT EXISTS mobile_notifications (
  id        BIGSERIAL PRIMARY KEY,
  titre     VARCHAR(80) NOT NULL,
  message   VARCHAR(240) NOT NULL,
  page      VARCHAR(20),
  envoye_le TIMESTAMP NOT NULL DEFAULT now()
);

ALTER TABLE mobile_parametres      ENABLE ROW LEVEL SECURITY;
ALTER TABLE mobile_installations   ENABLE ROW LEVEL SECURITY;
ALTER TABLE mobile_telechargements ENABLE ROW LEVEL SECURITY;
ALTER TABLE mobile_notifications   ENABLE ROW LEVEL SECURITY;
