// API ADMIN — application mobile, montée sur /api/admin/mobile
const express = require('express')
const router = express.Router()
const db = require('../database/database')
const { lireParametres } = require('../services/mobile-parametres')

router.use((req, res, next) => {
  if (!req.session.admin) return res.status(401).json({ error: 'Non authentifié (admin).' })
  next()
})

const nombre = (v) => parseInt(v, 10) || 0
const jourIso = (d) => new Date(d).toISOString().substring(0, 10)
const periode = (req) => [7, 30, 90, 365].includes(parseInt(req.query.jours, 10)) ? parseInt(req.query.jours, 10) : 30
const DEPUIS = `now() - ($1::int * interval '1 day')`

router.get('/apercu', async (req, res, next) => {
  try {
    const j = periode(req)
    const [dl, inst, serie, versions, utilisateurs, notifications, parametres] = await Promise.all([
      db.query(`SELECT COUNT(DISTINCT visiteur_hash) AS total,
                       COUNT(DISTINCT visiteur_hash) FILTER (WHERE created_at >= ${DEPUIS}) AS periode
                  FROM mobile_telechargements`, [j]),
      db.query(`SELECT COUNT(*) AS total,
                       COUNT(*) FILTER (WHERE premiere >= ${DEPUIS}) AS nouvelles,
                       COUNT(*) FILTER (WHERE derniere >= ${DEPUIS}) AS actives,
                       COUNT(DISTINCT user_id) AS comptes
                  FROM mobile_installations`, [j]),
      db.query(`SELECT d::date AS jour,
                       (SELECT COUNT(DISTINCT visiteur_hash) FROM mobile_telechargements WHERE created_at::date = d::date) AS telechargements,
                       (SELECT COUNT(*) FROM mobile_installations WHERE premiere::date = d::date) AS installations
                  FROM generate_series(current_date - ($1::int - 1), current_date, interval '1 day') d ORDER BY d`, [j]),
      db.query(`SELECT COALESCE(NULLIF(version, ''), '?') AS version, build, COUNT(*) AS n
                  FROM mobile_installations GROUP BY 1, 2 ORDER BY build DESC LIMIT 10`),
      db.query(`SELECT u.id, u.nom_complet, u.email, u.classe, u.date_inscription,
                       MAX(m.version) AS version, MIN(m.premiere) AS premiere, MAX(m.derniere) AS derniere,
                       (SELECT COUNT(*) FROM user_actions a WHERE a.user_id = u.id AND a.action = 'telechargement') AS documents,
                       (SELECT COUNT(*) FROM concours.sessions s WHERE s.user_id = u.id) AS qcm
                  FROM mobile_installations m JOIN users u ON u.id = m.user_id
                 GROUP BY u.id ORDER BY derniere DESC LIMIT 200`),
      db.query('SELECT titre, message, page, envoye_le FROM mobile_notifications ORDER BY envoye_le DESC LIMIT 10'),
      lireParametres(),
    ])
    res.json({
      jours: j,
      resume: {
        telechargements: nombre(dl.rows[0].total), telechargements_periode: nombre(dl.rows[0].periode),
        installations: nombre(inst.rows[0].total), nouvelles: nombre(inst.rows[0].nouvelles),
        actives: nombre(inst.rows[0].actives), comptes: nombre(inst.rows[0].comptes),
      },
      serie: serie.rows.map((r) => ({ jour: jourIso(r.jour), telechargements: nombre(r.telechargements), installations: nombre(r.installations) })),
      versions: versions.rows.map((r) => ({ version: r.version, build: r.build, n: nombre(r.n) })),
      utilisateurs: utilisateurs.rows.map((r) => ({ ...r, documents: nombre(r.documents), qcm: nombre(r.qcm) })),
      notifications: notifications.rows,
      notifications_pretes: Boolean(process.env.FIREBASE_SERVICE_ACCOUNT),
      parametres,
    })
  } catch (err) { next(err) }
})

