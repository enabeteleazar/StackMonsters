// Page TEMPORAIRE du ticket #50 : écoute des variantes de « pschitt ». À supprimer avant fusion.
;(function () {
  var etat = document.getElementById('etat')
  var ctx = null
  var tampons = {}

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

  function jouerWebAudio(url) {
    var c = contexte() // synchrone, pendant le geste
    if (!c) return dire('Web Audio indisponible sur ce navigateur.')
    var t0 = performance.now()
    ;(tampons[url] || (tampons[url] = fetch(url).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status)
      return r.arrayBuffer()
    }).then(function (b) { return decoder(c, b) })))
      .then(function (buf) {
        var s = c.createBufferSource()
        s.buffer = buf
        s.connect(c.destination)
        s.start()
        dire('Web Audio : ' + url + ' (' + buf.duration.toFixed(2) + ' s, ' + buf.sampleRate + ' Hz), lancé en ' + Math.round(performance.now() - t0) + ' ms')
      })
      .catch(function (e) { delete tampons[url]; dire('Échec Web Audio : ' + e) })
  }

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
