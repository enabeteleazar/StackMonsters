"""SM-035 : ajout depuis le scan sans écrasement ni double comptage.

PUT /cans?nouvelle=1 : création seule (409 si la canette est déjà possédée, rien n'est modifié).
PATCH /cans/{ean}/nb avec « attendu » : le delta ne s'applique que si la quantité n'a pas changé (409 sinon).
Sans ces paramètres, le comportement historique est inchangé (formulaire complet, anciennes versions en cache)."""
import threading

import api.index as ix
from aides import MANGO, PIPE, ULTRA, _nb
from test_api import A, B, canette, connecter, env  # noqa: F401  (env est une fixture)


def _ligne(email, ean=MANGO):
    with ix.base() as cx:
        return cx.execute(
            "SELECT c.nb, c.etat, c.notes FROM collection c JOIN users u ON u.id = c.user_id "
            "WHERE u.email = %s AND c.ean = %s", (email, ean)).fetchone()


def _simultanes(appels):
    """Lance les requêtes en même temps (fils réels, départ commun) ; renvoie les codes HTTP triés."""
    depart, codes = threading.Barrier(len(appels)), []

    def lancer(appel):
        depart.wait()
        codes.append(appel().status_code)

    fils = [threading.Thread(target=lancer, args=(a,)) for a in appels]
    for f in fils:
        f.start()
    for f in fils:
        f.join()
    return sorted(codes)


def test_nouvelle_canette_ajoutee_une_fois(env):  # cas 1
    c, codes = env
    h = connecter(c, codes, A)
    r = c.put("/api/cans?nouvelle=1", json=canette(), headers=h)
    assert r.status_code == 200 and r.json()["nb"] == 1
    # Deuxième « Ajouter » (double envoi, réponse perdue) : refusé, rien ne change.
    r = c.put("/api/cans?nouvelle=1", json=canette(), headers=h)
    assert r.status_code == 409 and "déjà dans ta collection" in r.json()["detail"]
    assert _nb(A) == 1


def test_nouvelle_ne_remplace_jamais_une_canette_possedee(env):  # garde : liste client périmée
    c, codes = env
    h = connecter(c, codes, A)
    c.put("/api/cans", json=canette(nb=3, etat="Pleine", notes="série limitée"), headers=h)
    assert c.put("/api/cans?nouvelle=1", json=canette(), headers=h).status_code == 409
    ligne = _ligne(A)
    assert (ligne["nb"], ligne["etat"], ligne["notes"]) == (3, "Pleine", "série limitée")


def test_sans_parametre_le_comportement_historique_est_garde(env):  # garde : rétrocompatibilité
    c, codes = env
    h = connecter(c, codes, A)
    c.put("/api/cans", json=canette(nb=3, etat="Pleine"), headers=h)
    # PUT sans « nouvelle » : mise à jour complète, comme avant (formulaire complet).
    assert c.put("/api/cans", json=canette(nb=2, etat="Vide"), headers=h).json()["nb"] == 2
    # PATCH sans « attendu » : chaque requête compte.
    c.patch(f"/api/cans/{MANGO}/nb", json={"delta": 1}, headers=h)
    assert c.patch(f"/api/cans/{MANGO}/nb", json={"delta": 1}, headers=h).json()["nb"] == 4


def test_ajouts_nouveaux_simultanes_une_seule_ligne(env):  # cas 7 (ajout)
    c, codes = env
    h = connecter(c, codes, A)
    statuts = _simultanes([lambda: c.put("/api/cans?nouvelle=1", json=canette(), headers=h)] * 2)
    assert statuts == [200, 409]
    assert _nb(A) == 1
    assert [x["ean"] for x in c.get("/api/cans", headers=h).json()] == [MANGO]


def test_exemplaire_supplementaire_compte_une_seule_fois(env):  # cas 3 et 6 (double envoi)
    c, codes = env
    h = connecter(c, codes, A)
    c.put("/api/cans?nouvelle=1", json=canette(), headers=h)
    r = c.patch(f"/api/cans/{MANGO}/nb", json={"delta": 1, "attendu": 1}, headers=h)
    assert r.status_code == 200 and r.json()["nb"] == 2
    # Même demande renvoyée (quantité affichée 1) : refusée, la quantité reste 2.
    r = c.patch(f"/api/cans/{MANGO}/nb", json={"delta": 1, "attendu": 1}, headers=h)
    assert r.status_code == 409 and r.json()["detail"] == "la quantité a changé entre-temps"
    assert _nb(A) == 2
    # Nouvelle décision avec la quantité à jour : acceptée.
    assert c.patch(f"/api/cans/{MANGO}/nb", json={"delta": 1, "attendu": 2}, headers=h).json()["nb"] == 3


def test_exemplaires_simultanes_un_seul_applique(env):  # cas 7 (exemplaire)
    c, codes = env
    h = connecter(c, codes, A)
    c.put("/api/cans?nouvelle=1", json=canette(), headers=h)
    appel = lambda: c.patch(f"/api/cans/{MANGO}/nb", json={"delta": 1, "attendu": 1}, headers=h)  # noqa: E731
    assert _simultanes([appel] * 3) == [200, 409, 409]
    assert _nb(A) == 2


def test_attendu_sur_une_canette_non_possedee(env):
    c, codes = env
    h = connecter(c, codes, A)
    r = c.patch(f"/api/cans/{MANGO}/nb", json={"delta": 1, "attendu": 1}, headers=h)
    assert r.status_code == 404
    assert c.patch(f"/api/cans/{MANGO}/nb", json={"delta": 1, "attendu": 0}, headers=h).status_code == 422


def test_deux_utilisateurs_meme_produit_isoles(env):  # cas 9
    c, codes = env
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    c.put("/api/cans?nouvelle=1", json=canette(), headers=ha)
    c.patch(f"/api/cans/{MANGO}/nb", json={"delta": 1, "attendu": 1}, headers=ha)
    # B possède le même produit : sa propre ligne, sans conflit avec celle de A.
    assert c.put("/api/cans?nouvelle=1", json=canette(), headers=hb).status_code == 200
    assert c.patch(f"/api/cans/{MANGO}/nb", json={"delta": 1, "attendu": 1}, headers=hb).json()["nb"] == 2
    assert _nb(A) == 2
    # La quantité attendue par A porte sur sa ligne seulement.
    assert c.patch(f"/api/cans/{MANGO}/nb", json={"delta": 1, "attendu": 2}, headers=ha).json()["nb"] == 3
    assert (_nb(A), _nb(B)) == (3, 2)
    # Une canette que B ne possède pas reste introuvable pour lui, même si A la possède.
    c.put("/api/cans?nouvelle=1", json=canette(ULTRA, nom="Ultra"), headers=ha)
    assert c.patch(f"/api/cans/{ULTRA}/nb", json={"delta": 1, "attendu": 1}, headers=hb).status_code == 404
    assert _nb(A, ULTRA) == 1


def test_variante_differente_autre_code_autre_ligne(env):  # cas 10
    c, codes = env
    h = connecter(c, codes, A)
    c.put("/api/cans?nouvelle=1", json=canette(nom="Mango Loco", variante=""), headers=h)
    r = c.put("/api/cans?nouvelle=1", json=canette(PIPE, nom="Mango Loco", variante="Zéro sucre"), headers=h)
    assert r.status_code == 200 and r.json()["nb"] == 1
    assert (_nb(A, MANGO), _nb(A, PIPE)) == (1, 1)
