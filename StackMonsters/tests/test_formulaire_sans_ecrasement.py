"""SM-036 : le formulaire complet (Verdict) n'écrase jamais une canette déjà possédée.

Une création depuis le formulaire envoie PUT /cans?nouvelle=1 (mécanisme de SM-035) : si la liste locale est
périmée et que la canette est déjà dans la collection, 409 et rien n'est modifié (quantité, état, notes, photo).
La modification volontaire depuis la fiche (PUT /cans sans paramètre) reste une mise à jour complète."""
import base64

import api.index as ix
from aides import MANGO
from test_api import PNG_1PX, A, B, canette, connecter, env  # noqa: F401  (env est une fixture)

# Autre image valide (contenu différent de PNG_1PX) : ce que le formulaire enverrait pour la nouvelle canette.
PNG_AUTRE = "data:image/png;base64," + base64.b64encode(b"\x89PNG\r\n\x1a\nautre-photo").decode()


def _ligne(email, ean=MANGO):
    with ix.base() as cx:
        return cx.execute(
            "SELECT c.nb, c.etat, c.notes, c.photo, c.volume FROM collection c JOIN users u ON u.id = c.user_id "
            "WHERE u.email = %s AND c.ean = %s", (email, ean)).fetchone()


def _formulaire(**kw):
    """Corps complet envoyé par le formulaire de création (tous les champs, photo comprise)."""
    return canette(**{"nb": 1, "etat": "Vide", "notes": "", "volume": "330", "photo": PNG_AUTRE, **kw})


def test_formulaire_liste_perimee_409_rien_n_est_ecrase(env):
    c, codes = env
    h = connecter(c, codes, A)
    # Ajoutée entre-temps depuis un autre appareil : le formulaire ouvert l'ignore encore.
    c.put("/api/cans", json=canette(nb=3, etat="Pleine", notes="série limitée", volume="500", photo=PNG_1PX), headers=h)
    avant = _ligne(A)

    r = c.put("/api/cans?nouvelle=1", json=_formulaire(), headers=h)
    assert r.status_code == 409 and "déjà dans ta collection" in r.json()["detail"]
    assert _ligne(A) == avant
    assert (avant["nb"], avant["etat"], avant["notes"], avant["photo"]) == (3, "Pleine", "série limitée", PNG_1PX)
    # Une seule ligne, et la photo servie est toujours l'ancienne.
    assert [x["ean"] for x in c.get("/api/cans", headers=h).json()] == [MANGO]
    photo = c.get(f"/api/cans/{MANGO}/photo", headers=h)
    assert photo.status_code == 200 and photo.content.startswith(b"\x89PNG") and b"autre-photo" not in photo.content


def test_formulaire_refus_ne_touche_pas_au_wiki(env):
    c, codes = env
    h = connecter(c, codes, A)
    c.put("/api/cans", json=canette(nom="Mango"), headers=h)  # fiche du Wiki sans photo
    assert c.put("/api/cans?nouvelle=1", json=_formulaire(), headers=h).status_code == 409
    with ix.base() as cx:
        assert cx.execute("SELECT photo FROM wiki WHERE ean = %s", (MANGO,)).fetchone()["photo"] is None


def test_formulaire_creation_sans_conflit(env):
    c, codes = env
    h = connecter(c, codes, A)
    r = c.put("/api/cans?nouvelle=1", json=_formulaire(notes="trouvée au marché"), headers=h)
    assert r.status_code == 200 and r.json()["nb"] == 1
    ligne = _ligne(A)
    assert (ligne["etat"], ligne["notes"], ligne["photo"]) == ("Vide", "trouvée au marché", PNG_AUTRE)


def test_formulaire_refus_propre_au_compte(env):
    c, codes = env
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    c.put("/api/cans", json=canette(nb=2, notes="à A"), headers=ha)
    # Un autre compte crée la même canette : sa collection est indépendante, pas de 409.
    assert c.put("/api/cans?nouvelle=1", json=_formulaire(), headers=hb).status_code == 200
    assert (_ligne(A)["nb"], _ligne(A)["notes"]) == (2, "à A")


def test_modification_volontaire_inchangee(env):
    c, codes = env
    h = connecter(c, codes, A)
    c.put("/api/cans", json=canette(nb=3, etat="Pleine", notes="série limitée", photo=PNG_1PX), headers=h)
    # « Modifier la fiche » puis « Enregistrer » : PUT sans « nouvelle », mise à jour complète comme avant.
    r = c.put("/api/cans", json=canette(nb=2, etat="Vide", notes="cabossée", photo=PNG_AUTRE), headers=h)
    assert r.status_code == 200
    ligne = _ligne(A)
    assert (ligne["nb"], ligne["etat"], ligne["notes"], ligne["photo"]) == (2, "Vide", "cabossée", PNG_AUTRE)
    # Remplacement de la photo seule depuis la fiche : même chemin, toujours accepté.
    assert c.put("/api/cans", json={**canette(nb=2, etat="Vide", notes="cabossée"), "photo": PNG_1PX},
                 headers=h).status_code == 200
    assert _ligne(A)["photo"] == PNG_1PX
