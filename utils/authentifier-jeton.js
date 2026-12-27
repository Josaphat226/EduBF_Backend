// ==========================================================================
// Reconnaît une requête de l'application mobile (en-tête "Authorization: Bearer ...").
//
// - Sans cet en-tête (= le site web) : ne fait RIEN, la requête passe telle quelle.
// - Avec un jeton valide : fabrique un objet req.session simple, contenant
//   uniquement "user". Les routes existantes (requireAuth, favoris, QCM...)
//   lisent req.session.user et fonctionnent donc sans aucune modification.
//   express-session voit que req.session existe déjà et ne crée AUCUNE session
//   en base : la table "sessions" n'est pas touchée.
// - Avec un jeton invalide ou expiré : répond 401 (l'app sait alors se rafraîchir).
//
// À placer dans server.js AVANT app.use(session(...)).
// ==========================================================================

const { verifierAcces } = require('./jetons')

function sessionLegere(user) {
  const rappel = (cb) => { if (typeof cb === 'function') cb() }
  return {
    user,
    save: rappel,
    destroy: rappel,
    regenerate: rappel,
    reload: rappel,
    touch: () => {},
  }
}

function authentifierJeton(req, res, next) {
  const entete = req.headers.authorization
  if (!entete || !entete.startsWith('Bearer ')) return next()

  const user = verifierAcces(entete.slice(7).trim())
  if (!user) {
    return res.status(401).json({ error: 'Jeton invalide ou expiré.', code: 'JETON_EXPIRE' })
  }
  req.session = sessionLegere(user)
  next()
}

module.exports = authentifierJeton