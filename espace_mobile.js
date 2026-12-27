// EduBF : espace « Application mobile ».
// Le même fichier sert aux trois projets : lance-le dans chaque dossier.
//   node espace_mobile.js     (backend, puis frontend, puis EduBF-mobile)
const fs = require('fs')
const path = require('path')

const lire = (f) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n')
const fichiers = {}
const ouvrir = (f) => {
  if (!(f in fichiers)) {
    if (!fs.existsSync(f)) throw new Error('fichier absent : ' + f)
    fichiers[f] = lire(f)
  }
  return fichiers[f]
}
const creer = (f, s) => { fichiers[f] = s }
// Remplace une fois ; échoue si le repère manque.
function changer(f, repere, faire) {
  const s = ouvrir(f)
  if (!repere.test(s)) throw new Error('repère introuvable dans ' + f)
  fichiers[f] = s.replace(repere, faire)
}
function ecrire() {
  for (const [f, s] of Object.entries(fichiers)) {
    const existe = fs.existsSync(f)
    if (existe && lire(f) === s) continue
    const crlf = existe && fs.readFileSync(f, 'utf8').includes('\r\n')
    if (existe) {
      const copie = path.join('copie_avant_espace_mobile', f)
      fs.mkdirSync(path.dirname(copie), { recursive: true })
      if (!fs.existsSync(copie)) fs.copyFileSync(f, copie)
    }
    fs.mkdirSync(path.dirname(f), { recursive: true })
    fs.writeFileSync(f, crlf ? s.replace(/\n/g, '\r\n') : s)
    console.log((existe ? 'modifié : ' : 'créé    : ') + f)
  }
}

// ============================ BACKEND ============================
function backend() {
  creer('database/migrations/035_application_mobile.sql', `-- Espace « Application mobile ». Tables NOUVELLES : rien d'existant n'est modifié.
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
`)

  creer('services/mobile-parametres.js', `const db = require('../database/database')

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
`)

  creer('routes/mobile-app.js', `// Routes publiques de l'application mobile, montées sur /api/mobile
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
    if (!lien) return res.status(404).json({ error: 'L\\u2019application n\\u2019est pas encore disponible.' })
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
      \`INSERT INTO mobile_installations (installation_id, user_id, plateforme, version, build)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (installation_id) DO UPDATE SET
         user_id = COALESCE(EXCLUDED.user_id, mobile_installations.user_id),
         version = EXCLUDED.version, build = EXCLUDED.build, derniere = now()\`,
      [installation_id, req.session?.user?.id || null, plateforme === 'ios' ? 'ios' : 'android',
        String(version || '').slice(0, 20), Math.min(parseInt(build, 10) || 0, 2000000000)])
    res.json({ success: true })
  } catch (err) { next(err) }
})

module.exports = router
`)

  creer('routes/admin-mobile.js', `// API ADMIN — application mobile, montée sur /api/admin/mobile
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
const DEPUIS = \`now() - ($1::int * interval '1 day')\`

router.get('/apercu', async (req, res, next) => {
  try {
    const j = periode(req)
    const [dl, inst, serie, versions, utilisateurs, notifications, parametres] = await Promise.all([
      db.query(\`SELECT COUNT(DISTINCT visiteur_hash) AS total,
                       COUNT(DISTINCT visiteur_hash) FILTER (WHERE created_at >= \${DEPUIS}) AS periode
                  FROM mobile_telechargements\`, [j]),
      db.query(\`SELECT COUNT(*) AS total,
                       COUNT(*) FILTER (WHERE premiere >= \${DEPUIS}) AS nouvelles,
                       COUNT(*) FILTER (WHERE derniere >= \${DEPUIS}) AS actives,
                       COUNT(DISTINCT user_id) AS comptes
                  FROM mobile_installations\`, [j]),
      db.query(\`SELECT d::date AS jour,
                       (SELECT COUNT(DISTINCT visiteur_hash) FROM mobile_telechargements WHERE created_at::date = d::date) AS telechargements,
                       (SELECT COUNT(*) FROM mobile_installations WHERE premiere::date = d::date) AS installations
                  FROM generate_series(current_date - ($1::int - 1), current_date, interval '1 day') d ORDER BY d\`, [j]),
      db.query(\`SELECT COALESCE(NULLIF(version, ''), '?') AS version, build, COUNT(*) AS n
                  FROM mobile_installations GROUP BY 1, 2 ORDER BY build DESC LIMIT 10\`),
      db.query(\`SELECT u.id, u.nom_complet, u.email, u.classe, u.date_inscription,
                       MAX(m.version) AS version, MIN(m.premiere) AS premiere, MAX(m.derniere) AS derniere,
                       (SELECT COUNT(*) FROM user_actions a WHERE a.user_id = u.id AND a.action = 'telechargement') AS documents,
                       (SELECT COUNT(*) FROM concours.sessions s WHERE s.user_id = u.id) AS qcm
                  FROM mobile_installations m JOIN users u ON u.id = m.user_id
                 GROUP BY u.id ORDER BY derniere DESC LIMIT 200\`),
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
    if (lien && !/^https:\\/\\/[^\\s]+$/.test(lien)) return res.status(400).json({ error: 'Le lien doit commencer par https://' })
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
      return res.status(400).json({ error: 'Firebase n\\u2019est pas configuré sur le serveur (FIREBASE_SERVICE_ACCOUNT).' })
    }
    const { getApps, initializeApp, cert } = require('firebase-admin/app')
    const { getMessaging } = require('firebase-admin/messaging')
    if (!getApps().length) initializeApp({ credential: cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) })
    await getMessaging().send({ topic: 'tous', notification: { title: titre, body: message }, data: page ? { page } : {} })
    await db.query('INSERT INTO mobile_notifications (titre, message, page) VALUES ($1, $2, $3)', [titre, message, page])
    res.json({ success: true })
  } catch (err) { next(err) }
})

module.exports = router
`)

  if (!ouvrir('server.js').includes("./routes/mobile-app")) {
    changer('server.js', /^app\.use\('\/api', require\('\.\/routes\/api'\)\)/m,
      (l) => "app.use('/api/mobile', require('./routes/mobile-app'))\n" +
             "app.use('/api/admin/mobile', require('./routes/admin-mobile'))\n" + l)
  }
  return `
1. Supabase > SQL Editor : colle tout database/migrations/035_application_mobile.sql puis Run.
   (Ne lance pas run-migration.js.)
2. npm install firebase-admin
3. Si tu avais collé router.get('/version' ...) dans routes/mobile-auth.js, supprime-le.`
}

