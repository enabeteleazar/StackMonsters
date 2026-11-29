// Page TEMPORAIRE des tickets #50 et #51 : écoute du son d'ouverture de canette et aperçu de l'onde de validation.
// À supprimer avant fusion.
;(function () {
  var etat = document.getElementById('etat')
  var ctx = null
  var tampons = {}
  var SON = 'test-son/ouverture-canette.wav'

  function dire(t) { etat.textContent = t }

  function contexte() {
    if (!ctx) {
      var C = window.AudioContext || window.webkitAudioContext
      if (!C) return null
      ctx = new C()
    }
    if (ctx.state !== 'running') ctx.resume()
    return ctx
  }

  function decoder(c, donnees) {
    // Safari ancien : decodeAudioData à rappels seulement.
    return new Promise(function (ok, ko) {
      var p = c.decodeAudioData(donnees, ok, ko)
      if (p && p.then) p.then(ok, ko)
    })
  }

  function tampon(c, url) {
    return tampons[url] || (tampons[url] = fetch(url).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status)
      return r.arrayBuffer()
    }).then(function (b) { return decoder(c, b) }))
  }

  function lancer(c, buf) {
    var s = c.createBufferSource()
    s.buffer = buf
    s.connect(c.destination)
    s.start()
  }

  function jouerWebAudio(url) {
    var c = contexte() // synchrone, pendant le geste
    if (!c) return dire('Web Audio indisponible sur ce navigateur.')
    var t0 = performance.now()
    tampon(c, url)
      .then(function (buf) {
        lancer(c, buf)
        dire('Web Audio : ' + url + ' (' + buf.duration.toFixed(2) + ' s, ' + buf.sampleRate + ' Hz), lancé en ' + Math.round(performance.now() - t0) + ' ms')
      })
      .catch(function (e) { delete tampons[url]; dire('Échec Web Audio : ' + e) })
  }

  /* ---------- Aperçu de l'onde (#51), même géométrie et mêmes durées que src/onde.ts ---------- */
  var DUREE_ONDE = 450
  var DUREE_FLASH = 260

  function onde(origine, reduit) {
    var el = document.createElement('div')
    el.className = reduit ? 'onde-validation onde-reduite' : 'onde-validation'
    el.setAttribute('aria-hidden', 'true')
    if (!reduit) {
      var L = window.innerWidth, H = window.innerHeight
      var r = origine.getBoundingClientRect()
      var x = r.left + r.width / 2, y = r.top + r.height / 2
      var rayon = Math.ceil(Math.hypot(Math.max(x, L - x), Math.max(y, H - y)))
      el.style.left = Math.round(x - rayon) + 'px'
      el.style.top = Math.round(y - rayon) + 'px'
      el.style.width = el.style.height = rayon * 2 + 'px'
    }
    document.body.appendChild(el)
    setTimeout(function () { el.remove() }, (reduit ? DUREE_FLASH : DUREE_ONDE) + 80)
  }

  function voirAnimation() {
    var url = SON
    var reduit = document.getElementById('anim-reduit').checked
    var c = url ? contexte() : null // synchrone, pendant le geste
    // Le son est chargé avant de jouer l'ensemble, comme dans l'appli (bip préchargé) : son, onde et vibration
    // partent ainsi au même instant.
    var pret = c ? tampon(c, url) : Promise.resolve(null)
    pret.then(function (buf) {
      var scene = document.createElement('div')
      scene.className = 'scene'
      scene.setAttribute('aria-hidden', 'true')
      var fenetre = document.createElement('div')
      fenetre.className = 'fenetre'
      scene.appendChild(fenetre)
      document.body.appendChild(scene)
      // Une image plus tard : la scène est affichée, comme la caméra au moment de la lecture.
      requestAnimationFrame(function () {
        requestAnimationFrame(function () {
          onde(scene, reduit)
          if (buf) lancer(c, buf)
          try { if (navigator.vibrate) navigator.vibrate([80, 60, 80]) } catch (e) { /* sans vibration */ }
          dire('Animation ' + (reduit ? 'réduite (fondu)' : 'onde') + (buf ? ' + son' : ' (son indisponible)'))
          // Fond sombre gardé le temps de l'onde, pour la juger comme sur l'appli (sombre) ; dans l'appli, l'écran
          // caméra se ferme aussitôt et l'onde se joue par-dessus le résultat.
          setTimeout(function () {
            scene.classList.add('fin')
            setTimeout(function () { scene.remove() }, 300)
          }, (reduit ? DUREE_FLASH : DUREE_ONDE) + 80)
        })
      })
    }).catch(function (e) { delete tampons[url]; dire('Échec : ' + e) })
  }

  document.getElementById('anim-jouer').addEventListener('click', voirAnimation)

  function jouerElement(url) {
    var a = new Audio(url)
    a.play().then(function () { dire('<audio> : ' + url) }, function (e) { dire('Échec <audio> : ' + e) })
  }

  document.querySelectorAll('.son').forEach(function (s) {
    var url = s.getAttribute('data-fichier')
    var zone = document.createElement('div')
    zone.className = 'boutons'
    var b1 = document.createElement('button')
    b1.type = 'button'
    b1.textContent = 'Web Audio'
    b1.addEventListener('click', function () { jouerWebAudio(url) })
    var b2 = document.createElement('button')
    b2.type = 'button'
    b2.className = 'second'
    b2.textContent = '<audio>'
    b2.addEventListener('click', function () { jouerElement(url) })
    zone.appendChild(b1)
    zone.appendChild(b2)
    s.appendChild(zone)
  })
})()
