// ==========================================================================
// AUTHENTIFICATION DE L'APPLICATION MOBILE
// Monté dans server.js sur : /api/mobile/auth
//
//   POST /login     { email, mot_de_passe, appareil? }  -> jetons
//   POST /refresh   { refresh_token }                   -> nouveaux jetons
//   POST /logout    { refresh_token }                   -> déconnecte l'appareil
//
// Le site web n'utilise JAMAIS ces routes. Les routes existantes (/api/auth/...)
// ne sont pas modifiées.
// ==========================================================================

const express = require('express')
const bcrypt = require('bcrypt')
const crypto = require('crypto')
const { rateLimit, ipKeyGenerator } = require('express-rate-limit')
const db = require('../database/database')
const { envoyerEmailBienvenue } = require('../services/email')
const { envoyerCode, verifierCode } = require('../services/confirmation-email')
const { envoyerConfirmation, confirmerJeton, renvoyerConfirmation, pageConfirmation } = require('../services/confirmation-email')
const { DUREE_ACCES_SECONDES, jetonsConfigures, signerAcces, genererRefresh, hasher } = require('../utils/jetons')
const { OAuth2Client } = require('google-auth-library')
const clientGoogle = new OAuth2Client()


const router = express.Router()
const DUREE_REFRESH_JOURS = 60

const fail = (res, status, message) => res.status(status).json({ error: message })

// Limite par adresse + e-mail (et non par adresse seule) : plusieurs étudiants
// derrière la même adresse d'un opérateur mobile ne se bloquent pas entre eux.
const limiterLogin = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Trop de tentatives de connexion. Réessaie dans 15 minutes.' },
  keyGenerator: (req) => `${ipKeyGenerator(req.ip)}|${String((req.body && req.body.email) || '').toLowerCase().trim()}`,
})

const limiterRefresh = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Trop de requêtes. Réessaie plus tard.' },
})

router.use((req, res, next) => {
  if (!jetonsConfigures()) return fail(res, 503, 'Service mobile non configuré.')
  next()
})

function utilisateurPublic(user) {
  return {
    id: user.id,
    nom_complet: user.nom_complet,
    email: user.email,
    classe: user.classe,
    filiere: user.filiere,
  }
}

async function emettreJetons(user, famille, appareil) {
  const refresh = genererRefresh()
  await db.query(
    `INSERT INTO mobile_refresh_tokens (user_id, token_hash, famille, appareil, expire_le)
     VALUES ($1, $2, $3, $4, NOW() + ($5 || ' days')::interval)`,
    [user.id, refresh.empreinte, famille, appareil, String(DUREE_REFRESH_JOURS)]
  )
  const publique = utilisateurPublic(user)
  return {
    user: publique,
    access_token: signerAcces(publique),
    refresh_token: refresh.jeton,
    expires_in: DUREE_ACCES_SECONDES,
  }
}

const nettoyerAppareil = (v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 100) : null)

// Renvoie l'utilisateur si l'e-mail et le mot de passe correspondent, sinon null.
async function trouverUtilisateur(email, motDePasse) {
  const { rows } = await db.query('SELECT * FROM users WHERE email = $1', [email])
  const user = rows[0]
  if (!user || !(await bcrypt.compare(motDePasse, user.mot_de_passe))) return null
  return user
}

router.post('/login', limiterLogin, async (req, res, next) => {
  try {
    const email = String(req.body.email || '').toLowerCase().trim()
    const motDePasse = req.body.mot_de_passe
    if (!email || typeof motDePasse !== 'string' || !motDePasse) {
      return fail(res, 400, 'Email et mot de passe requis.')
    }

    const user = await trouverUtilisateur(email, motDePasse)
    if (!user) return fail(res, 401, 'Email ou mot de passe incorrect.')
    if (user.statut === 'suspendu') return fail(res, 403, 'Votre compte a été suspendu.')
    if (user.email_verifie === 0) {
      await envoyerCode(user)
      return res.status(403).json({
        error: 'Vérifie ton adresse e-mail avec le code reçu.',
        code: 'EMAIL_NON_VERIFIE',
      })
    }

    const famille = crypto.randomUUID()
    res.json(await emettreJetons(user, famille, nettoyerAppareil(req.body.appareil)))
  } catch (err) { next(err) }
})

