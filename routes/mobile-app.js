// Routes publiques de l'application mobile, montées sur /api/mobile
const express = require('express')
const crypto = require('crypto')
const router = express.Router()
const db = require('../database/database')
const { lireParametres } = require('../services/mobile-parametres')

router.get('/auth/version', async (req, res, next) => {
  try {
    res.json(await lireParametres())
  } catch (err) { next(err) }
})

router.get('/disponible', async (req, res, next) => {
  try {
    const { lien } = await lireParametres()
    res.json({ disponible: Boolean(lien) })
  } catch (err) { next(err) }
})

// Le bouton du site passe par ici : on compte, puis on redirige vers l'APK.
router.get('/telecharger', async (req, res, next) => {
  try {
    const { lien } = await lireParametres()
    if (!lien) return res.status(404).json({ error: 'L\u2019application n\u2019est pas encore disponible.' })
    const agent = String(req.headers['user-agent'] || '')
    if (req.method === 'GET' && !/bot|crawl|spider|preview|facebookexternalhit/i.test(agent)) {
      const ip = String(req.headers['x-forwarded-for'] || req.ip).split(',')[0].trim()
      // Empreinte valable un jour : aucune adresse IP n'est conservée.
      const empreinte = crypto.createHmac('sha256', process.env.SESSION_SECRET || 'edubf')
        .update(ip + agent + new Date().toISOString().slice(0, 10)).digest('hex')
      await db.query('INSERT INTO mobile_telechargements (visiteur_hash) VALUES ($1)', [empreinte])
    }
    res.redirect(302, lien)
  } catch (err) { next(err) }
})

// L'application signale son ouverture : version installée et, si connecté, l'utilisateur.
router.post('/ping', async (req, res, next) => {
  try {
    const { installation_id, version, build, plateforme } = req.body || {}
    if (!/^[a-f0-9]{32}$/.test(String(installation_id))) return res.status(400).json({ error: 'Requête invalide.' })
    await db.query(
      `INSERT INTO mobile_installations (installation_id, user_id, plateforme, version, build)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (installation_id) DO UPDATE SET
         user_id = COALESCE(EXCLUDED.user_id, mobile_installations.user_id),
         version = EXCLUDED.version, build = EXCLUDED.build, derniere = now()`,
      [installation_id, req.session?.user?.id || null, plateforme === 'ios' ? 'ios' : 'android',
        String(version || '').slice(0, 20), Math.min(parseInt(build, 10) || 0, 2000000000)])
    res.json({ success: true })
  } catch (err) { next(err) }
})

module.exports = router
