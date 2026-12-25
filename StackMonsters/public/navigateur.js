// Garde « navigateur trop ancien » (voir index.html). Script classique, chargé avant l'appli, écrit en ES5 pour
// s'exécuter aussi sur les navigateurs que le build n'accepte plus (cible par défaut de Vite 8 : Safari 16.4,
// Chrome et Edge 111, Firefox 114). Fichier à part et non script inline : la CSP (vercel.json) n'autorise que
// les scripts de 'self'. Sur un navigateur récent, il ne fait rien d'autre que ces quelques tests.
(function () {
  var recent = false
  try {
    // Lookbehind des expressions régulières : arrivé avec Safari 16.4, le repère de la version minimale d'iOS.
    // new RegExp (et non un littéral) : sur un vieux moteur, l'erreur reste dans ce try au lieu de casser le script.
    new RegExp('(?<=a)b')
    recent = 'noModule' in document.createElement('script') && typeof Array.prototype.at === 'function' &&
      typeof Object.hasOwn === 'function' && typeof structuredClone === 'function'
  } catch (e) {
    recent = false
  }
  if (recent) return

  // Après l'appli (scripts modules exécutés avant DOMContentLoaded) : ce qu'elle a pu afficher à moitié est remplacé.
  function avertir() {
    var corps = document.body
    if (!corps) return
    while (corps.firstChild) corps.removeChild(corps.firstChild)
    var bloc = document.createElement('div')
    bloc.setAttribute('role', 'alert')
    bloc.style.cssText = 'box-sizing:border-box;min-height:100vh;padding:32px 16px;display:flex;align-items:center;' +
      'justify-content:center;text-align:center;background:#050603;color:#f2f5ea;' +
      'font:17px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif'
    var texte = document.createElement('p')
    texte.style.cssText = 'max-width:28em;margin:0'
    texte.appendChild(document.createTextNode('Ton navigateur est trop ancien pour StackMonsters. ' +
      'Mets à jour iOS (16.4 ou plus) ou ton navigateur.'))
    bloc.appendChild(texte)
    corps.appendChild(bloc)
    corps.style.background = '#050603'
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', avertir)
  else avertir()
})()