router.post('/refresh', limiterRefresh, async (req, res, next) => {
  try {
    const jeton = req.body.refresh_token
    if (typeof jeton !== 'string' || !jeton) return fail(res, 400, 'Jeton manquant.')
    const empreinte = hasher(jeton)

    // Opération atomique : un jeton ne sert qu'une seule fois, même si
    // l'application l'envoie deux fois en même temps.
    const { rows: pris } = await db.query(
      `UPDATE mobile_refresh_tokens SET utilise_le = NOW()
        WHERE token_hash = $1 AND utilise_le IS NULL AND revoque = FALSE AND expire_le > NOW()
        RETURNING user_id, famille, appareil`,
      [empreinte]
    )

    if (!pris[0]) {
      // Jeton déjà utilisé = peut-être volé : on coupe toute la famille.
      const { rows: connu } = await db.query(
        'SELECT famille FROM mobile_refresh_tokens WHERE token_hash = $1', [empreinte]
      )
      if (connu[0]) {
        await db.query('UPDATE mobile_refresh_tokens SET revoque = TRUE WHERE famille = $1', [connu[0].famille])
      }
      return fail(res, 401, 'Session expirée. Reconnecte-toi.')
    }

    const { rows: users } = await db.query('SELECT * FROM users WHERE id = $1', [pris[0].user_id])
    const user = users[0]
    if (!user || user.statut === 'suspendu') {
      await db.query('UPDATE mobile_refresh_tokens SET revoque = TRUE WHERE famille = $1', [pris[0].famille])
      return fail(res, 401, 'Session expirée. Reconnecte-toi.')
    }

    res.json(await emettreJetons(user, pris[0].famille, pris[0].appareil))
  } catch (err) { next(err) }
})

router.post('/logout', limiterRefresh, async (req, res, next) => {
  try {
    const jeton = req.body.refresh_token
    if (typeof jeton === 'string' && jeton) {
      await db.query(
        `UPDATE mobile_refresh_tokens SET revoque = TRUE
          WHERE famille = (SELECT famille FROM mobile_refresh_tokens WHERE token_hash = $1)`,
        [hasher(jeton)]
      )
    }
    res.json({ success: true })
  } catch (err) { next(err) }
})



// Renvoi du lien de confirmation : 3 demandes par heure et par adresse.
const limiterRenvoi = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 3,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Trop de demandes. Réessaie plus tard.' },
  keyGenerator: (req) => `${ipKeyGenerator(req.ip)}|${String((req.body && req.body.email) || '').toLowerCase().trim()}`,
})

// Inscription : 5 comptes par heure et par adresse au maximum.
const limiterInscription = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Trop d\u2019inscriptions depuis cette connexion. Réessaie plus tard.' },
})

// Saisie et renvoi du code.
const limiterCode = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Trop de tentatives. Réessaie dans 15 minutes.' },
  keyGenerator: (req) => `${ipKeyGenerator(req.ip)}|${String((req.body && req.body.email) || '').toLowerCase().trim()}`,
})

router.post('/register', limiterInscription, async (req, res, next) => {
  try {
    const nom = String(req.body.nom_complet || '').trim()
    const email = String(req.body.email || '').toLowerCase().trim()
    const motDePasse = req.body.mot_de_passe
    const classe = String(req.body.classe || '').trim().slice(0, 100) || null
    const filiere = String(req.body.filiere || '').trim().slice(0, 100) || null

    if (nom.length < 2 || nom.length > 120 || !email || typeof motDePasse !== 'string' || !motDePasse) {
      return fail(res, 400, 'Tous les champs obligatoires doivent être remplis.')
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return fail(res, 400, 'Adresse email invalide.')
    }
    if (motDePasse.length < 8 || motDePasse.length > 72) {
      return fail(res, 400, 'Le mot de passe doit faire entre 8 et 72 caractères.')
    }

    const { rows: existant } = await db.query('SELECT * FROM users WHERE email = $1', [email])
    let user = existant[0]
    if (user) {
      // On ne modifie JAMAIS un compte existant. Seule reprise possible : la même
      // personne (même mot de passe) qui n'a pas encore saisi son code.
      const reprise = user.email_verifie === 0 && (await bcrypt.compare(motDePasse, user.mot_de_passe))
      if (!reprise) return fail(res, 409, 'Cet email est déjà utilisé.')
    } else {
      const hash = await bcrypt.hash(motDePasse, 12)
      try {
        const { rows } = await db.query(
          `INSERT INTO users
            (nom_complet, email, mot_de_passe, filiere_preferee, filiere, classe, email_verifie)
            VALUES ($1, $2, $3, $4, $4, $5, 0) RETURNING *`,
          [nom, email, hash, filiere, classe]
        )
        user = rows[0]
      } catch (e) {
        if (e.code === '23505') return fail(res, 409, 'Cet email est déjà utilisé.')
        throw e
      }
    }

    await envoyerCode(user)
    res.status(201).json({ verification_requise: true, email: user.email })
  } catch (err) { next(err) }
})