// ============================ FRONTEND ============================
function frontend() {
  creer('src/app/admin/(protected)/application-mobile/page.jsx', `'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Chart from 'chart.js/auto'
import { api } from '@/lib/api'

const dateFr = (v) => (v ? new Date(v).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—')
const champ = { width: '100%', padding: '0.6rem 0.8rem', border: '1px solid #E2E8F0', borderRadius: 10, fontFamily: 'inherit', fontSize: '0.9rem', marginTop: 4 }
const bouton = { padding: '0.6rem 1.2rem', border: 0, borderRadius: 10, background: '#F59E0B', color: '#fff', fontWeight: 700, cursor: 'pointer' }

function Carte({ valeur, libelle }) {
  return (
    <div className="admin-stat-card">
      <div className="stat-info"><div className="stat-number">{valeur}</div><div className="stat-label">{libelle}</div></div>
    </div>
  )
}

function Courbes({ serie }) {
  const ref = useRef(null)
  useEffect(() => {
    if (!ref.current) return
    const trait = (label, cle, couleur) => ({ label, data: serie.map((s) => s[cle]), borderColor: couleur, backgroundColor: couleur, borderWidth: 2.5, pointRadius: 0, tension: 0.35 })
    const graphique = new Chart(ref.current, {
      type: 'line',
      data: {
        labels: serie.map((s) => s.jour.slice(8) + '/' + s.jour.slice(5, 7)),
        datasets: [trait('Téléchargements de l’APK', 'telechargements', '#F59E0B'), trait('Nouvelles installations', 'installations', '#10B981')],
      },
      options: { responsive: true, interaction: { mode: 'index', intersect: false }, scales: { y: { beginAtZero: true, ticks: { precision: 0 } }, x: { grid: { display: false }, ticks: { maxTicksLimit: 12 } } } },
    })
    return () => graphique.destroy()
  }, [serie])
  return <canvas ref={ref} height={90}></canvas>
}

export default function ApplicationMobile() {
  const [jours, setJours] = useState(30)
  const [d, setD] = useState(null)
  const [erreur, setErreur] = useState('')
  const [info, setInfo] = useState('')
  const [reglages, setReglages] = useState({ actuel: 0, minimum: 0, lien: '' })
  const [notif, setNotif] = useState({ titre: '', message: '', page: '' })
  const [fiche, setFiche] = useState(null)
  const [envoi, setEnvoi] = useState(false)

  const charger = useCallback(() => {
    api.get('/admin/mobile/apercu?jours=' + jours)
      .then((r) => {
        setD(r.data)
        setReglages({ actuel: r.data.parametres.actuel, minimum: r.data.parametres.minimum, lien: r.data.parametres.lien || '' })
        setErreur('')
      })
      .catch((e) => setErreur(e.message))
  }, [jours])
  useEffect(() => { charger() }, [charger])

  async function enregistrer(e) {
    e.preventDefault()
    setInfo(''); setErreur('')
    try {
      await api.put('/admin/mobile/parametres', reglages)
      setInfo('Réglages enregistrés.')
      charger()
    } catch (err) { setErreur(err.message) }
  }

  async function envoyer(e) {
    e.preventDefault()
    if (!window.confirm('Envoyer cette notification à tous les utilisateurs de l’application ?')) return
    setInfo(''); setErreur(''); setEnvoi(true)
    try {
      await api.post('/admin/mobile/notifications', notif)
      setInfo('Notification envoyée.')
      setNotif({ titre: '', message: '', page: '' })
      charger()
    } catch (err) { setErreur(err.message) }
    setEnvoi(false)
  }

  async function ouvrirFiche(id) {
    try {
      const r = await api.get('/admin/statistiques/utilisateurs/' + id)
      setFiche(r.data)
    } catch (err) { setErreur(err.message) }
  }

  if (!d) return <p>{erreur || 'Chargement…'}</p>
  const r = d.resume

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12, marginBottom: '1.25rem' }}>
        <h1 style={{ margin: 0 }}>Application mobile</h1>
        <select value={jours} onChange={(e) => setJours(Number(e.target.value))} style={{ ...champ, width: 'auto' }}>
          <option value={7}>7 jours</option><option value={30}>30 jours</option><option value={90}>3 mois</option><option value={365}>1 an</option>
        </select>
      </div>
      {erreur && <p style={{ color: '#DC2626' }}>{erreur}</p>}
      {info && <p style={{ color: '#059669' }}>{info}</p>}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '1rem' }}>
        <Carte valeur={r.telechargements} libelle="Téléchargements de l’APK (total)" />
        <Carte valeur={r.telechargements_periode} libelle="Téléchargements sur la période" />
        <Carte valeur={r.installations} libelle="Installations (app ouverte)" />
        <Carte valeur={r.nouvelles} libelle="Nouvelles installations" />
        <Carte valeur={r.actives} libelle="Installations actives" />
        <Carte valeur={r.comptes} libelle="Comptes utilisés dans l’app" />
      </div>

      <div className="chart-card" style={{ marginTop: '1.25rem' }}>
        <div className="card-title">Évolution</div>
        <Courbes serie={d.serie} />
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '1.25rem', marginTop: '1.25rem' }}>
        <form className="chart-card" onSubmit={enregistrer}>
          <div className="card-title">Mise à jour et téléchargement</div>
          <label style={{ display: 'block', marginTop: 10 }}>Lien de l’APK (https)
            <input style={champ} value={reglages.lien} onChange={(e) => setReglages({ ...reglages, lien: e.target.value })} placeholder="https://…/edubf.apk" />
          </label>
          <label style={{ display: 'block', marginTop: 10 }}>Numéro de build actuel
            <input style={champ} type="number" min="0" value={reglages.actuel} onChange={(e) => setReglages({ ...reglages, actuel: e.target.value })} />
          </label>
          <label style={{ display: 'block', marginTop: 10 }}>Build minimum obligatoire
            <input style={champ} type="number" min="0" value={reglages.minimum} onChange={(e) => setReglages({ ...reglages, minimum: e.target.value })} />
          </label>
          <button style={{ ...bouton, marginTop: 14 }}>Enregistrer</button>
        </form>

        <form className="chart-card" onSubmit={envoyer}>
          <div className="card-title">Envoyer une notification</div>
          {!d.notifications_pretes && <p style={{ color: '#B45309', fontSize: '0.85rem' }}>Firebase n’est pas encore configuré sur le serveur.</p>}
          <input style={champ} required maxLength={80} placeholder="Titre" value={notif.titre} onChange={(e) => setNotif({ ...notif, titre: e.target.value })} />
          <textarea style={champ} required maxLength={240} rows={3} placeholder="Message" value={notif.message} onChange={(e) => setNotif({ ...notif, message: e.target.value })} />
          <select style={champ} value={notif.page} onChange={(e) => setNotif({ ...notif, page: e.target.value })}>
            <option value="">Ouvrir l’accueil</option><option value="bibliotheque">Ouvrir la bibliothèque</option><option value="qcm">Ouvrir les QCM</option>
          </select>
          <button style={{ ...bouton, marginTop: 14 }} disabled={envoi || !d.notifications_pretes}>{envoi ? 'Envoi…' : 'Envoyer'}</button>
          {d.notifications.map((n) => (
            <p key={n.envoye_le} style={{ fontSize: '0.8rem', color: '#64748B', margin: '10px 0 0' }}><b>{n.titre}</b> — {n.message} ({dateFr(n.envoye_le)})</p>
          ))}
        </form>
      </div>

      <div className="chart-card" style={{ marginTop: '1.25rem' }}>
        <div className="card-title">Versions installées</div>
        {d.versions.length === 0 ? <p style={{ color: '#94A3B8' }}>Aucune installation pour le moment.</p>
          : d.versions.map((v) => <p key={v.version + v.build} style={{ margin: '6px 0' }}>Version {v.version} (build {v.build}) : <b>{v.n}</b></p>)}
      </div>

      <div className="admin-table-card" style={{ marginTop: '1.25rem', overflowX: 'auto' }}>
        <table>
          <thead><tr>{['Nom', 'E-mail', 'Classe', 'Version', 'Documents', 'QCM', 'Dernière ouverture'].map((c) => <th key={c}>{c}</th>)}</tr></thead>
          <tbody>
            {d.utilisateurs.map((u) => (
              <tr key={u.id} onClick={() => ouvrirFiche(u.id)} style={{ cursor: 'pointer' }}>
                <td>{u.nom_complet}</td><td>{u.email}</td><td>{u.classe || '—'}</td><td>{u.version || '—'}</td><td>{u.documents}</td><td>{u.qcm}</td><td>{dateFr(u.derniere)}</td>
              </tr>
            ))}
            {d.utilisateurs.length === 0 && <tr><td colSpan={7} style={{ textAlign: 'center', color: '#94A3B8', padding: '2rem' }}>Aucun utilisateur connecté dans l’app pour le moment.</td></tr>}
          </tbody>
        </table>
      </div>

      {fiche && (
        <div onClick={() => setFiche(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,.5)', display: 'grid', placeItems: 'center', zIndex: 1000, padding: 16 }}>
          <div className="chart-card" onClick={(e) => e.stopPropagation()} style={{ width: 'min(520px, 100%)', maxHeight: '85vh', overflowY: 'auto' }}>
            <div className="card-title">{fiche.utilisateur.nom_complet}</div>
            <p>{fiche.utilisateur.email}<br />Classe : {fiche.utilisateur.classe || '—'} · Filière : {fiche.utilisateur.filiere || '—'}<br />Inscrit le {dateFr(fiche.utilisateur.date_inscription)}</p>
            <p>Favoris : {fiche.favoris} · Commentaires : {fiche.commentaires}<br />QCM : {fiche.concours.seances} séances, {fiche.concours.terminees} terminées, moyenne {fiche.concours.moyenne == null ? '—' : fiche.concours.moyenne + ' %'}</p>
            {fiche.actions.map((a) => <p key={a.action} style={{ margin: '2px 0' }}>{a.action} : {a.n}</p>)}
            {fiche.documents.length > 0 && <><b>Documents les plus ouverts</b>{fiche.documents.map((x) => <p key={x.id} style={{ margin: '2px 0' }}>{x.titre} ({x.n})</p>)}</>}
            <button style={{ ...bouton, marginTop: 14 }} onClick={() => setFiche(null)}>Fermer</button>
          </div>
        </div>
      )}
    </div>
  )
}
`)

  creer('src/components/sections/TelechargerApp.jsx', `'use client'

import { useEffect, useState } from 'react'

// Visible seulement quand un lien d'APK est enregistré dans l'administration.
export default function TelechargerApp() {
  const [disponible, setDisponible] = useState(false)
  useEffect(() => {
    fetch('/api/mobile/disponible')
      .then((r) => r.json())
      .then((d) => setDisponible(d.disponible === true))
      .catch(() => {})
  }, [])
  if (!disponible) return null

  return (
    <section style={{ padding: '2.5rem 1rem' }}>
      <div style={{ maxWidth: 1000, margin: '0 auto', borderRadius: 24, padding: '2rem', background: '#151A2D', color: '#fff', display: 'flex', flexWrap: 'wrap', gap: '1.25rem', alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ maxWidth: 560 }}>
          <h2 style={{ margin: 0, color: '#fff' }}>EduBF sur ton téléphone</h2>
          <p style={{ margin: '0.5rem 0 0', opacity: 0.85 }}>Télécharge l’application Android et garde tes sujets pour les lire sans Internet.</p>
        </div>
        <a href="/api/mobile/telecharger" rel="nofollow" style={{ padding: '0.85rem 1.6rem', borderRadius: 999, background: '#F59E0B', color: '#fff', fontWeight: 800, textDecoration: 'none' }}>
          Télécharger l’application
        </a>
      </div>
    </section>
  )
}
`)

  const accueil = 'src/app/(site)/page.jsx'
  if (!ouvrir(accueil).includes('TelechargerApp')) {
    changer(accueil, /^([ \t]*)<HeroSection \/>\n/m, (l, e) => l + e + '<TelechargerApp />\n')
    changer(accueil, /^import HeroSection [^\n]*\n/m, (l) => l + "import TelechargerApp from '@/components/sections/TelechargerApp'\n")
  }
  const layout = 'src/app/admin/(protected)/layout.jsx'
  if (!ouvrir(layout).includes('application-mobile')) {
    changer(layout, /^([ \t]*)<div className="sidebar-section-label">EXERCICES<\/div>/m, (l, e) =>
      `${e}<div className="sidebar-section-label">APPLICATION MOBILE</div>
${e}<nav className="sidebar-nav">
${e}  <Link href="/admin/application-mobile" className={\`sidebar-link \${isActive('/admin/application-mobile') ? 'active' : ''}\`}>Application mobile</Link>
${e}</nav>

${l}`)
  }
  return '\nTeste avec : npm run build'
}

