// EduBF : envoyer l'APK depuis l'admin. À lancer dans le backend, puis dans le frontend
// (après espace_mobile.js).   node apk_admin.js
const fs = require('fs')

const lire = (f) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n')
const ecrire = (f, s) => {
  const crlf = fs.existsSync(f) && fs.readFileSync(f, 'utf8').includes('\r\n')
  fs.writeFileSync(f, crlf ? s.replace(/\n/g, '\r\n') : s)
  console.log('écrit : ' + f)
}
const stop = (m) => { console.log('ÉCHEC : ' + m + ' — rien n’a été modifié.'); process.exit(1) }

const ROUTES = `// ---------------------------------------------------------------- Envoi de l'APK
// Le fichier part directement du navigateur vers Supabase (il ne traverse pas Render).
const supabase = require('../database/supabase')
const SEAU = 'application'
const NOM_APK = /^edubf-\\d+-\\d+\\.apk$/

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
    if (error || !liste.some((f) => f.name === chemin)) return res.status(400).json({ error: 'Le fichier n\\u2019est pas arrivé. Recommence.' })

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

`

const COMPOSANT = `'use client'

import { useState } from 'react'
import { api } from '@/lib/api'

const LIMITE = 50 * 1024 * 1024

function envoyer(url, fichier, progres) {
  return new Promise((resoudre, rejeter) => {
    const corps = new FormData()
    corps.append('cacheControl', '3600')
    corps.append('', new Blob([fichier], { type: 'application/vnd.android.package-archive' }))
    const x = new XMLHttpRequest()
    x.open('PUT', url)
    x.upload.onprogress = (e) => e.lengthComputable && progres(Math.round((e.loaded / e.total) * 100))
    x.onload = () => (x.status < 300 ? resoudre() : rejeter(new Error('Envoi refusé par le stockage (' + x.status + ').')))
    x.onerror = () => rejeter(new Error('Envoi interrompu. Vérifie ta connexion.'))
    x.send(corps)
  })
}

export default function TeleversementApk({ buildActuel, onFini }) {
  const [fichier, setFichier] = useState(null)
  const [build, setBuild] = useState('')
  const [progres, setProgres] = useState(null)
  const [message, setMessage] = useState({ texte: '', ok: true })

  async function publier(e) {
    e.preventDefault()
    const numero = Number(build)
    if (!fichier || !fichier.name.toLowerCase().endsWith('.apk')) return setMessage({ texte: 'Choisis un fichier .apk', ok: false })
    if (fichier.size > LIMITE) return setMessage({ texte: 'Fichier de ' + (fichier.size / 1048576).toFixed(1) + ' Mo : la limite est de 50 Mo.', ok: false })
    if (numero < buildActuel) return setMessage({ texte: 'Ce build est plus ancien que le build actuel (' + buildActuel + ').', ok: false })
    setMessage({ texte: '', ok: true })
    setProgres(0)
    try {
      const { data } = await api.post('/admin/mobile/apk/preparer', { build: numero })
      await envoyer(data.url, fichier, setProgres)
      await api.post('/admin/mobile/apk/valider', { chemin: data.chemin })
      setMessage({ texte: 'APK publié. Le bouton du site le propose maintenant.', ok: true })
      onFini()
    } catch (err) {
      setMessage({ texte: err.message, ok: false })
    }
    setProgres(null)
  }

  return (
    <form className="chart-card" onSubmit={publier} style={{ marginTop: '1.25rem' }}>
      <div className="card-title">Publier un nouvel APK</div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, alignItems: 'end', marginTop: 12 }}>
        <label>Fichier APK (50 Mo max)<br />
          <input type="file" accept=".apk" onChange={(e) => setFichier(e.target.files[0] || null)} />
        </label>
        <label>Numéro de build (après le + dans pubspec.yaml)<br />
          <input type="number" min="1" required value={build} onChange={(e) => setBuild(e.target.value)} style={{ padding: '0.5rem 0.8rem', border: '1px solid #E2E8F0', borderRadius: 10, width: 120 }} />
        </label>
        <button disabled={progres !== null} style={{ padding: '0.6rem 1.2rem', border: 0, borderRadius: 10, background: '#F59E0B', color: '#fff', fontWeight: 700, cursor: 'pointer', opacity: progres !== null ? 0.6 : 1 }}>
          {progres === null ? 'Publier' : 'Envoi… ' + progres + ' %'}
        </button>
      </div>
      {progres !== null && <progress value={progres} max="100" style={{ width: '100%', marginTop: 12 }} />}
      {message.texte && <p style={{ color: message.ok ? '#059669' : '#DC2626', marginBottom: 0 }}>{message.texte}</p>}
    </form>
  )
}
`

if (fs.existsSync('routes/admin-mobile.js')) {
  const f = 'routes/admin-mobile.js'
  const s = lire(f)
  if (s.includes('/apk/preparer')) console.log('déjà fait')
  else {
    if (!s.includes('module.exports = router') || !fs.existsSync('database/supabase.js')) stop('backend inattendu')
    ecrire(f, s.replace('module.exports = router', () => ROUTES + 'module.exports = router'))
  }
} else if (fs.existsSync('src/app/admin/(protected)/application-mobile/page.jsx')) {
  const f = 'src/app/admin/(protected)/application-mobile/page.jsx'
  const s = lire(f)
  if (s.includes('TeleversementApk')) console.log('déjà fait')
  else {
    const repere = /^([ \t]*)<div className="chart-card" style=\{\{ marginTop: '1\.25rem' \}\}>\n\s*<div className="card-title">Évolution/m
    if (!repere.test(s) || !s.includes("import { api } from '@/lib/api'\n")) stop('page admin modifiée, repère introuvable')
    fs.mkdirSync('src/components/admin', { recursive: true })
    ecrire('src/components/admin/TeleversementApk.jsx', COMPOSANT)
    ecrire(f, s
      .replace(repere, (l, e) => `${e}<TeleversementApk buildActuel={d.parametres.actuel} onFini={charger} />\n\n${l}`)
      .replace("import { api } from '@/lib/api'\n", "import { api } from '@/lib/api'\nimport TeleversementApk from '@/components/admin/TeleversementApk'\n"))
  }
} else stop('lance d’abord espace_mobile.js, puis ce script dans le backend ou le frontend')
