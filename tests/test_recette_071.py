"""Recette 0.7.1 (SM-020) : scénarios ciblés N1 à N8, interactions et cas limites.

Fichier de campagne : il ne modifie pas l'application. Chaque test documente ce qui est ATTENDU ; un test en échec
signale un écart à analyser (bug probable), pas une erreur du test. Base : TEST_DATABASE_URL (test_donald).
"""
import threading

import pytest

import api.index as ix
from test_api import (  # noqa: F401  (env est une fixture)
    A, ABONNEMENT, B, C, PNG_1PX, _conversation_ouverte, _echanges, _mise_en_relation, _purger, _rechercher,
    canette, connecter, env, fiche, supprimer,
)

D, E = "test-d@example.com", "test-e@example.com"
MANGO, ULTRA, PIPE = "2000000000015", "2000000000022", "2000000000039"


def _uid(email):
    with ix.base() as cx:
        r = cx.execute("SELECT id FROM users WHERE email = %s", (email,)).fetchone()
    return r["id"] if r else None


def _nb(email, ean=MANGO):
    with ix.base() as cx:
        r = cx.execute("SELECT c.nb FROM collection c JOIN users u ON u.id = c.user_id WHERE u.email = %s AND c.ean = %s",
                       (email, ean)).fetchone()
    return r["nb"] if r else None


def _statut(eid):
    with ix.base() as cx:
        return cx.execute("SELECT statut FROM echanges WHERE id = %s", (eid,)).fetchone()["statut"]


@pytest.fixture()
def accueil_reinitialise():
    yield
    with ix.base() as cx:
        cx.execute("DELETE FROM accueil")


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


@pytest.mark.xfail(strict=True, reason="BUG-02 hors périmètre SM-023 : décision d'Eleazar (empreinte de l'adresse)")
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