router.put('/parametres', async (req, res, next) => {
  try {
    const actuel = Math.max(0, nombre(req.body.actuel))
    const minimum = Math.max(0, nombre(req.body.minimum))
    const lien = String(req.body.lien || '').trim()
    if (lien && !/^https:\/\/[^\s]+$/.test(lien)) return res.status(400).json({ error: 'Le lien doit commencer par https://' })
    if (minimum > actuel) return res.status(400).json({ error: 'La version minimale ne peut pas dépasser la version actuelle.' })
    for (const [cle, valeur] of [['build_actuel', actuel], ['build_minimum', minimum], ['lien_apk', lien]]) {
      await db.query(
        'INSERT INTO mobile_parametres (cle, valeur) VALUES ($1, $2) ON CONFLICT (cle) DO UPDATE SET valeur = EXCLUDED.valeur',
        [cle, String(valeur)])
    }
    res.json({ success: true })
  } catch (err) { next(err) }
})

router.post('/notifications', async (req, res, next) => {
  try {
    const titre = String(req.body.titre || '').trim()
    const message = String(req.body.message || '').trim()
    const page = ['bibliotheque', 'qcm', 'favoris', 'profil'].includes(req.body.page) ? req.body.page : null
    if (!titre || !message || titre.length > 80 || message.length > 240) {
      return res.status(400).json({ error: 'Titre (80 caractères max) et message (240 max) obligatoires.' })
    }
    if (!process.env.FIREBASE_SERVICE_ACCOUNT) {
      return res.status(400).json({ error: 'Firebase n\u2019est pas configuré sur le serveur (FIREBASE_SERVICE_ACCOUNT).' })
    }
    const { getApps, initializeApp, cert } = require('firebase-admin/app')
    const { getMessaging } = require('firebase-admin/messaging')
    if (!getApps().length) initializeApp({ credential: cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) })
    await getMessaging().send({ topic: 'tous', notification: { title: titre, body: message }, data: page ? { page } : {} })
    await db.query('INSERT INTO mobile_notifications (titre, message, page) VALUES ($1, $2, $3)', [titre, message, page])
    res.json({ success: true })
  } catch (err) { next(err) }
})

// ---------------------------------------------------------------- Envoi de l'APK
// Le fichier part directement du navigateur vers Supabase (il ne traverse pas Render).
const supabase = require('../database/supabase')
const SEAU = 'application'
const NOM_APK = /^edubf-\d+-\d+\.apk$/

router.post('/apk/preparer', async (req, res, next) => {
  try {
    const build = nombre(req.body.build)
    if (build < 1) return res.status(400).json({ error: 'Numéro de build obligatoire.' })
    // Espace public réservé à l'APK ; l'erreur « existe déjà » est normale.
    await supabase.storage.createBucket(SEAU, { public: true })
    const chemin = 'edubf-' + build + '-' + Date.now() + '.apk'
    const { data, error } = await supabase.storage.from(SEAU).createSignedUploadUrl(chemin)
    if (error) return res.status(502).json({ error: 'Stockage indisponible : ' + error.message })
    res.json({ chemin, url: data.signedUrl })
  } catch (err) { next(err) }
})

router.post('/apk/valider', async (req, res, next) => {
  try {
    const chemin = String(req.body.chemin || '')
    if (!NOM_APK.test(chemin)) return res.status(400).json({ error: 'Fichier invalide.' })
    const { data: liste, error } = await supabase.storage.from(SEAU).list('', { limit: 100 })
    if (error || !liste.some((f) => f.name === chemin)) return res.status(400).json({ error: 'Le fichier n\u2019est pas arrivé. Recommence.' })

    const build = nombre(chemin.split('-')[1])
    const lien = supabase.storage.from(SEAU).getPublicUrl(chemin, { download: 'EduBF.apk' }).data.publicUrl
    const { minimum } = await lireParametres()
    for (const [cle, valeur] of [['lien_apk', lien], ['build_actuel', build], ['build_minimum', Math.min(minimum, build)]]) {
      await db.query(
        'INSERT INTO mobile_parametres (cle, valeur) VALUES ($1, $2) ON CONFLICT (cle) DO UPDATE SET valeur = EXCLUDED.valeur',
        [cle, String(valeur)])
    }
    // On garde le nouveau fichier et le précédent, le reste est supprimé.
    const anciens = liste.filter((f) => NOM_APK.test(f.name) && f.name !== chemin)
      .sort((a, b) => Number(b.name.split('-')[2].split('.')[0]) - Number(a.name.split('-')[2].split('.')[0]))
      .slice(1).map((f) => f.name)
    if (anciens.length) await supabase.storage.from(SEAU).remove(anciens)
    res.json({ success: true })
  } catch (err) { next(err) }
})

module.exports = router
