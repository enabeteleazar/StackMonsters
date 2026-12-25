"""Suppression de compte (#3) : délai de grâce, purge, interactions avec les échanges, le blocage (BUG-02) et
l'accueil. Non-régressions issues de la recette 0.7.1 (N2, N3), regroupées en 0.7.3 (I-35)."""
import threading

import pytest

import api.index as ix
from aides import D, E, MANGO, PIPE, ULTRA, _nb, _statut, _uid  # noqa: F401
from test_api import (  # noqa: F401  (env est une fixture)
    A, ABONNEMENT, B, C, PNG_1PX, _conversation_ouverte, _echanges, _mise_en_relation, _purger, _rechercher,
    canette, connecter, env, fiche, supprimer,
)


def test_n2_n3_validation_simultanee_et_demande_de_suppression(env):
    """Interaction #39 × #3 : le chercheur valide (le possesseur a déjà validé) pendant que le possesseur demande la
    suppression de son compte. Invariant : soit l'échange est terminé avec un seul transfert, soit il est annulé
    sans transfert ; jamais un transfert sur un échange annulé, jamais de quantité négative."""
    c, codes = env
    issues = set()
    for tour in range(6):
        with ix.base() as cx:
            cx.execute("DELETE FROM users WHERE email IN (%s, %s)", (A, B))
        ha, hb, eid = _conversation_ouverte(c, codes)
        assert c.post(f"/api/echanges/{eid}/valider", headers=ha).status_code == 200
        depart = threading.Barrier(2)
        res = {}

        def valider():
            depart.wait()
            res["v"] = c.post(f"/api/echanges/{eid}/valider", headers=hb).status_code

        def suppr():
            depart.wait()
            res["s"] = supprimer(c, ha, A).status_code

        fils = [threading.Thread(target=valider), threading.Thread(target=suppr)]
        for f in fils:
            f.start()
        for f in fils:
            f.join()
        statut = _statut(eid)
        assert res["s"] == 200
        assert res["v"] in (200, 404, 409), res
        if statut == "terminee":
            assert (_nb(A), _nb(B)) == (1, 1), (tour, res)
        else:
            assert statut == "annulee" and _nb(A) == 2 and _nb(B) is None, (tour, statut, res)
        issues.add(statut)
    print("issues observées :", issues)


def test_n2_n3_annulation_de_la_suppression_laisse_l_echange_annule(env):
    c, codes = env
    ha, hb, eid = _conversation_ouverte(c, codes)
    c.post(f"/api/echanges/{eid}/valider", headers=hb)
    assert supprimer(c, ha, A).status_code == 200
    assert c.post(f"/api/echanges/{eid}/valider", headers=hb).status_code == 404
    ha = connecter(c, codes, A)
    assert c.post("/api/auth/annuler-suppression", headers=ha).status_code == 200
    assert c.post(f"/api/echanges/{eid}/valider", headers=ha).status_code == 409
    assert _statut(eid) == "annulee" and _nb(A) == 2 and _nb(B) is None
    # Conséquence : la paire (A, B, Mango) n'est jamais reproposée, même si les conditions sont réunies.
    assert _echanges(c, hb)["notifications"] == [] and _echanges(c, hb)["conversations"] == []


# ---------------------------------------------------------------- N3 : suppression avec délai de grâce (#3)