// Vérifie le code puis connecte la personne.
router.post('/verifier-code', limiterCode, async (req, res, next) => {
  try {
    const email = String(req.body.email || '').toLowerCase().trim()
    const motDePasse = req.body.mot_de_passe
    const code = String(req.body.code || '').trim()
    if (!email || typeof motDePasse !== 'string' || !motDePasse || !/^\d{4}$/.test(code)) {
      return fail(res, 400, 'Saisis le code à 4 chiffres.')
    }

    const user = await trouverUtilisateur(email, motDePasse)
    if (!user) return fail(res, 401, 'Email ou mot de passe incorrect.')
    if (user.statut === 'suspendu') return fail(res, 403, 'Votre compte a été suspendu.')

    if (user.email_verifie === 0) {
      const resultat = await verifierCode(user.id, code)
      if (resultat === 'faux') return fail(res, 400, 'Code incorrect.')
      if (resultat === 'expire') return fail(res, 400, 'Code expiré ou trop d\u2019essais. Demande un nouveau code.')
      // Sans attendre : la réponse part tout de suite.
      Promise.resolve(envoyerEmailBienvenue(user.email, user.nom_complet)).catch(() => {})
    }

    const famille = crypto.randomUUID()
    res.json(await emettreJetons(user, famille, nettoyerAppareil(req.body.appareil)))
  } catch (err) { next(err) }
})

router.post('/renvoyer-code', limiterCode, async (req, res, next) => {
  try {
    const email = String(req.body.email || '').toLowerCase().trim()
    const motDePasse = req.body.mot_de_passe
    if (!email || typeof motDePasse !== 'string' || !motDePasse) {
      return fail(res, 400, 'Email et mot de passe requis.')
    }
    const user = await trouverUtilisateur(email, motDePasse)
    if (!user) return fail(res, 401, 'Email ou mot de passe incorrect.')
    if (user.email_verifie !== 0) return res.json({ message: 'Ton compte est déjà vérifié.' })

    const resultat = await envoyerCode(user)
    if (resultat === 'attendre') return fail(res, 429, 'Attends une minute avant de demander un nouveau code.')
    if (resultat === 'limite') return fail(res, 429, 'Trop de codes demandés. Réessaie demain.')
    if (resultat === 'echec') return fail(res, 502, 'L\u2019e-mail n\u2019a pas pu être envoyé. Réessaie.')
    res.json({ message: 'Un nouveau code vient d\u2019être envoyé.' })
  } catch (err) { next(err) }
})




const limiterGoogle = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Trop de tentatives. Réessaie dans 15 minutes.' },
})

router.post('/google', limiterGoogle, async (req, res, next) => {
  try {
    const idToken = req.body.id_token
    if (typeof idToken !== 'string' || !idToken) return fail(res, 400, 'Jeton Google manquant.')
    if (!process.env.GOOGLE_CLIENT_ID) return fail(res, 503, 'Connexion Google non configurée.')

    // Vérifie la signature, l'expiration et que le jeton est bien destiné à EduBF.
    let profil
    try {
      const ticket = await clientGoogle.verifyIdToken({ idToken, audience: process.env.GOOGLE_CLIENT_ID })
      profil = ticket.getPayload()
    } catch {
      return fail(res, 401, 'Connexion Google refusée. Réessaie.')
    }
    if (!profil.email || profil.email_verified !== true) {
      return fail(res, 401, 'Adresse Google non vérifiée.')
    }

    const email = profil.email.toLowerCase().trim()
    const { rows } = await db.query('SELECT * FROM users WHERE email = $1', [email])
    let user = rows[0]

    if (user && user.statut === 'suspendu') return fail(res, 403, 'Votre compte a été suspendu.')

    if (!user) {
      const nom = String(profil.name || email.split('@')[0]).slice(0, 120)
      const { rows: crees } = await db.query(
        `INSERT INTO users (nom_complet, email, mot_de_passe, email_verifie)
         VALUES ($1, $2, 'GOOGLE_AUTH_NO_PASSWORD', 1) RETURNING *`,
        [nom, email]
      )
      user = crees[0]
      Promise.resolve(envoyerEmailBienvenue(user.email, user.nom_complet)).catch(() => {})
    } else if (user.email_verifie === 0) {
      // Compte jamais confirmé : quelqu'un d'autre a pu choisir ce mot de passe.
      // Google prouve qui possède l'adresse, donc on annule l'ancien mot de passe.
      const { rows: maj } = await db.query(
        `UPDATE users SET mot_de_passe = 'GOOGLE_AUTH_NO_PASSWORD', email_verifie = 1
          WHERE id = $1 RETURNING *`,
        [user.id]
      )
      user = maj[0]
    }

    const famille = crypto.randomUUID()
    res.json(await emettreJetons(user, famille, nettoyerAppareil(req.body.appareil)))
  } catch (err) { next(err) }
})





module.exports = router