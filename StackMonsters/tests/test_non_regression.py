"""Non-régressions diverses issues de la recette 0.7.1 (regroupées en 0.7.3, I-35) : en-têtes de cache de l'API
(N1), validation des échanges (N2), route de test (N6) et message d'accueil (N7)."""
import threading

import pytest

import api.index as ix
from aides import D, E, MANGO, PIPE, ULTRA, _nb, _statut, _uid  # noqa: F401
from test_api import (  # noqa: F401  (env est une fixture)
    A, ABONNEMENT, B, C, PNG_1PX, _conversation_ouverte, _echanges, _mise_en_relation, _purger, _rechercher,
    canette, connecter, env, fiche, supprimer,
)


# ---------------------------------------------------------------- N1 : en-têtes de cache de l'API (#38)

def test_n1_entetes_cache_sur_toutes_les_familles_de_routes(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    ha, hc = connecter(c, codes, A), connecter(c, codes, C)
    c.put("/api/cans", json=canette(nom="Mango", photo=PNG_1PX), headers=ha)
    c.put(f"/api/wiki/{MANGO}/photo", json={"photo": PNG_1PX}, headers=hc)
    reponses = [
        c.get("/api/wiki", headers=ha), c.get("/api/wiki/recherche", headers=ha), c.get("/api/accueil", headers=ha),
        c.get("/api/annonce", headers=ha), c.get("/api/admin/comptes", headers=hc), c.get("/api/admin/accueil", headers=hc),
        c.get("/api/cans/9999999999999", headers=ha),  # 404
        c.get("/api/admin/comptes", headers=ha),  # 403
        c.post("/api/auth/verification", json={"email": A, "code": "000000"}),  # 401 publique
        c.get("/api/cron/purge-comptes"),  # 503/401 publique
    ]
    for r in reponses:
        assert r.headers.get("cache-control") == "private, no-store", (r.request.url, r.status_code)
        assert "authorization" in r.headers.get("vary", "").lower(), r.request.url
    for r in (c.get(f"/api/wiki/{MANGO}/photo", headers=ha), c.get(f"/api/cans/{MANGO}/photo", headers=ha)):
        assert r.status_code == 200 and r.headers["cache-control"] == "private, max-age=86400"
        assert "authorization" in r.headers["vary"].lower(), r.request.url


# ---------------------------------------------------------------- N2 : validation atomique et idempotente (#39)

def test_n2_validation_negatifs_tiers_inconnu_statuts(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", D)
    ha, hb = _mise_en_relation(c, codes)
    hc = connecter(c, codes, C)
    n = _echanges(c, hb)["notifications"][0]
    eid = n["id"]
    assert c.post(f"/api/echanges/{eid}/valider", headers=hb).status_code == 409  # « signalee »
    c.post(f"/api/echanges/{eid}/accepter", headers=hb)
    assert c.post(f"/api/echanges/{eid}/valider", headers=ha).status_code == 409  # « demandee »
    c.post(f"/api/echanges/{eid}/accepter", headers=ha)
    assert c.post(f"/api/echanges/{eid}/valider", headers=hc).status_code == 404  # tiers
    assert c.post("/api/echanges/987654321/valider", headers=ha).status_code == 404
    assert c.post(f"/api/echanges/{eid}/valider").status_code == 401
    assert c.post("/api/echanges/abc/valider", headers=ha).status_code == 422
    # Conversation fermée par un signalement : plus validable.
    c.post(f"/api/echanges/{eid}/signaler", json={"motif": "Arnaque ou tentative de vente"}, headers=hb)
    assert c.post(f"/api/echanges/{eid}/valider", headers=ha).status_code == 409
    assert _nb(A) == 2 and _nb(B) is None


def test_n2_echange_termine_rejoue_par_les_deux_sans_second_transfert(env):
    c, codes = env
    ha, hb, eid = _conversation_ouverte(c, codes, nb=3)
    assert c.post(f"/api/echanges/{eid}/valider", headers=ha).status_code == 200
    assert c.post(f"/api/echanges/{eid}/valider", headers=hb).json()["statut"] == "terminee"
    for h in (ha, hb, ha, hb):
        r = c.post(f"/api/echanges/{eid}/valider", headers=h)
        assert r.status_code == 200 and r.json()["statut"] == "terminee"
    assert (_nb(A), _nb(B)) == (2, 1)


def test_n2_double_sous_un_code_secondaire_valide_bien(env):
    """Cas limite : le possesseur a la fiche sous son code principal (1 exemplaire) ET sous un code secondaire
    (2 exemplaires). La mise en relation est proposée (double vu sur le code secondaire) ; la validation doit
    retirer l'exemplaire en double, pas refuser « plus en double »."""
    c, codes = env
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    c.put("/api/cans", json=canette(MANGO, nom="Mango", nb=1), headers=ha)
    with ix.base() as cx:
        cx.execute("INSERT INTO wiki_codes (ean, fiche, ajout) VALUES (%s, %s, '2026-01-01')", (PIPE, MANGO))
        cx.execute("DELETE FROM wiki WHERE ean = %s", (PIPE,))
        cx.execute("INSERT INTO collection (user_id, ean, nom, nb, ajout, maj) VALUES (%s, %s, 'Mango EU', 2, "
                   "'2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')", (_uid(A), PIPE))
    c.delete(f"/api/cans/{MANGO}", headers=hb)
    assert c.post(f"/api/wiki/{MANGO}/recherche", headers=hb).status_code == 200
    notifs = _echanges(c, hb)["notifications"]
    assert len(notifs) == 1, "mise en relation attendue (double sous le code secondaire)"
    eid = notifs[0]["id"]
    c.post(f"/api/echanges/{eid}/accepter", headers=hb)
    c.post(f"/api/echanges/{eid}/accepter", headers=ha)
    c.post(f"/api/echanges/{eid}/valider", headers=ha)
    r = c.post(f"/api/echanges/{eid}/valider", headers=hb)
    assert r.status_code == 200, f"validation refusée : {r.status_code} {r.text}"
    assert _nb(A, PIPE) == 1 and _nb(A, MANGO) == 1 and _nb(B) == 1


# ---------------------------------------------------------------- N6 : notification de test (#31)

def test_n6_route_absente_sans_variable_et_reservee(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    ha, hc = connecter(c, codes, A), connecter(c, codes, C)
    for valeur in (None, "0", "true", "oui", " 1"):
        if valeur is None:
            monkeypatch.delenv("NOTIF_TEST_ACTIVE", raising=False)
        else:
            monkeypatch.setenv("NOTIF_TEST_ACTIVE", valeur)
        assert c.post("/api/admin/push/test", headers=hc).status_code == 404, valeur
        assert c.post("/api/admin/push/test", headers=ha).status_code == 404, valeur
        assert c.get("/api/admin/annonces", headers=hc).json()["notif_test"] is False
    assert c.post("/api/admin/push/test").status_code == 401
    monkeypatch.setenv("NOTIF_TEST_ACTIVE", "1")
    assert c.post("/api/admin/push/test", headers=ha).status_code == 403
    assert c.get("/api/admin/annonces", headers=hc).json()["notif_test"] is True
    monkeypatch.delenv("VAPID_PUBLIC_KEY", raising=False)
    assert c.post("/api/admin/push/test", headers=hc).json()["push"] is False
    assert c.get("/api/admin/push/test", headers=hc).status_code == 405


# ---------------------------------------------------------------- N7 : message d'accueil (#34)

def test_n7_limites_et_negatifs(env, monkeypatch, accueil_reinitialise):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    ha, hc = connecter(c, codes, A), connecter(c, codes, C)
    url = "/api/admin/accueil"
    assert c.put(url, json={"titre": "x" * (ix.TITRE_ANNONCE_MAX + 1), "texte": "a", "actif": True}, headers=hc).status_code == 422
    assert c.put(url, json={"titre": "x" * ix.TITRE_ANNONCE_MAX, "texte": "a" * ix.ANNONCE_MAX, "actif": True},
                 headers=hc).status_code == 200
    assert c.put(url, json={"texte": "", "actif": False}, headers=hc).status_code == 200  # désactivé, vide accepté
    assert c.get("/api/accueil", headers=ha).json() == {"accueil": None}
    assert c.put(url, json={"texte": "\n\t ", "actif": True}, headers=hc).status_code == 422
    assert c.put(url, json={"texte": "ok", "actif": "peut-être"}, headers=hc).status_code == 422
    assert c.put(url, json={"texte": "ok"}, headers=hc).json()["actif"] is False  # actif absent : désactivé
    assert c.put(url, headers=hc).status_code == 422
    assert c.put(url, json={"texte": "ok", "actif": True}).status_code == 401
    html = '<img src=x onerror="alert(1)"> **gras**'
    r = c.put(url, json={"titre": "", "texte": html, "actif": True}, headers=hc).json()
    assert r["texte"] == html and r["titre"] == ""
    hd = connecter(c, codes, D)
    assert c.get("/api/accueil", headers=hd).json()["accueil"] == {"titre": "", "texte": html}
    assert c.post("/api/accueil/vu", headers=hd).status_code == 204
    assert c.post("/api/accueil/vu", headers=hd).status_code == 204  # idempotent
    assert c.get("/api/accueil", headers=hd).json()["accueil"] is None
    # Le propriétaire lui-même, compte créé après la migration : voit-il l'accueil ?
    print("accueil pour le propriétaire :", c.get("/api/accueil", headers=hc).json())


def test_n7_n2_accueil_et_annonce_pour_un_nouveau_compte(env, monkeypatch, accueil_reinitialise):
    """Un message à tous envoyé avant la création du compte n'est jamais montré ; l'accueil oui."""
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    hc = connecter(c, codes, C)
    c.post("/api/admin/annonces", json={"titre": "Ancien", "texte": "Ancien message"}, headers=hc)
    c.put("/api/admin/accueil", json={"titre": "Bienvenue", "texte": "Salut", "actif": True}, headers=hc)
    with ix.base() as cx:  # annonce datée d'avant la création des comptes suivants
        cx.execute("UPDATE annonces SET cree = cree - 10")
    hd = connecter(c, codes, D)
    assert c.get("/api/annonce", headers=hd).json()["annonce"] is None
    assert c.get("/api/accueil", headers=hd).json()["accueil"]["titre"] == "Bienvenue"
    assert _echanges(c, hd)["annonces"] == []
