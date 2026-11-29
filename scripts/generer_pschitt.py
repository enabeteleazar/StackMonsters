"""Synthese des variantes de « pschitt » d'ouverture de canette (ticket #50), sans aucun son externe.
Sortie : WAV PCM 16 bits mono. Usage : python scripts/generer_pschitt.py public/test-son (numpy requis)."""
import sys, wave
import numpy as np

REF_RMS_DB = -18.0   # RMS de la fenetre de 100 ms la plus forte (bip actuel : moyenne -16,6 dB ; le souffle large bande parait plus fort a RMS egal)
PEAK_DB = -3.0


def bande(n, sr, f_bas, f_haut, rng, pente=0.0):
    """Bruit blanc filtre dans le domaine frequentiel (passe-bande doux)."""
    x = rng.standard_normal(n)
    X = np.fft.rfft(x)
    f = np.fft.rfftfreq(n, 1 / sr)
    g = 1 / (1 + (f_bas / np.maximum(f, 1)) ** 4) / (1 + (f / f_haut) ** 4)
    if pente:
        g *= (np.maximum(f, 1) / 1000) ** pente
    y = np.fft.irfft(X * g, n)
    return y / (np.abs(y).max() + 1e-12)


def env(n, sr, montee_ms, tau_ms, fin_ms=20):
    t = np.arange(n) / sr
    e = np.minimum(1, t / (montee_ms / 1000)) * np.exp(-t / (tau_ms / 1000))
    k = int(fin_ms / 1000 * sr)
    e[-k:] *= np.linspace(1, 0, k)
    return e


def clic(n, sr, rng, resonances, tau_ms, bruit_ms, poids_bruit):
    t = np.arange(n) / sr
    y = np.zeros(n)
    for f0, a in resonances:
        y += a * np.sin(2 * np.pi * f0 * t + rng.uniform(0, 6.28)) * np.exp(-t / (tau_ms / 1000))
    nb = int(bruit_ms / 1000 * sr)
    burst = bande(n, sr, 1500, 9000, rng)
    burst[nb:] = 0
    burst[:nb] *= np.linspace(1, 0, nb) ** 2
    return y + poids_bruit * burst


def petillement(n, sr, rng, densite, tau_ms):
    """Petites bulles : impulsions breves aleatoires, plus nombreuses au debut."""
    y = np.zeros(n)
    t = np.arange(n) / sr
    proba = densite / sr * np.exp(-t / (tau_ms / 1000))
    pos = np.nonzero(rng.random(n) < proba)[0]
    grain = bande(64, sr, 3000, 9000, rng) * np.hanning(64)
    for p in pos:
        m = min(64, n - p)
        y[p:p + m] += rng.uniform(0.3, 1) * grain[:m]
    return y


def normaliser(y, sr):
    w = int(0.1 * sr)
    c = np.convolve(y ** 2, np.ones(w) / w, mode='valid')
    rms = np.sqrt(c.max())
    y = y * (10 ** (REF_RMS_DB / 20) / rms)
    lim = 10 ** (PEAK_DB / 20)
    y = np.tanh(y / lim) * lim  # limiteur doux
    return y


def ecrire(chemin, y, sr):
    y = np.clip(y, -1, 1)
    k = int(0.03 * sr)
    y[-k:] *= np.linspace(1, 0, k) ** 2  # fin sans coupure
    y[0] = 0.0  # pas de saut au premier echantillon, l'attaque reste immediate (montee < 2 ms)
    with wave.open(chemin, 'wb') as f:
        f.setnchannels(1)
        f.setsampwidth(2)
        f.setframerate(sr)
        f.writeframes((y * 32767).astype('<i2').tobytes())


def variante_a(rng):
    """A : sec et court. Clic de languette + pschitt bref."""
    sr, d = 22050, 0.24
    n = int(sr * d)
    c = clic(n, sr, rng, [(2300, 0.5), (3900, 0.35)], 6, 4, 1.0)
    h = bande(n, sr, 2200, 7500, rng) * env(n, sr, 3, 55)
    h *= np.clip(np.arange(n) / sr / 0.004, 0, 1)  # souffle demarre juste apres le clic
    return normaliser(0.9 * c + 0.8 * h, sr), sr


def variante_b(rng):
    """B : plus gazeux et long. Clic doux, souffle large qui s'eteint lentement, petillement."""
    sr, d = 16000, 0.45
    n = int(sr * d)
    c = clic(n, sr, rng, [(1900, 0.4), (3300, 0.25)], 5, 3, 0.7)
    t = np.arange(n) / sr
    h1 = bande(n, sr, 1200, 6500, rng) * env(n, sr, 6, 140, 40)
    # « fff » qui se resserre : composante aigue plus breve
    h2 = bande(n, sr, 3500, 7800, rng) * env(n, sr, 2, 60, 40)
    tremble = 1 + 0.15 * np.sin(2 * np.pi * 23 * t + 1.0)
    p = petillement(n, sr, rng, 900, 200) * 0.35
    y = 0.6 * c + (0.8 * h1 + 0.5 * h2) * tremble + p
    return normaliser(y, sr), sr


def variante_c(rng):
    """C : clic metallique net (resonances de l'aluminium) + souffle leger."""
    sr, d = 22050, 0.30
    n = int(sr * d)
    c = clic(n, sr, rng, [(2650, 0.6), (4420, 0.5), (6150, 0.35), (8300, 0.2)], 14, 2, 0.6)
    h = bande(n, sr, 2500, 8500, rng) * env(n, sr, 8, 80)
    return normaliser(1.0 * c + 0.4 * h, sr), sr


if __name__ == '__main__':
    out = sys.argv[1]
    for nom, fn, graine in (('a', variante_a, 50), ('b', variante_b, 51), ('c', variante_c, 52)):
        y, sr = fn(np.random.default_rng(graine))
        ecrire(f'{out}/pschitt-{nom}.wav', y, sr)
