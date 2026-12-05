"""Modération du Wiki (#9, #32) et blocage des comptes : fiches en vérification ou refusées, comptes bloqués.
Non-régressions issues de la recette 0.7.1 (N4, BUG-06), regroupées en 0.7.3 (I-35)."""
import threading

import pytest

import api.index as ix
from aides import D, E, MANGO, PIPE, ULTRA, _nb, _statut, _uid  # noqa: F401
from test_api import (  # noqa: F401  (env est une fixture)
    A, ABONNEMENT, B, C, PNG_1PX, _conversation_ouverte, _echanges, _mise_en_relation, _purger, _rechercher,
    canette, connecter, env, fiche, supprimer,
)


# ---------------------------------------------------------------- N4 / N5 : fiche en vérification, refus, photo

def _proposer(c, h, nom="Fantôme Citron", photo=None):
    corps = {"nom": nom, "ean": MANGO, "confirmer_doublon": True}
    if photo:
        corps["photo"] = photo
    r = c.post("/api/wiki/propositions", json=corps, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


def test_n4_mention_en_verification_puis_acceptee(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    ha, hb, hc = connecter(c, codes, A), connecter(c, codes, B), connecter(c, codes, C)
    assert _proposer(c, ha)["en_verification"] is True
    assert fiche(c, hb, MANGO)["en_verification"] is True
    assert "moderation" not in fiche(c, hb, MANGO) and "provenance" not in fiche(c, hb, MANGO)
    assert c.post(f"/api/wiki/{MANGO}/moderation", json={"decision": "acceptee"}, headers=ha).status_code == 403
    c.post(f"/api/wiki/{MANGO}/moderation", json={"decision": "acceptee"}, headers=hc)
    assert fiche(c, hb, MANGO)["en_verification"] is False
    assert c.post(f"/api/wiki/{MANGO}/moderation", json={"decision": "inconnue"}, headers=hc).status_code == 422
    assert c.post("/api/wiki/0000000000000/moderation", json={"decision": "refusee"}, headers=hc).status_code == 404


def test_n4_fiche_refusee_inaccessible_aux_membres_par_toutes_les_routes(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    ha, hb, hc = connecter(c, codes, A), connecter(c, codes, B), connecter(c, codes, C)
    _proposer(c, ha, nom="Fantôme Saveurunique", photo=PNG_1PX)
    c.post(f"/api/wiki/{MANGO}/moderation", json={"decision": "refusee", "motif": "Photo"}, headers=hc)
    for h in (ha, hb):  # même l'auteur de la proposition
        assert fiche(c, h, MANGO) is None
        assert _rechercher(c, h, q="Saveurunique")["fiches"] == []
        assert _rechercher(c, h, q=MANGO)["fiches"] == []
        assert "Fantôme Saveurunique" not in _rechercher(c, h, q="Fantome Saveurunik")["suggestions"]
        assert c.post(f"/api/wiki/{MANGO}/recherche", headers=h).status_code == 404
        assert c.delete(f"/api/wiki/{MANGO}/recherche", headers=h).status_code == 404
        assert c.get(f"/api/wiki/{MANGO}/photo", headers=h).status_code == 404
        # S-01 : un membre ne rattache pas de code-barres à une fiche refusée (le catalogue n'est pas modifié).
        assert c.post(f"/api/wiki/{MANGO}/code-barres", json={"ean": "4006381333931"}, headers=h).status_code == 404
    with ix.base() as cx:
        assert cx.execute("SELECT 1 FROM wiki_codes WHERE ean = '4006381333931'").fetchone() is None
    assert c.get(f"/api/wiki/{MANGO}/photo", headers=hc).status_code == 200
    assert fiche(c, hc, MANGO)["moderation"] == "refusee"
    # Le membre peut-il signaler une fiche qu'il ne voit plus ? (fuite d'existence mineure)
    print("signalement d'une fiche refusée par un membre :", c.post(f"/api/wiki/{MANGO}/signalement",
          json={"motif": "Erreur"}, headers=hb).status_code)


def test_n4_scan_d_une_canette_refusee_par_un_autre_membre(env, monkeypatch):
    """Cas limite : B scanne le code d'une fiche refusée. Il doit pouvoir l'ajouter à sa collection sans voir la
    photo refusée, et sans recréer de fiche (pas de doublon)."""
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    ha, hb, hc = connecter(c, codes, A), connecter(c, codes, B), connecter(c, codes, C)
    c.put("/api/cans", json=canette(nom="Refusée", photo=PNG_1PX), headers=ha)
    c.put(f"/api/wiki/{MANGO}/photo", json={"photo": PNG_1PX}, headers=hc)
    c.post(f"/api/wiki/{MANGO}/moderation", json={"decision": "refusee", "motif": "Photo"}, headers=hc)
    r = c.put("/api/cans", json=canette(nom="Scan B"), headers=hb)
    assert r.status_code == 200, r.text
    ligne = next(x for x in c.get("/api/cans", headers=hb).json() if x["ean"] == MANGO)
    assert ligne["photo_version"] is None
    assert c.get(f"/api/cans/{MANGO}/photo", headers=hb).status_code == 404
    # A garde sa photo personnelle.
    assert c.get(f"/api/cans/{MANGO}/photo", headers=ha).status_code == 200
    with ix.base() as cx:
        assert cx.execute("SELECT COUNT(*) AS n FROM wiki WHERE ean = %s", (MANGO,)).fetchone()["n"] == 1


def test_n4_reacceptation_rend_les_recherches_et_les_mises_en_relation(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    hc = connecter(c, codes, C)
    ha, hb = _mise_en_relation(c, codes)
    url = f"/api/wiki/{MANGO}/moderation"
    c.post(url, json={"decision": "refusee"}, headers=hc)
    # Pendant le refus, A met une autre canette en double : la fiche refusée n'interfère pas.
    c.put("/api/cans", json=canette(ULTRA, nom="Ultra", nb=2), headers=ha)
    c.delete(f"/api/cans/{ULTRA}", headers=hb)
    c.post(f"/api/wiki/{ULTRA}/recherche", headers=hb)
    assert [n["fiche"]["ean"] for n in _echanges(c, hb)["notifications"]] == [ULTRA]
    c.post(url, json={"decision": "acceptee"}, headers=hc)
    assert sorted(n["fiche"]["ean"] for n in _echanges(c, hb)["notifications"]) == [MANGO, ULTRA]


def test_n4_n3_fiche_refusee_et_compte_en_attente(env, monkeypatch):
    """Interaction : conversation ouverte sur une fiche refusée, puis l'un des deux demande la suppression puis
    l'annule ; la conversation ne revient pas en cours (annulée), rien n'est transféré."""
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    hc = connecter(c, codes, C)
    ha, hb, eid = _conversation_ouverte(c, codes)
    c.post(f"/api/wiki/{MANGO}/moderation", json={"decision": "refusee"}, headers=hc)
    assert supprimer(c, hb, B).status_code == 200
    assert _echanges(c, ha)["conversations"] == []
    hb = connecter(c, codes, B)
    c.post("/api/auth/annuler-suppression", headers=hb)
    assert _statut(eid) == "annulee" and _nb(A) == 2


# ---------------------------------------------------------------- Existant (recherche de régressions)

def test_bug06_compte_bloque_ni_propose_ni_compte(env, monkeypatch):
    """Constat hors nouveautés : un compte bloqué (Administration) garde ses doubles proposés aux autres membres,
    comme un compte en attente de suppression ne l'est plus. Attendu : traité comme un compte en attente."""
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    ha, hc = connecter(c, codes, A), connecter(c, codes, C)
    c.put("/api/cans", json=canette(nom="Mango", nb=2), headers=ha)
    aid = {x["email"]: x["id"] for x in c.get("/api/admin/comptes", headers=hc).json()}[A]
    c.post(f"/api/admin/comptes/{aid}/blocage", json={"bloque": True}, headers=hc)
    hb = connecter(c, codes, B)
    c.post(f"/api/wiki/{MANGO}/recherche", headers=hb)
    assert fiche(c, hb, MANGO)["doubles"] == 0, "doubles d'un compte bloqué comptés sur la fiche"
    assert _echanges(c, hb)["notifications"] == [], "mise en relation proposée avec un compte bloqué"
    assert _rechercher(c, hb, doubles="true")["fiches"] == [], "filtre « doubles » : compte bloqué compté"
    # Recherche d'un compte bloqué : non comptée.
    c.post(f"/api/admin/comptes/{aid}/blocage", json={"bloque": False}, headers=hc)
    ha = connecter(c, codes, A)  # le blocage a fermé ses sessions
    c.delete(f"/api/cans/{MANGO}", headers=hb)
    c.post(f"/api/wiki/{MANGO}/recherche", headers=hb)
    bid = {x["email"]: x["id"] for x in c.get("/api/admin/comptes", headers=hc).json()}[B]
    assert fiche(c, ha, MANGO)["recherches"] == 1
    c.post(f"/api/admin/comptes/{bid}/blocage", json={"bloque": True}, headers=hc)
    assert fiche(c, ha, MANGO)["recherches"] == 0, "recherche d'un compte bloqué comptée"
    # Débloqué : de nouveau visible (rien n'a été effacé).
    c.post(f"/api/admin/comptes/{bid}/blocage", json={"bloque": False}, headers=hc)
    hb = connecter(c, codes, B)
    assert fiche(c, hb, MANGO)["doubles"] == 1 and fiche(c, ha, MANGO)["recherches"] == 1
    assert len(_echanges(c, hb)["notifications"]) == 1
    assert [f["ean"] for f in _rechercher(c, hb, doubles="true")["fiches"]] == [MANGO]
