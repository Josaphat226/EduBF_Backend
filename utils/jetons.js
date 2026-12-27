// ==========================================================================
// JETONS POUR L'APPLICATION MOBILE
// - Jeton d'accès : JWT signé (HS256), valable 15 minutes, sans accès base.
// - Jeton de rafraîchissement : texte aléatoire, jamais stocké en clair
//   (seule son empreinte SHA-256 est en base).
// Aucune dépendance externe : uniquement le module "crypto" de Node.
// ==========================================================================

const crypto = require('crypto')

const DUREE_ACCES_SECONDES = 15 * 60

function secret() {
  const s = process.env.JWT_SECRET
  return s && s.length >= 32 ? s : null
}

function jetonsConfigures() {
  return secret() !== null
}

const b64 = (buf) => Buffer.from(buf).toString('base64url')
const signature = (donnees, cle) => crypto.createHmac('sha256', cle).update(donnees).digest()

function signerAcces(utilisateur, maintenant = Math.floor(Date.now() / 1000)) {
  const cle = secret()
  if (!cle) throw new Error('JWT_SECRET absent ou trop court (32 caractères minimum).')
  const entete = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  const corps = b64(JSON.stringify({
    typ: 'access',
    sub: utilisateur.id,
    nom_complet: utilisateur.nom_complet,
    email: utilisateur.email,
    classe: utilisateur.classe || null,
    filiere: utilisateur.filiere || null,
    iat: maintenant,
    exp: maintenant + DUREE_ACCES_SECONDES,
  }))
  const sig = b64(signature(`${entete}.${corps}`, cle))
  return `${entete}.${corps}.${sig}`
}

// Renvoie les informations de l'utilisateur si le jeton est valide, sinon null.
function verifierAcces(jeton, maintenant = Math.floor(Date.now() / 1000)) {
  const cle = secret()
  if (!cle || typeof jeton !== 'string') return null
  const parties = jeton.split('.')
  if (parties.length !== 3) return null
  const [entete, corps, sig] = parties

  try {
    const enteteLu = JSON.parse(Buffer.from(entete, 'base64url').toString('utf8'))
    if (enteteLu.alg !== 'HS256') return null

    const attendue = signature(`${entete}.${corps}`, cle)
    const recue = Buffer.from(sig, 'base64url')
    if (recue.length !== attendue.length || !crypto.timingSafeEqual(recue, attendue)) return null

    const charge = JSON.parse(Buffer.from(corps, 'base64url').toString('utf8'))
    if (charge.typ !== 'access') return null
    if (typeof charge.exp !== 'number' || charge.exp <= maintenant) return null
    if (!Number.isInteger(charge.sub)) return null

    return {
      id: charge.sub,
      nom_complet: charge.nom_complet,
      email: charge.email,
      classe: charge.classe,
      filiere: charge.filiere,
    }
  } catch {
    return null
  }
}

const hasher = (texte) => crypto.createHash('sha256').update(texte).digest('hex')

function genererRefresh() {
  const jeton = crypto.randomBytes(32).toString('base64url')
  return { jeton, empreinte: hasher(jeton) }
}

module.exports = {
  DUREE_ACCES_SECONDES, jetonsConfigures, signerAcces, verifierAcces, genererRefresh, hasher,
}