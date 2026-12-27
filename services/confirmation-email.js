// Code de vérification à 4 chiffres envoyé par e-mail (inscription mobile).
const crypto = require('crypto')
const { Resend } = require('resend')
const db = require('../database/database')

const resend = new Resend(process.env.RESEND_API_KEY)
const DUREE_MINUTES = 15
const DELAI_SECONDES = 60
const MAX_CODES_PAR_JOUR = 5
const MAX_ESSAIS = 5

// Seule l'empreinte est stockée (avec le secret serveur : la base seule ne suffit pas).
const empreinte = (userId, code) =>
  crypto.createHmac('sha256', process.env.JWT_SECRET).update(`${userId}:${code}`).digest('hex')

const echapper = (s) => String(s).replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
))

// Renvoie 'envoye', 'attendre' (moins d'une minute), 'limite' (5 par jour) ou 'echec'.
async function envoyerCode(user) {
  const { rows } = await db.query(
    `SELECT COUNT(*)::int AS n,
            COALESCE(BOOL_OR(created_at > NOW() - ($2 || ' seconds')::interval), FALSE) AS recent
       FROM confirmations_email
      WHERE user_id = $1 AND created_at > NOW() - INTERVAL '24 hours'`,
    [user.id, String(DELAI_SECONDES)]
  )
  if (rows[0].recent) return 'attendre'
  if (rows[0].n >= MAX_CODES_PAR_JOUR) return 'limite'

  const code = String(crypto.randomInt(0, 10000)).padStart(4, '0')
  await db.query('UPDATE confirmations_email SET utilise = TRUE WHERE user_id = $1', [user.id])
  const { rows: cree } = await db.query(
    `INSERT INTO confirmations_email (user_id, token_hash, expire_le)
     VALUES ($1, $2, NOW() + ($3 || ' minutes')::interval) RETURNING id`,
    [user.id, empreinte(user.id, code), String(DUREE_MINUTES)]
  )

  try {
    const { error } = await resend.emails.send({
      from: 'EduBF <noreply@edubf.net>',
      to: user.email,
      subject: `${code} est ton code EduBF`,
      html: `
        <div style="font-family:sans-serif;max-width:500px;margin:0 auto;padding:2rem;text-align:center;">
          <div style="font-size:1.5rem;font-weight:900;color:#F59E0B;">EDUBF</div>
          <h2 style="color:#0F172A;">Bonjour ${echapper(user.nom_complet)}</h2>
          <p style="color:#475569;">Saisis ce code dans l'application pour vérifier ton compte :</p>
          <div style="font-size:2.2rem;font-weight:900;letter-spacing:0.5rem;color:#0F172A;margin:1.5rem 0;">${code}</div>
          <p style="color:#94A3B8;font-size:0.85rem;">Ce code expire dans ${DUREE_MINUTES} minutes. Si tu n'as pas créé de compte sur EduBF, ignore cet e-mail.</p>
        </div>
      `,
    })
    if (error) throw new Error(error.message)
    return 'envoye'
  } catch (err) {
    console.error('Erreur envoi du code de vérification:', err.message)
    // Échec d'envoi : on ne le compte pas, la personne peut réessayer tout de suite.
    await db.query('DELETE FROM confirmations_email WHERE id = $1', [cree[0].id])
    return 'echec'
  }
}

// Renvoie 'ok', 'faux' ou 'expire' (expiré, déjà utilisé ou trop d'essais).
async function verifierCode(userId, code) {
  const { rows } = await db.query(
    `UPDATE confirmations_email SET tentatives = tentatives + 1
      WHERE id = (SELECT id FROM confirmations_email
                   WHERE user_id = $1 AND utilise = FALSE AND expire_le > NOW()
                   ORDER BY id DESC LIMIT 1)
        AND tentatives < $2
      RETURNING id, token_hash`,
    [userId, MAX_ESSAIS]
  )
  if (!rows[0]) return 'expire'

  const recu = Buffer.from(empreinte(userId, String(code || '')))
  const attendu = Buffer.from(rows[0].token_hash)
  if (recu.length !== attendu.length || !crypto.timingSafeEqual(recu, attendu)) return 'faux'

  await db.query('UPDATE confirmations_email SET utilise = TRUE WHERE id = $1', [rows[0].id])
  await db.query('UPDATE users SET email_verifie = 1 WHERE id = $1', [userId])
  return 'ok'
}

module.exports = { envoyerCode, verifierCode }