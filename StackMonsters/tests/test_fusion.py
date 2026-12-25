"""SM-037 : fusion de deux fiches du Wiki (A gardée, B absorbée), prévisualisation, journal et annulation.

Les fiches et les lignes de collection sont posées directement en base (valeurs exactes : notes, photo, dates), les
actions passent par l'API comme pour le Dashboard. Chaque test compte les lignes et les exemplaires avant et après."""
import threading

import pytest

import api.index as ix
from test_api import A, B, C, PNG_1PX, _echanges, connecter, env  # noqa: F401  (env est une fixture)

O = "test-o@example.com"  # propriétaire
GA, AB, AC = "2000000000015", "2000000000022", "2000000000039"  # fiche gardée, absorbée, troisième fiche
SEC_B, SEC_A, ANCIEN_B = "2000000000046", "2000000000053", "2000000000060"  # codes secondaires, ancien code de B
PNG_2 = "data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw=="  # autre photo


@pytest.fixture()
def f(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", O)
    with ix.base() as cx:
        cx.execute("DELETE FROM wiki_fusions")
        cx.execute("DELETE FROM wiki_codes WHERE ean LIKE '200000000%'")
    yield c, codes, connecter(c, codes, O)
    with ix.base() as cx:
        cx.execute("DELETE FROM wiki_fusions")
        cx.execute("DELETE FROM wiki_codes WHERE ean LIKE '200000000%'")
        cx.execute("DELETE FROM wiki_exclus WHERE ean LIKE '200000000%'")


def _fiche(ean, **champs):
    v = {"nom": "", "volume": "", "categorie": "", "flavor": "", "status": "", "region": "", "variante": "",
         "description": "", "photo": None, "source": "code-barres", "moderation": "acceptee",
         "cree": "2026-01-01T00:00:00.000Z", "maj": "2026-01-01T00:00:00.000Z", **champs}
    with ix.base() as cx:
        cx.execute(
            "INSERT INTO wiki (ean, nom, volume, categorie, flavor, status, region, variante, description, photo, source, "
            "moderation, cree, maj) VALUES (%(ean)s, %(nom)s, %(volume)s, %(categorie)s, %(flavor)s, %(status)s, %(region)s, "
            "%(variante)s, %(description)s, %(photo)s, %(source)s, %(moderation)s, %(cree)s, %(maj)s)", {"ean": ean, **v})


def _ligne(email, ean, **champs):
    v = {"nom": "", "volume": "", "etat": "", "nb": 1, "notes": "", "photo": None,
         "ajout": "2026-02-01T00:00:00.000Z", "maj": "2026-02-01T00:00:00.000Z", **champs}
    with ix.base() as cx:
        cx.execute(
            "INSERT INTO collection (user_id, ean, nom, volume, etat, nb, notes, photo, ajout, maj) SELECT id, %(ean)s, "
            "%(nom)s, %(volume)s, %(etat)s, %(nb)s, %(notes)s, %(photo)s, %(ajout)s, %(maj)s FROM users WHERE email = %(e)s",
            {"e": email, "ean": ean, **v})


def _lignes(email=None):
    with ix.base() as cx:
        return cx.execute(
            "SELECT u.email, c.ean, c.nb, c.notes, c.photo, c.etat, c.nom, c.ajout FROM collection c JOIN users u "
            "ON u.id = c.user_id WHERE u.email LIKE 'test-%%@example.com' AND (%s::text IS NULL OR u.email = %s) "
            "ORDER BY u.email, c.ean", (email, email)).fetchall()


def _total():
    """(lignes, exemplaires) de tous les comptes de test."""
    lignes = _lignes()
    return len(lignes), sum(x["nb"] for x in lignes)


def _wiki(ean):
    with ix.base() as cx:
        return cx.execute("SELECT * FROM wiki WHERE ean = %s", (ean,)).fetchone()


def _etat():
    """Photographie des tables touchées par une fusion (comptes et fiches de test) : comparée avant et après."""
    requetes = {
        "wiki": "SELECT to_jsonb(w) j FROM wiki w WHERE ean LIKE '200000000%' ORDER BY ean",
        "wiki_codes": "SELECT to_jsonb(k) j FROM wiki_codes k WHERE fiche LIKE '200000000%' ORDER BY ean",
        "wiki_exclus": "SELECT to_jsonb(x) j FROM wiki_exclus x WHERE ean LIKE '200000000%' ORDER BY ean",
        "collection": "SELECT to_jsonb(c) j FROM collection c JOIN users u ON u.id = c.user_id "
                      "WHERE u.email LIKE 'test-%@example.com' ORDER BY c.user_id, c.ean",
        "echanges": "SELECT to_jsonb(e) j FROM echanges e WHERE fiche LIKE '200000000%' ORDER BY id",
        "messages": "SELECT to_jsonb(m) j FROM messages m JOIN echanges e ON e.id = m.echange "
                    "WHERE e.fiche LIKE '200000000%' ORDER BY m.id",
        "recherches": "SELECT to_jsonb(r) j FROM recherches r WHERE fiche LIKE '200000000%' ORDER BY user_id, fiche",
        "signalements": "SELECT to_jsonb(s) j FROM wiki_signalements s WHERE fiche LIKE '200000000%' ORDER BY id",
        "moderations": "SELECT to_jsonb(m) j FROM wiki_moderations m WHERE fiche LIKE '200000000%' ORDER BY id",
        "signalements_membres": "SELECT to_jsonb(s) j FROM signalements_membres s ORDER BY id",
    }
    with ix.base() as cx:
        return {t: [r["j"] for r in cx.execute(q)] for t, q in requetes.items()}


def _fusionner(c, h, gardee=GA, absorbee=AB):
    return c.post("/api/admin/fusions", json={"gardee": gardee, "absorbee": absorbee}, headers=h)


def _apercu(c, h, gardee=GA, absorbee=AB):
    return c.get("/api/admin/fusions/apercu", params={"gardee": gardee, "absorbee": absorbee}, headers=h)


def _annuler(c, h, fusion_id):
    return c.post(f"/api/admin/fusions/{fusion_id}/annulation", headers=h)


# ------------------------------------------------------------------------------------------------ cas simples

def test_cas_simple_la_ligne_de_b_rejoint_a_sans_rien_perdre(f):
    c, codes, ho = f
    connecter(c, codes, A)
    _fiche(GA, nom="Mango Loco", volume="500 ml")
    _fiche(AB, nom="Mango Loco (doublon)")
    _ligne(A, AB, nb=2, notes="trouvée à Lisbonne", photo=PNG_1PX, etat="Pleine", nom="Mango", ajout="2025-03-04T00:00:00.000Z")
    avant = _total()

    r = _fusionner(c, ho)
    assert r.status_code == 201, r.text
    assert r.json()["resume"]["utilisateurs"] == 1 and r.json()["resume"]["codes"] == [AB]
    assert _total() == avant  # aucune ligne ni aucun exemplaire perdu
    (ligne,) = _lignes(A)
    assert (ligne["ean"], ligne["nb"], ligne["notes"], ligne["photo"], ligne["etat"], ligne["nom"], ligne["ajout"]) == (
        GA, 2, "trouvée à Lisbonne", PNG_1PX, "Pleine", "Mango", "2025-03-04T00:00:00.000Z")
    assert _wiki(AB) is None and _wiki(GA)["nom"] == "Mango Loco"
    with ix.base() as cx:
        assert cx.execute("SELECT fiche FROM wiki_codes WHERE ean = %s", (AB,)).fetchone()["fiche"] == GA


def test_scan_du_code_de_b_apres_fusion_trouve_la_fiche_a(f):
    c, codes, ho = f
    ha = connecter(c, codes, A)
    _fiche(GA, nom="Mango Loco")
    _fiche(AB, nom="Mango Bis")
    assert _fusionner(c, ho).status_code == 201
    assert c.get(f"/api/wiki/code/{AB}", headers=ha).json()["fiche"]["ean"] == GA
    # Ajout depuis le scan du code de B : la canette rejoint A, une seule ligne.
    r = c.put("/api/cans?nouvelle=1", json={"ean": AB, "nom": "x", "nb": 1}, headers=ha)
    assert r.status_code == 200 and r.json()["ean"] == GA
    assert c.put("/api/cans?nouvelle=1", json={"ean": AB, "nom": "x", "nb": 1}, headers=ha).status_code == 409
    assert [x["ean"] for x in _lignes(A)] == [GA]
    # Le code de B ne peut plus devenir une fiche ni le code d'une autre.
    assert c.post("/api/wiki/propositions", json={"nom": "Autre", "ean": AB, "confirmer_doublon": True},
                  headers=ha).status_code == 409


def test_membre_avec_a_et_b_une_seule_ligne_nb_additionnes_notes_et_photo_gardees(f):
    c, codes, ho = f
    connecter(c, codes, A), connecter(c, codes, B), connecter(c, codes, C)
    _fiche(GA, nom="Mango")
    _fiche(AB, nom="Mango B")
    # A : photo sur A, notes différentes, état seulement sur A.
    _ligne(A, GA, nb=2, notes="canette de A", photo=PNG_1PX, etat="Pleine", ajout="2025-05-01T00:00:00.000Z")
    _ligne(A, AB, nb=3, notes="canette de B", photo=PNG_2, etat="Vide", ajout="2025-01-01T00:00:00.000Z")
    # B : ni photo ni état sur A → ceux de B ; mêmes notes des deux côtés → une seule fois.
    _ligne(B, GA, nb=1, notes="même note")
    _ligne(B, AB, nb=1, notes="même note", photo=PNG_2, etat="Cabossée")
    # C : notes seulement sur B.
    _ligne(C, GA, nb=1)
    _ligne(C, AB, nb=4, notes="seulement B")
    avant = _total()

    apercu = _apercu(c, ho).json()
    assert apercu["utilisateurs"] == 3 and len(apercu["conflits"]) == 3
    assert {x["nb_apres"] for x in apercu["conflits"]} == {5, 2}
    r = _fusionner(c, ho).json()["resume"]
    assert (r["lignes_avant"], r["lignes_apres"], r["exemplaires"]) == (6, 3, 12)

    assert _total() == (avant[0] - 3, avant[1])  # 3 lignes en moins, autant d'exemplaires
    la, lb, lc = _lignes(A)[0], _lignes(B)[0], _lignes(C)[0]
    assert (la["ean"], la["nb"], la["notes"], la["photo"], la["etat"], la["ajout"]) == (
        GA, 5, "canette de A\n\ncanette de B", PNG_1PX, "Pleine", "2025-01-01T00:00:00.000Z")
    assert (lb["nb"], lb["notes"], lb["photo"], lb["etat"]) == (2, "même note", PNG_2, "Cabossée")
    assert (lc["nb"], lc["notes"]) == (5, "seulement B")


def test_deux_membres_chacun_garde_sa_ligne(f):
    c, codes, ho = f
    connecter(c, codes, A), connecter(c, codes, B)
    _fiche(GA, nom="Mango")
    _fiche(AB, nom="Mango B")
    _ligne(A, GA, nb=2, notes="a")
    _ligne(B, AB, nb=3, notes="b")
    avant = _total()
    r = _fusionner(c, ho).json()["resume"]
    assert r["utilisateurs"] == 1 and r["conflits"] == []  # seul B est touché
    assert _total() == avant
    assert [(x["email"], x["ean"], x["nb"], x["notes"]) for x in _lignes()] == [(A, GA, 2, "a"), (B, GA, 3, "b")]


def test_champs_vides_de_a_completes_par_b_rien_d_ecrase(f):
    c, codes, ho = f
    _fiche(GA, nom="Mango Loco", flavor="", categorie="", region="", description="", variante="", status="")
    _fiche(AB, nom="Autre nom", flavor="Mangue", categorie="Juiced", region="Europe", description="Desc B",
           variante="Standard", status="Active", volume="500 ml", photo=PNG_1PX)
    r = _fusionner(c, ho).json()
    assert r["resume"]["champs_completes"] == ["categorie", "description", "flavor", "photo", "region", "status",
                                               "variante", "volume"]
    a = _wiki(GA)
    assert (a["nom"], a["flavor"], a["categorie"], a["region"], a["description"], a["variante"], a["status"],
            a["volume"], a["photo"]) == ("Mango Loco", "Mangue", "Juiced", "Europe", "Desc B", "Standard", "Active",
                                         "500 ml", PNG_1PX)
    assert r["fiche"]["photo"] is not None


def test_photo_de_a_gardee_si_elle_existe(f):
    c, codes, ho = f
    _fiche(GA, nom="Mango", photo=PNG_1PX, flavor="Mangue")
    _fiche(AB, nom="Mango B", photo=PNG_2, flavor="Autre")
    assert _fusionner(c, ho).json()["resume"]["champs_completes"] == []
    assert _wiki(GA)["photo"] == PNG_1PX and _wiki(GA)["flavor"] == "Mangue"


def test_codes_secondaires_et_redirections_de_b_passent_sur_a(f):
    c, codes, ho = f
    ha = connecter(c, codes, A)
    _fiche(GA, nom="Mango")
    _fiche(AB, nom="Mango B")
    with ix.base() as cx:
        cx.execute("INSERT INTO wiki_codes (ean, fiche, ajout) VALUES (%s, %s, 'x'), (%s, %s, 'y')", (SEC_B, AB, SEC_A, GA))
        cx.execute("INSERT INTO wiki_exclus (ean, exclu, vers) VALUES (%s, 'z', %s)", (ANCIEN_B, AB))
    _ligne(A, SEC_B, nb=2)  # ligne rangée sous le code secondaire de B
    r = _fusionner(c, ho).json()["resume"]
    assert r["codes"] == [AB, SEC_B] and r["redirections"] == [ANCIEN_B]
    with ix.base() as cx:
        assert {x["ean"]: x["fiche"] for x in cx.execute("SELECT ean, fiche FROM wiki_codes WHERE fiche = %s", (GA,))} == {
            AB: GA, SEC_B: GA, SEC_A: GA}
        assert cx.execute("SELECT vers FROM wiki_exclus WHERE ean = %s", (ANCIEN_B,)).fetchone()["vers"] == GA
    assert [(x["ean"], x["nb"]) for x in _lignes(A)] == [(GA, 2)]
    for code in (AB, SEC_B):
        assert c.get(f"/api/wiki/code/{code}", headers=ha).json()["fiche"]["ean"] == GA


def test_ligne_sous_ancien_code_redirige_vers_b_rejoint_a(f):
    c, codes, ho = f
    connecter(c, codes, A)
    _fiche(GA, nom="Mango")
    _fiche(AB, nom="Mango B")
    with ix.base() as cx:
        cx.execute("INSERT INTO wiki_exclus (ean, exclu, vers) VALUES (%s, 'z', %s)", (ANCIEN_B, AB))
    _ligne(A, ANCIEN_B, nb=2, notes="vieux code")
    _ligne(A, GA, nb=1)
    assert _fusionner(c, ho).status_code == 201
    assert [(x["ean"], x["nb"], x["notes"]) for x in _lignes(A)] == [(GA, 3, "vieux code")]


# ------------------------------------------------------------------------------------------------ échanges, recherches

def _en_relation(c, codes, fiche=AB):
    """A a la canette « fiche » en double, B la cherche ; renvoie (ha, hb, id de la mise en relation)."""
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    _ligne(A, fiche, nb=2)
    assert c.post(f"/api/wiki/{fiche}/recherche", headers=hb).status_code == 200
    (n,) = _echanges(c, hb)["notifications"]
    return ha, hb, n["id"]


def test_echanges_en_cours_et_historiques_rattaches_a_a(f):
    c, codes, ho = f
    _fiche(GA, nom="Mango")
    _fiche(AB, nom="Mango B")
    ha, hb, eid = _en_relation(c, codes)
    c.post(f"/api/echanges/{eid}/accepter", headers=hb)
    c.post(f"/api/echanges/{eid}/accepter", headers=ha)  # conversation ouverte
    assert c.post(f"/api/echanges/{eid}/messages", json={"texte": "Salut"}, headers=hb).status_code == 200
    apercu = _apercu(c, ho).json()
    assert (apercu["echanges"], apercu["echanges_en_cours"], apercu["bloquants"]) == (1, 1, [])

    r = _fusionner(c, ho).json()["resume"]
    assert r["echanges"] == 1 and r["recherches"] == 1
    (conv,) = _echanges(c, hb)["conversations"]
    assert (conv["id"], conv["fiche"]["ean"], conv["fiche"]["nom"], conv["statut"]) == (eid, GA, "Mango", "acceptee")
    assert [m["texte"] for m in c.get(f"/api/echanges/{eid}/messages", headers=ha).json()["messages"]] == ["Salut"]
    # L'échange se termine normalement sur A : -1 chez A, +1 chez B, sous le code de A.
    c.post(f"/api/echanges/{eid}/valider", headers=ha)
    assert c.post(f"/api/echanges/{eid}/valider", headers=hb).json()["statut"] == "terminee"
    assert [(x["email"], x["ean"], x["nb"]) for x in _lignes()] == [(A, GA, 1), (B, GA, 1)]


def test_meme_paire_sur_a_et_b_la_mise_en_relation_vide_est_retiree(f):
    c, codes, ho = f
    _fiche(GA, nom="Mango")
    _fiche(AB, nom="Mango B")
    ha, hb, e_b = _en_relation(c, codes, AB)
    _ligne(A, GA, nb=2)
    c.delete(f"/api/cans/{GA}", headers=hb)
    assert c.post(f"/api/wiki/{GA}/recherche", headers=hb).status_code == 200
    _echanges(c, hb)  # repère la paire sur A
    with ix.base() as cx:
        e_a = cx.execute("SELECT id FROM echanges WHERE fiche = %s", (GA,)).fetchone()["id"]
    assert _apercu(c, ho).json()["echanges_retires"] == [e_b]
    r = _fusionner(c, ho)
    assert r.status_code == 201 and r.json()["resume"]["echanges_retires"] == [e_b]
    with ix.base() as cx:
        assert [x["id"] for x in cx.execute("SELECT id FROM echanges WHERE fiche = %s", (GA,))] == [e_a]
        # B cherchait A et B : une seule recherche reste, sur A.
        assert cx.execute("SELECT COUNT(*) n FROM recherches r JOIN users u ON u.id = r.user_id WHERE u.email = %s",
                          (B,)).fetchone()["n"] == 1


def test_meme_paire_avec_deux_conversations_la_fusion_est_refusee_sans_rien_changer(f):
    c, codes, ho = f
    _fiche(GA, nom="Mango")
    _fiche(AB, nom="Mango B")
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    for fiche in (AB, GA):
        _ligne(A, fiche, nb=2)
        assert c.post(f"/api/wiki/{fiche}/recherche", headers=hb).status_code == 200
        _echanges(c, hb)
        with ix.base() as cx:
            eid = cx.execute("SELECT id FROM echanges WHERE fiche = %s", (fiche,)).fetchone()["id"]
        c.post(f"/api/echanges/{eid}/accepter", headers=hb)
        c.post(f"/api/echanges/{eid}/accepter", headers=ha)
        assert c.post(f"/api/echanges/{eid}/messages", json={"texte": f"sur {fiche}"}, headers=hb).status_code == 200
    avant = _etat()
    assert len(_apercu(c, ho).json()["bloquants"]) == 1
    r = _fusionner(c, ho)
    assert r.status_code == 409 and "deux conversations" in r.json()["detail"]
    assert _etat() == avant


def test_recherches_signalements_et_moderations_rattaches_a_a(f):
    c, codes, ho = f
    ha, hb, hc = connecter(c, codes, A), connecter(c, codes, B), connecter(c, codes, C)
    _fiche(GA, nom="Mango")
    _fiche(AB, nom="Mango B", moderation="en_attente", source="proposition")
    c.post(f"/api/wiki/{AB}/recherche", headers=ha)  # A ne cherche que B → déplacée sur A
    c.post(f"/api/wiki/{AB}/recherche", headers=hb)  # B cherche A et B → doublon retiré
    c.post(f"/api/wiki/{GA}/recherche", headers=hb)
    _ligne(C, GA, nb=1)
    c.post(f"/api/wiki/{AB}/recherche", headers=hc)  # C possède A → sa recherche de B est « trouvée »
    assert c.post(f"/api/wiki/{AB}/signalement", json={"motif": "doublon de Mango"}, headers=ha).status_code == 201
    c.post(f"/api/wiki/{AB}/moderation", json={"decision": "acceptee", "motif": "ok"}, headers=ho)

    r = _fusionner(c, ho).json()
    assert (r["resume"]["recherches"], r["resume"]["recherches_retirees"], r["resume"]["signalements"],
            r["resume"]["moderations"]) == (1, 2, 1, 1)
    assert [s["motif"] for s in r["fiche"]["signalements"]] == ["doublon de Mango"]
    assert [m["motif"] for m in r["fiche"]["moderations"]] == ["ok"]
    with ix.base() as cx:
        restantes = cx.execute("SELECT u.email, r.fiche FROM recherches r JOIN users u ON u.id = r.user_id "
                               "WHERE u.email LIKE 'test-%%' ORDER BY u.email").fetchall()
    assert [(x["email"], x["fiche"]) for x in restantes] == [(A, GA), (B, GA)]
    assert c.get(f"/api/wiki/code/{GA}", headers=ha).json()["fiche"]["je_cherche"] is True


def test_credit_du_pionnier_de_b_conserve(f):
    """Aucun auteur n'est stocké (migration 11) : le premier membre à avoir eu B garde sa canette, sa date d'ajout
    (la plus ancienne gagne s'il avait aussi A) ; la provenance anonyme de B reste dans le journal."""
    c, codes, ho = f
    connecter(c, codes, A), connecter(c, codes, B)
    _fiche(GA, nom="Mango", cree="2026-03-01T00:00:00.000Z")
    _fiche(AB, nom="Mango B", source="proposition", cree="2025-01-01T00:00:00.000Z")
    _ligne(A, AB, ajout="2025-01-01T00:00:00.000Z")  # pionnier de B
    _ligne(A, GA, ajout="2026-03-02T00:00:00.000Z")
    _ligne(B, AB, ajout="2025-06-01T00:00:00.000Z")
    fid = _fusionner(c, ho).json()["id"]
    assert [(x["email"], x["ajout"]) for x in _lignes()] == [(A, "2025-01-01T00:00:00.000Z"), (B, "2025-06-01T00:00:00.000Z")]
    with ix.base() as cx:
        b = cx.execute("SELECT instantane -> 'b' AS b FROM wiki_fusions WHERE id = %s", (fid,)).fetchone()["b"]
    assert (b["source"], b["cree"]) == ("proposition", "2025-01-01T00:00:00.000Z")
    (j,) = c.get("/api/admin/fusions", headers=ho).json()
    assert (j["id"], j["gardee"], j["absorbee"], j["nom_absorbee"], j["nom_gardee"], j["annulee"]) == (
        fid, GA, AB, "Mango B", "Mango", None)


# ------------------------------------------------------------------------------------------------ refus

def test_refus(f):
    c, codes, ho = f
    ha = connecter(c, codes, A)
    _fiche(GA, nom="Mango")
    _fiche(AB, nom="Mango B")
    assert _fusionner(c, ho, GA, GA).status_code == 422
    assert _apercu(c, ho, GA, GA).status_code == 422
    assert _fusionner(c, ho, GA, "2000000000999").status_code == 404
    assert _fusionner(c, ho, "2000000000999", AB).status_code == 404
    # Non-propriétaire : 403 partout ; sans session : 401.
    assert _fusionner(c, ha).status_code == 403
    assert _apercu(c, ha).status_code == 403
    assert c.get("/api/admin/fusions", headers=ha).status_code == 403
    assert _annuler(c, ha, 1).status_code == 403
    assert c.post("/api/admin/fusions", json={"gardee": GA, "absorbee": AB}).status_code == 401
    assert _wiki(AB) is not None
    fid = _fusionner(c, ho).json()["id"]
    r = _fusionner(c, ho)  # déjà fusionnée
    assert r.status_code == 409 and f"fusion n° {fid}" in r.json()["detail"]
    assert _annuler(c, ho, 999_999).status_code == 404


def test_apercu_n_ecrit_rien(f):
    c, codes, ho = f
    connecter(c, codes, A)
    _fiche(GA, nom="Mango")
    _fiche(AB, nom="Mango B", flavor="Mangue", photo=PNG_1PX)
    _ligne(A, GA, nb=1)
    _ligne(A, AB, nb=2)
    avant = _etat()
    r = _apercu(c, ho).json()
    assert (r["gardee"]["ean"], r["absorbee"]["ean"], r["utilisateurs"], r["champs_completes"]) == (
        GA, AB, 1, ["flavor", "photo"])
    assert _etat() == avant
    with ix.base() as cx:
        assert cx.execute("SELECT COUNT(*) n FROM wiki_fusions").fetchone()["n"] == 0


# ------------------------------------------------------------------------------------------------ annulation

def _scenario_complet(c, codes):
    """Tout ce qu'une fusion déplace : lignes A+B, codes, redirection, échange en cours, recherches, signalement."""
    _fiche(GA, nom="Mango", maj="2026-04-01T00:00:00.000Z")
    _fiche(AB, nom="Mango B", flavor="Mangue", photo=PNG_2, description="desc", source="proposition")
    with ix.base() as cx:
        cx.execute("INSERT INTO wiki_codes (ean, fiche, ajout) VALUES (%s, %s, 'x')", (SEC_B, AB))
        cx.execute("INSERT INTO wiki_exclus (ean, exclu, vers) VALUES (%s, 'z', %s)", (ANCIEN_B, AB))
    ha, hb, eid = _en_relation(c, codes, AB)
    hc = connecter(c, codes, C)
    _ligne(C, GA, nb=1, notes="c-a")
    _ligne(C, SEC_B, nb=2, notes="c-b", photo=PNG_1PX)
    c.post(f"/api/wiki/{GA}/recherche", headers=hb)  # B cherche A et B
    c.post(f"/api/wiki/{AB}/signalement", json={"motif": "doublon"}, headers=hc)
    return ha, hb, hc, eid


def test_annulation_exacte(f):
    c, codes, ho = f
    _scenario_complet(c, codes)
    avant = _etat()
    lignes_avant = _total()
    r = _fusionner(c, ho)
    assert r.status_code == 201
    assert _total()[1] == lignes_avant[1]
    assert _etat() != avant
    a = _annuler(c, ho, r.json()["id"])
    assert a.status_code == 200, a.text
    assert _etat() == avant  # chaque ligne de chaque table, à l'identique
    assert _total() == lignes_avant
    (j,) = c.get("/api/admin/fusions", headers=ho).json()
    assert j["annulee"] is not None
    assert _annuler(c, ho, j["id"]).status_code == 409  # déjà annulée
    # La même fusion peut être refaite ensuite.
    assert _fusionner(c, ho).status_code == 201


def test_annulation_refusee_si_une_canette_a_change(f):
    c, codes, ho = f
    ha, hb, hc, _ = _scenario_complet(c, codes)
    fid = _fusionner(c, ho).json()["id"]
    assert c.patch(f"/api/cans/{GA}/nb", json={"delta": 1}, headers=hc).status_code == 200
    apres = _etat()
    r = _annuler(c, ho, fid)
    assert r.status_code == 409 and "membre n°" in r.json()["detail"]
    assert _etat() == apres  # rien n'a bougé


def test_annulation_refusee_si_la_fiche_a_a_ete_modifiee_ou_refusionnee(f):
    c, codes, ho = f
    _scenario_complet(c, codes)
    fid = _fusionner(c, ho).json()["id"]
    r = c.put(f"/api/wiki/{GA}", json={"nom": "Mango Loco", "flavor": "Mangue"}, headers=ho)
    assert r.status_code == 200
    r = _annuler(c, ho, fid)
    assert r.status_code == 409 and "modifiée depuis la fusion" in r.json()["detail"]

    _fiche(AC, nom="Troisième")
    fid2 = _fusionner(c, ho, AC, GA).json()["id"]  # A absorbée à son tour
    r = _annuler(c, ho, fid)
    assert r.status_code == 409 and f"fusion n° {fid2}" in r.json()["detail"]
    assert _annuler(c, ho, fid2).status_code == 200  # la plus récente s'annule


def test_annulation_refusee_si_un_code_a_ete_retire(f):
    c, codes, ho = f
    _fiche(GA, nom="Mango")
    _fiche(AB, nom="Mango B")
    fid = _fusionner(c, ho).json()["id"]
    assert c.delete(f"/api/wiki/{GA}/code-barres/{AB}", headers=ho).status_code == 200
    r = _annuler(c, ho, fid)
    assert r.status_code == 409 and "code(s) retiré(s)" in r.json()["detail"]


def test_annulation_apres_effacement_d_un_compte(f):
    c, codes, ho = f
    ha = connecter(c, codes, A)
    connecter(c, codes, B)
    _fiche(GA, nom="Mango")
    _fiche(AB, nom="Mango B")
    _ligne(A, AB, nb=2)
    _ligne(B, AB, nb=1, notes="b")
    fid = _fusionner(c, ho).json()["id"]
    assert c.request("DELETE", "/api/auth/compte", json={"confirmation": A}, headers=ha).status_code == 200
    with ix.base() as cx:
        cx.execute("DELETE FROM users WHERE email = %s", (A,))  # effacement définitif
    assert _annuler(c, ho, fid).status_code == 200
    assert [(x["email"], x["ean"], x["nb"], x["notes"]) for x in _lignes()] == [(B, AB, 1, "b")]


# ------------------------------------------------------------------------------------------------ concurrence

def _ensemble(c, appels):
    depart, reponses = threading.Barrier(len(appels)), [None] * len(appels)

    def lancer(i, corps, h):
        depart.wait()
        reponses[i] = c.post("/api/admin/fusions", json=corps, headers=h)

    fils = [threading.Thread(target=lancer, args=(i, corps, h)) for i, (corps, h) in enumerate(appels)]
    for fil in fils:
        fil.start()
    for fil in fils:
        fil.join()
    return reponses


def test_deux_fusions_simultanees_de_la_meme_fiche(f):
    c, codes, ho = f
    connecter(c, codes, A)
    _fiche(GA, nom="Mango")
    _fiche(AB, nom="Mango B")
    _fiche(AC, nom="Mango C")
    _ligne(A, GA, nb=1)
    _ligne(A, AB, nb=2)
    _ligne(A, AC, nb=4)
    avant = _total()
    # B absorbée à la fois par A et par C : une seule fusion passe, l'autre est refusée proprement.
    r = _ensemble(c, [({"gardee": GA, "absorbee": AB}, ho), ({"gardee": AC, "absorbee": AB}, ho)])
    assert sorted(x.status_code for x in r) == [201, 409]
    assert _total()[1] == avant[1]
    # Fusions croisées A←C et C←A : l'une passe, l'autre ne trouve plus sa fiche.
    r = _ensemble(c, [({"gardee": GA, "absorbee": AC}, ho), ({"gardee": AC, "absorbee": GA}, ho)])
    assert sorted(x.status_code for x in r)[0] == 201 and sorted(x.status_code for x in r)[1] in (404, 409)
    assert _total() == (1, avant[1])
    with ix.base() as cx:
        assert cx.execute("SELECT COUNT(*) n FROM wiki_fusions").fetchone()["n"] == 2


def test_likes_et_notifications_de_la_communaute_suivent_la_ligne_puis_reviennent_a_l_annulation(f):
    """Un J'aime ou une notification désigne la ligne de collection de l'auteur par son code : la fusion le remet sous
    le code de A (sans doublon), l'annulation le rend à son code d'origine."""
    c, codes, ho = f
    connecter(c, codes, A)
    connecter(c, codes, B)
    _fiche(GA, nom="Mango Loco")
    _fiche(AB, nom="Mango Loco (doublon)")
    _ligne(A, AB, nb=1, photo=PNG_1PX)
    with ix.base() as cx:
        a = cx.execute("SELECT id FROM users WHERE email = %s", (A,)).fetchone()["id"]
        b = cx.execute("SELECT id FROM users WHERE email = %s", (B,)).fetchone()["id"]
        cx.execute("INSERT INTO communaute_likes (user_id, auteur_id, ean, cree) VALUES (%s, %s, %s, 'x')", (b, a, AB))
        cx.execute("INSERT INTO notifications_communaute (destinataire_id, acteur_id, acteur_pseudo, type, ean, cree) "
                   "VALUES (%s, %s, 'B', 'like', %s, 'x')", (a, b, AB))

    r = _fusionner(c, ho)
    assert r.status_code == 201, r.text
    with ix.base() as cx:
        assert [x["ean"] for x in cx.execute("SELECT ean FROM communaute_likes WHERE auteur_id = %s", (a,))] == [GA]
        assert [x["ean"] for x in cx.execute("SELECT ean FROM notifications_communaute WHERE destinataire_id = %s", (a,))] == [GA]

    assert _annuler(c, ho, r.json()["id"]).status_code in (200, 201)
    with ix.base() as cx:
        assert [x["ean"] for x in cx.execute("SELECT ean FROM communaute_likes WHERE auteur_id = %s", (a,))] == [AB]
        assert [x["ean"] for x in cx.execute("SELECT ean FROM notifications_communaute WHERE destinataire_id = %s", (a,))] == [AB]
    with ix.base() as cx:
        cx.execute("DELETE FROM communaute_likes WHERE auteur_id = %s", (a,))
        cx.execute("DELETE FROM notifications_communaute WHERE destinataire_id = %s", (a,))


# ------------------------------------------------------------------------------------------------ inventaire

def test_inventaire_des_tables_a_jour():
    """Toute colonne qui pourrait désigner une fiche ou un code (fiche, ean, vers) est traitée par api/_sm/fusion.py :
    une nouvelle table de ce genre fait échouer ce test, pour que la fusion soit revue."""
    with ix.base() as cx:
        colonnes = {(r["table_name"], r["column_name"]) for r in cx.execute(
            "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' "
            "AND column_name IN ('fiche', 'ean', 'vers', 'gardee', 'absorbee')")}
    traitees = {("wiki", "ean"), ("wiki_codes", "ean"), ("wiki_codes", "fiche"), ("wiki_exclus", "ean"),
                ("wiki_exclus", "vers"), ("wiki_signalements", "fiche"), ("wiki_moderations", "fiche"),
                ("recherches", "fiche"), ("echanges", "fiche"), ("collection", "ean"), ("wiki_fusions", "gardee"),
                ("wiki_fusions", "absorbee"),
                # Communauté : désignent la ligne de collection de l'auteur ; suivent la ligne dans fusionner().
                ("communaute_likes", "ean"), ("notifications_communaute", "ean"),
                # Sans lien avec le Wiki : table historique (une seule collection) et copie figée de la migration 14.
                ("canettes", "ean"), ("sauvegarde_migration_14", "ean")}
    assert colonnes == traitees


def test_migration_26_retour_arriere_puis_reapplication():
    """Retour arrière documenté (migrations.py) : DROP TABLE + version retirée ; la migration se réapplique ensuite."""
    with ix.connecter() as cx:
        with cx.transaction():
            cx.execute("DROP TABLE IF EXISTS wiki_fusions")
            cx.execute("DELETE FROM schema_migrations WHERE version = 26")
        assert cx.execute("SELECT to_regclass('wiki_fusions') AS t").fetchone()["t"] is None
        with cx.transaction():
            assert ix.appliquer_migrations(cx) == [26]
        assert cx.execute("SELECT to_regclass('wiki_fusions') AS t").fetchone()["t"] == "wiki_fusions"
        with cx.transaction():
            assert ix.appliquer_migrations(cx) == []  # idempotente
