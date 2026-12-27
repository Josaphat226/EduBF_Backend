const db = require('../database/database')

async function lireParametres() {
  const { rows } = await db.query('SELECT cle, valeur FROM mobile_parametres')
  const p = Object.fromEntries(rows.map((r) => [r.cle, r.valeur]))
  return {
    actuel: parseInt(p.build_actuel, 10) || 0,
    minimum: parseInt(p.build_minimum, 10) || 0,
    lien: p.lien_apk || null,
  }
}

module.exports = { lireParametres }
