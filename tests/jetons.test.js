// Tests des jetons mobiles. N'ont PAS besoin de base de données.
// Lancer :  node --test tests/jetons.test.js
process.env.JWT_SECRET = 'cle-de-test-tres-longue-0123456789-abcdefghij'

const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const { signerAcces, verifierAcces, genererRefresh, hasher, jetonsConfigures } = require('../utils/jetons')
const authentifierJeton = require('../utils/authentifier-jeton')

const utilisateur = { id: 7, nom_complet: 'Ada Test', email: 'ada@test.invalid', classe: '3e', filiere: null }

function appeler(entetes) {
  const req = { headers: entetes }
  const res = { code: null, corps: null, status(c) { this.code = c; return this }, json(b) { this.corps = b; return this } }
  let suite = false
  authentifierJeton(req, res, () => { suite = true })
  return { req, res, suite }
}

test('le secret de test est reconnu', () => assert.equal(jetonsConfigures(), true))

test('un jeton valide est accepté et rend le bon utilisateur', () => {
  const u = verifierAcces(signerAcces(utilisateur))
  assert.equal(u.id, 7)
  assert.equal(u.email, 'ada@test.invalid')
})

test('un jeton expiré est refusé', () => {
  const jeton = signerAcces(utilisateur, 1000)
  assert.equal(verifierAcces(jeton, 1000 + 15 * 60 + 1), null)
  assert.notEqual(verifierAcces(jeton, 1000 + 60), null)
})

test('un jeton modifié est refusé', () => {
  const [e, c, s] = signerAcces(utilisateur).split('.')
  const faux = Buffer.from(JSON.stringify({ typ: 'access', sub: 1, exp: 9999999999 })).toString('base64url')
  assert.equal(verifierAcces(`${e}.${faux}.${s}`), null)
  assert.equal(verifierAcces(`${e}.${c}.${s}x`), null)
})

test('un jeton signé avec une autre clé est refusé', () => {
  const e = Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url')
  const c = Buffer.from(JSON.stringify({ typ: 'access', sub: 7, exp: 9999999999 })).toString('base64url')
  const s = crypto.createHmac('sha256', 'autre-cle').update(`${e}.${c}`).digest('base64url')
  assert.equal(verifierAcces(`${e}.${c}.${s}`), null)
})

test('alg "none" est refusé', () => {
  const e = Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')
  const c = Buffer.from(JSON.stringify({ typ: 'access', sub: 7, exp: 9999999999 })).toString('base64url')
  assert.equal(verifierAcces(`${e}.${c}.`), null)
})

test('les valeurs absurdes sont refusées sans planter', () => {
  for (const v of [undefined, null, '', 'abc', 'a.b', 'a.b.c', 42, {}]) assert.equal(verifierAcces(v), null)
})

test('les jetons de rafraîchissement sont uniques et hachés', () => {
  const a = genererRefresh(), b = genererRefresh()
  assert.notEqual(a.jeton, b.jeton)
  assert.equal(a.empreinte, hasher(a.jeton))
  assert.notEqual(a.empreinte, a.jeton)
})

test('middleware : sans en-tête (site web), la requête passe et rien n\'est modifié', () => {
  const { req, res, suite } = appeler({})
  assert.equal(suite, true)
  assert.equal(req.session, undefined)
  assert.equal(res.code, null)
})

test('middleware : en-tête qui n\'est pas Bearer (ex. Basic), la requête passe', () => {
  const { req, suite } = appeler({ authorization: 'Basic abc' })
  assert.equal(suite, true)
  assert.equal(req.session, undefined)
})

test('middleware : jeton valide, req.session.user est rempli', () => {
  const { req, suite } = appeler({ authorization: 'Bearer ' + signerAcces(utilisateur) })
  assert.equal(suite, true)
  assert.equal(req.session.user.id, 7)
  let appele = false
  req.session.save(() => { appele = true })
  assert.equal(appele, true)
})

test('middleware : jeton invalide, 401 avec code JETON_EXPIRE', () => {
  const { res, suite } = appeler({ authorization: 'Bearer nimportequoi' })
  assert.equal(suite, false)
  assert.equal(res.code, 401)
  assert.equal(res.corps.code, 'JETON_EXPIRE')
})