// ============================ MOBILE ============================
function mobile() {
  creer('lib/core/design/suivi_mobile.dart', `import 'dart:io';
import 'dart:math';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:path_provider/path_provider.dart';

import '../api_client.dart';
import '../auth/auth_controleur.dart';

// Signale au serveur la version installée (identifiant aléatoire, rien du téléphone).
class SuiviMobile extends ConsumerStatefulWidget {
  const SuiviMobile({super.key, required this.child});

  final Widget child;

  @override
  ConsumerState<SuiviMobile> createState() => _SuiviMobileState();
}

class _SuiviMobileState extends ConsumerState<SuiviMobile> {
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _signaler());
  }

  Future<String> _identifiant() async {
    final dossier = await getApplicationSupportDirectory();
    final fichier = File('\${dossier.path}/installation.txt');
    if (await fichier.exists()) return (await fichier.readAsString()).trim();
    final hasard = Random.secure();
    final id = List.generate(16, (_) => hasard.nextInt(256).toRadixString(16).padLeft(2, '0')).join();
    await fichier.writeAsString(id);
    return id;
  }

  Future<void> _signaler() async {
    if (!mounted) return;
    final dio = ref.read(dioProvider);
    try {
      final paquet = await PackageInfo.fromPlatform();
      await dio.post('/api/mobile/ping', data: {
        'installation_id': await _identifiant(),
        'version': paquet.version,
        'build': paquet.buildNumber,
        'plateforme': Platform.isIOS ? 'ios' : 'android',
      });
    } catch (_) {
      // Pas de réseau ou serveur pas encore à jour : sans importance.
    }
  }

  @override
  Widget build(BuildContext context) {
    // Nouvel envoi après une connexion, pour relier le compte.
    ref.listen(authProvider.select((a) => a.connecte), (avant, maintenant) {
      if (maintenant && avant != true) _signaler();
    });
    return widget.child;
  }
}
`)
  const f = 'lib/router.dart'
  if (!ouvrir(f).includes('SuiviMobile(')) {
    changer(f, /CoqueNavigation\(\s*navigationShell:\s*navigationShell\s*,?\s*\)/, (x) => `SuiviMobile(child: ${x})`)
    changer(f, /^import [^\n]*\n/m, (l) => "import 'core/design/suivi_mobile.dart';\n" + l)
  }
  return '\nEnsuite : flutter pub add package_info_plus'
}

try {
  let suite
  if (fs.existsSync('pubspec.yaml')) suite = mobile()
  else if (fs.existsSync('next.config.mjs')) suite = frontend()
  else if (fs.existsSync('server.js') && fs.existsSync('routes/api.js')) suite = backend()
  else throw new Error('lance ce script dans le dossier du backend, du frontend ou de EduBF-mobile')
  ecrire()
  console.log('\nTerminé.' + suite)
} catch (e) {
  console.log('ÉCHEC : ' + e.message + ' — rien n’a été modifié.')
  process.exit(1)
}