def test_n3_confirmation_negatifs_et_limites(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    ha, hc = connecter(c, codes, A), connecter(c, codes, C)
    assert c.request("DELETE", "/api/auth/compte", headers=ha).status_code == 422  # sans corps
    assert supprimer(c, ha, "").status_code == 422
    assert supprimer(c, ha, B).status_code == 422  # adresse d'un autre membre
    assert supprimer(c, ha, "x" * 255).status_code == 422
    assert supprimer(c, hc, C).status_code == 403  # propriétaire
    assert c.request("DELETE", "/api/auth/compte", json={"confirmation": A}).status_code == 401
    r = supprimer(c, ha, f"  {A.upper()}  ")
    assert r.status_code == 200 and r.json()["suppression_prevue_le"]


def test_n3_compte_en_attente_ecritures_refusees_aussi_sur_echanges_et_wiki(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    ha, hb, eid = _conversation_ouverte(c, codes)
    assert supprimer(c, ha, A).status_code == 200
    ha = connecter(c, codes, A)
    for methode, url, corps in (
        ("POST", f"/api/echanges/{eid}/messages", {"texte": "toujours là ?"}),
        ("POST", f"/api/echanges/{eid}/valider", None),
        ("POST", f"/api/echanges/{eid}/signaler", {"motif": "Arnaque ou tentative de vente"}),
        ("POST", "/api/wiki/propositions", {"nom": "Fantôme", "ean": ""}),
        ("POST", f"/api/wiki/{MANGO}/signalement", {"motif": "Erreur"}),
        ("POST", "/api/push/abonnement", ABONNEMENT),
        ("POST", "/api/accueil/vu", None),
        ("POST", "/api/annonce/1/vue", None),
        ("GET", "/api/wiki/saveurs", None),
        ("GET", "/api/stats", None),
    ):
        r = c.request(methode, url, json=corps, headers=ha)
        assert r.status_code == 403, (methode, url, r.status_code)
    # Côté B : ni message ni signalement possible vers A en attente (404, sans dire pourquoi).
    assert c.post(f"/api/echanges/{eid}/messages", json={"texte": "hé"}, headers=hb).status_code == 404
    assert c.post(f"/api/echanges/{eid}/signaler", json={"motif": "Arnaque ou tentative de vente"},
                  headers=hb).status_code == 404


def test_n3_purge_reportee_tant_qu_un_signalement_de_l_auteur_n_est_pas_traite(env, monkeypatch):
    """BUG-01 (option a) : B signale A (non traité), puis B supprime son compte. La purge reporte l'effacement de B
    tant que le signalement n'est pas traité (B reste désactivé) ; une fois traité, la purge suivante efface B."""
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    ha, hb, eid = _conversation_ouverte(c, codes)
    hc = connecter(c, codes, C)
    c.post(f"/api/echanges/{eid}/messages", json={"texte": "Paye-moi 50 € d'abord"}, headers=ha)
    c.post(f"/api/echanges/{eid}/signaler", json={"motif": "Arnaque ou tentative de vente"}, headers=hb)
    assert len(c.get("/api/admin/signalements-membres", headers=hc).json()) == 1
    assert supprimer(c, hb, B).status_code == 200
    # Pendant le délai : toujours visible du propriétaire.
    assert len(c.get("/api/admin/signalements-membres", headers=hc).json()) == 1
    # Délai écoulé : B n'est pas effacé, le signalement et sa conversation restent examinables.
    assert _purger(B) == 0
    assert _uid(B) is not None
    restants = c.get("/api/admin/signalements-membres", headers=hc).json()
    assert len(restants) == 1 and restants[0]["messages"], "signalement non traité contre A effacé par la purge de B"
    # B reste désactivé : sa reconnexion ne rouvre rien (écran de suppression programmée, 403 ailleurs).
    with ix.base() as cx:
        assert cx.execute("SELECT suppression_prevue_le FROM users WHERE email = %s", (B,)).fetchone()[
            "suppression_prevue_le"] is not None
    # Un autre compte en attente, sans signalement, n'est pas bloqué par celui de B.
    hd = connecter(c, codes, D)
    assert supprimer(c, hd, D).status_code == 200
    assert _purger(D) == 1 and _uid(D) is None and _uid(B) is not None
    # Signalement traité : la purge suivante reprend B.
    assert c.post(f"/api/admin/signalements-membres/{restants[0]['id']}/traite", headers=hc).status_code == 200
    with ix.base() as cx:
        assert ix.purger_comptes(cx) == 1
    assert _uid(B) is None
    with ix.base() as cx:
        assert ix.purger_comptes(cx) == 0


def test_n3_compte_bloque_pendant_le_delai_puis_purge(env, monkeypatch):
    """Interaction #3 × blocage : A demande la suppression, puis le propriétaire bloque A pendant le délai. Attendu :
    le blocage n'est pas contourné par la purge (sinon A se réinscrit avec la même adresse, sans blocage)."""
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    ha, hc = connecter(c, codes, A), connecter(c, codes, C)
    assert supprimer(c, ha, A).status_code == 200
    comptes = {x["email"]: x for x in c.get("/api/admin/comptes", headers=hc).json()}
    assert comptes[A]["suppression_prevue_le"]
    assert c.post(f"/api/admin/comptes/{comptes[A]['id']}/blocage", json={"bloque": True}, headers=hc).status_code == 200
    assert c.post("/api/auth/demande", json={"email": A}).status_code == 200
    assert A not in codes or c.post("/api/auth/verification", json={"email": A, "code": codes[A]}).status_code in (401, 403)
    _purger(A)
    codes.pop(A, None)
    c.post("/api/auth/demande", json={"email": A})
    assert A not in codes, "après la purge, le compte bloqué peut se réinscrire avec la même adresse"


def test_n3_reconnexion_apres_le_delai_avant_la_purge_cree_un_compte_neuf(env, monkeypatch, accueil_reinitialise):
    """Interaction #3 × #34 : délai écoulé, purge pas encore passée, le membre se reconnecte : compte neuf, vide,
    et il reçoit le message d'accueil (nouveau compte)."""
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    hc = connecter(c, codes, C)
    c.put("/api/admin/accueil", json={"titre": "Bienvenue", "texte": "Salut", "actif": True}, headers=hc)
    ha = connecter(c, codes, A)
    c.post("/api/accueil/vu", headers=ha)
    c.put("/api/cans", json=canette(nom="Mango", notes="privé"), headers=ha)
    ancien = _uid(A)
    assert supprimer(c, ha, A).status_code == 200
    with ix.base() as cx:
        cx.execute("UPDATE users SET suppression_prevue_le = now() - interval '1 second' WHERE email = %s", (A,))
    assert c.post("/api/auth/annuler-suppression", headers=ha).status_code == 401
    ha = connecter(c, codes, A)
    assert _uid(A) != ancien
    assert c.get("/api/auth/moi", headers=ha).json()["suppression_prevue_le"] is None
    assert c.get("/api/cans", headers=ha).json() == []
    assert c.get("/api/accueil", headers=ha).json()["accueil"] == {"titre": "Bienvenue", "texte": "Salut"}


def test_n3_n7_reconnexion_pendant_le_delai_et_message_d_accueil(env, monkeypatch, accueil_reinitialise):
    """Réinscription pendant le délai × accueil : même compte (jamais de doublon), pas d'accueil pendant le délai
    (403), puis après annulation l'accueil n'est montré que s'il n'avait pas été vu."""
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    hc = connecter(c, codes, C)
    c.put("/api/admin/accueil", json={"titre": "Bienvenue", "texte": "Salut", "actif": True}, headers=hc)
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    c.post("/api/accueil/vu", headers=hb)  # B l'a vu, A non
    for h, email in ((ha, A), (hb, B)):
        assert supprimer(c, h, email).status_code == 200
    attente = c.get("/api/admin/accueil", headers=hc).json()["comptes_en_attente"]
    with ix.base() as cx:
        assert cx.execute("SELECT COUNT(*) AS n FROM users WHERE email = %s", (A,)).fetchone()["n"] == 1
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    with ix.base() as cx:
        assert cx.execute("SELECT COUNT(*) AS n FROM users WHERE email IN (%s, %s)", (A, B)).fetchone()["n"] == 2
    assert c.get("/api/accueil", headers=ha).status_code == 403
    for h in (ha, hb):
        c.post("/api/auth/annuler-suppression", headers=h)
    assert c.get("/api/accueil", headers=ha).json()["accueil"] is not None
    assert c.get("/api/accueil", headers=hb).json()["accueil"] is None
    assert c.get("/api/admin/accueil", headers=hc).json()["comptes_en_attente"] == attente + 1


def test_n3_compte_en_attente_et_message_a_tous(env, monkeypatch):
    """Interaction #3 × message à tous : un compte en attente n'est pas notifié ; le nombre d'appareils affiché dans
    l'Administration devrait correspondre aux appareils réellement visés."""
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    monkeypatch.setenv("VAPID_PUBLIC_KEY", "cle-publique")
    monkeypatch.setenv("VAPID_PRIVATE_KEY", "cle-privee")
    envois = []
    monkeypatch.setattr(ix, "envoyer_push", lambda ab, charge, privee: envois.append(ab["endpoint"]) or 201)
    ha, hb, hc = connecter(c, codes, A), connecter(c, codes, B), connecter(c, codes, C)
    c.post("/api/push/abonnement", json={**ABONNEMENT, "endpoint": "https://push.example.com/a"}, headers=ha)
    c.post("/api/push/abonnement", json={**ABONNEMENT, "endpoint": "https://push.example.com/b"}, headers=hb)
    assert supprimer(c, ha, A).status_code == 200
    affiches = c.get("/api/admin/annonces", headers=hc).json()["appareils"]
    r = c.post("/api/admin/annonces", json={"titre": "Info", "texte": "Bonjour"}, headers=hc).json()
    assert envois == ["https://push.example.com/b"] and r["appareils"] == 1
    assert affiches == r["appareils"], f"Administration : {affiches} appareils annoncés, {r['appareils']} visés"


def test_n3_cron_purge_protections_et_proprietaire_jamais_purge(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    monkeypatch.delenv("CRON_SECRET", raising=False)
    assert c.get("/api/cron/purge-comptes").status_code == 503
    monkeypatch.setenv("CRON_SECRET", "s3cret")
    for entete in (None, "s3cret", "Bearer ", "Bearer S3CRET", "Bearer s3cret ", "Basic s3cret"):
        h = {"Authorization": entete} if entete is not None else {}
        assert c.get("/api/cron/purge-comptes", headers=h).status_code == 401, entete
    assert c.post("/api/cron/purge-comptes", headers={"Authorization": "Bearer s3cret"}).status_code == 405
    ha = connecter(c, codes, A)
    connecter(c, codes, C)
    supprimer(c, ha, A)
    with ix.base() as cx:  # même avec une date forcée, le propriétaire n'est jamais purgé
        cx.execute("UPDATE users SET suppression_prevue_le = now() - interval '1 day' WHERE email IN (%s, %s)", (A, C))
    ok = {"Authorization": "Bearer s3cret"}
    assert c.get("/api/cron/purge-comptes", headers=ok).json() == {"effaces": 1}
    assert c.get("/api/cron/purge-comptes", headers=ok).json() == {"effaces": 0}
    assert _uid(C) is not None and _uid(A) is None
    with ix.base() as cx:
        cx.execute("UPDATE users SET suppression_prevue_le = NULL WHERE email = %s", (C,))


def test_n3_purge_ne_touche_ni_au_wiki_ni_aux_autres(env):
    c, codes = env
    ha, hb, eid = _conversation_ouverte(c, codes)
    c.post(f"/api/echanges/{eid}/messages", json={"texte": "ok"}, headers=hb)
    c.put("/api/cans", json=canette(ULTRA, nom="Ultra", nb=1), headers=hb)
    supprimer(c, ha, A)
    assert _purger(A) == 1
    assert fiche(c, hb, MANGO) is not None  # fiche du Wiki gardée
    assert _nb(B, ULTRA) == 1
    with ix.base() as cx:
        assert cx.execute("SELECT COUNT(*) AS n FROM echanges WHERE id = %s", (eid,)).fetchone()["n"] == 0
        assert cx.execute("SELECT COUNT(*) AS n FROM messages WHERE echange = %s", (eid,)).fetchone()["n"] == 0
