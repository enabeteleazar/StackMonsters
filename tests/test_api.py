import json
import sys
import threading

import pytest
from fastapi.testclient import TestClient

import api.index as ix

A, B = "test-a@example.com", "test-b@example.com"
IP_A, IP_B = "198.51.100.10", "203.0.113.11"


@pytest.fixture()
def env(monkeypatch):
    codes = {}
    monkeypatch.setattr(ix, "envoyer_code", lambda email, code: codes.__setitem__(email, code))
    with ix.base() as cx:
        cx.execute("DELETE FROM users WHERE email LIKE 'test-%@example.com'")
        cx.execute("DELETE FROM codes WHERE email LIKE 'test-%@example.com'")
        cx.execute(
            "DELETE FROM connexions_uniques WHERE ip_hash = ANY(%s)",
            ([ix._empreinte_ip(IP_A), ix._empreinte_ip(IP_B)],),
        )
        cx.execute("DELETE FROM wiki WHERE ean LIKE '200000000%' OR ean LIKE 'LOCAL-%' OR ean LIKE 'TEST-%'")
        cx.execute("DELETE FROM limites_ip")  # base de test uniquement (voir conftest.py)
        cx.execute("DELETE FROM adresses_bloquees")  # BUG-02 : base de test uniquement
        cx.execute("DELETE FROM annonces")  # base de test uniquement
        cx.execute("DELETE FROM abonnements_push")
        cx.execute("DELETE FROM wiki_exclus WHERE ean LIKE '200000000%' OR ean LIKE 'TEST-%'")
    yield TestClient(ix.app), codes
    with ix.base() as cx:
        cx.execute("DELETE FROM users WHERE email LIKE 'test-%@example.com'")
        cx.execute("DELETE FROM codes WHERE email LIKE 'test-%@example.com'")
        cx.execute(
            "DELETE FROM connexions_uniques WHERE ip_hash = ANY(%s)",
            ([ix._empreinte_ip(IP_A), ix._empreinte_ip(IP_B)],),
        )
        cx.execute("DELETE FROM wiki WHERE ean LIKE '200000000%'")


def connecter(client, codes, email, ip=None):
    assert client.post("/api/auth/demande", json={"email": email}).status_code == 200
    headers = {"X-Forwarded-For": ip} if ip else {}
    r = client.post("/api/auth/verification", json={"email": email, "code": codes[email]}, headers=headers)
    assert r.status_code == 200
    return {"Authorization": f"Bearer {r.json()['token']}"}


def canette(ean="2000000000015", **kw):
    return {"ean": ean, "nom": "Mango", "nb": 1, "ajout": "2026-01-01T00:00:00.000Z", **kw}


def test_sans_session_tout_est_refuse(env):
    c, _ = env
    assert c.get("/api/cans").status_code == 401
    assert c.get("/api/cans", headers={"Authorization": "Bearer faux"}).status_code == 401
    assert c.put("/api/cans", json=canette()).status_code == 401


def test_connexion_et_collection(env):
    c, codes = env
    h = connecter(c, codes, A)
    moi = c.get("/api/auth/moi", headers=h).json()
    assert moi.pop("nom_public").startswith("Collectionneur ")  # pseudonyme neutre généré à l'inscription
    assert moi == {
        "email": A, "partage_doubles": True, "partage_photos": True, "suppression_prevue_le": None,
        "proprietaire": False, "version": ix.VERSION, "references": 0,
    }
    assert c.put("/api/cans", json=canette(), headers=h).status_code == 200
    assert c.get("/api/auth/moi", headers=h).json()["references"] == 1  # P-F-02 : même nombre que /health
    assert [x["ean"] for x in c.get("/api/cans", headers=h).json()] == ["2000000000015"]
    assert c.patch("/api/cans/2000000000015/nb", json={"delta": 2}, headers=h).json()["nb"] == 3


def test_ajout_canette_enregistre_les_champs_descriptifs_wiki(env):
    c, codes = env
    h = connecter(c, codes, A)
    champs = {
        "categorie": "Monster Ultra", "flavor": "Mango", "status": "Active", "region": "Global",
        "etat": "Pleine", "nb": 2, "notes": "Collection spéciale",
    }

    r = c.put("/api/cans", json=canette(**champs), headers=h)
    assert r.status_code == 200
    assert {cle: r.json()[cle] for cle in champs} == champs
    assert {cle: fiche(c, h, "2000000000015")[cle] for cle in ("categorie", "flavor", "status", "region")} == {
        "categorie": "Monster Ultra", "flavor": "Mango", "status": "Active", "region": "Global",
    }

    c.put("/api/cans", json=canette(categorie="Juiced/Punch Monster", flavor="Autre", status="Stop"), headers=h)
    assert {cle: fiche(c, h, "2000000000015")[cle] for cle in ("categorie", "flavor", "status", "region")} == {
        "categorie": "Monster Ultra", "flavor": "Mango", "status": "Active", "region": "Global",
    }
    assert c.put("/api/cans", json=canette(status="Discontinued"), headers=h).status_code == 422


def test_chaque_utilisateur_ne_voit_que_sa_collection(env):
    c, codes = env
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    c.put("/api/cans", json=canette(nom="de A"), headers=ha)
    assert c.get("/api/cans", headers=hb).json() == []
    assert c.get("/api/cans/2000000000015", headers=hb).status_code == 404
    assert c.delete("/api/cans/2000000000015", headers=hb).status_code == 404
    c.put("/api/cans", json=canette(nom="de B"), headers=hb)  # même EAN, autre propriétaire
    assert c.get("/api/cans/2000000000015", headers=ha).json()["nom"] == "De A"


def test_reponses_privees_jamais_partagees_entre_jetons(env):
    """#38 : la liste (et toute réponse de l'API) n'est ni gardée en cache partagé ni réutilisable pour un autre jeton."""
    c, codes = env
    ha = connecter(c, codes, A)
    c.put("/api/cans", json=canette(), headers=ha)
    for r in (c.get("/api/cans", headers=ha), c.get("/api/echanges", headers=ha), c.get("/api/auth/moi", headers=ha),
              c.get("/api/cans")):
        assert r.headers["cache-control"] == "private, no-store", r.request.url
        assert "Authorization" in [v.strip() for v in r.headers["vary"].split(",")], r.request.url
    # Une route qui fixe sa propre politique la garde (photo : cache privé d'un jour, toujours lié au jeton).
    c.put("/api/cans", json=canette(photo=PNG_1PX), headers=ha)
    photo = c.get("/api/cans/2000000000015/photo", headers=ha)
    assert photo.headers["cache-control"] == "private, max-age=86400" and photo.headers["vary"] == "Authorization"


def test_email_insensible_a_la_casse(env):
    c, codes = env
    c.post("/api/auth/demande", json={"email": " Test-A@Example.com "})
    r = c.post("/api/auth/verification", json={"email": A, "code": codes[A]})
    assert r.status_code == 200 and r.json()["email"] == A


def test_mauvais_code_et_limite_d_essais(env):
    c, codes = env
    c.post("/api/auth/demande", json={"email": A})
    faux = "000000" if codes[A] != "000000" else "111111"
    for _ in range(5):
        assert c.post("/api/auth/verification", json={"email": A, "code": faux}).status_code == 401
    # après 5 échecs, même le bon code est refusé
    assert c.post("/api/auth/verification", json={"email": A, "code": codes[A]}).status_code == 401


def test_essais_simultanes_ne_depassent_pas_la_limite(env):
    c, codes = env
    c.post("/api/auth/demande", json={"email": A})
    faux = "000000" if codes[A] != "000000" else "111111"
    depart = threading.Barrier(30)

    def essayer():
        depart.wait()
        c.post("/api/auth/verification", json={"email": A, "code": faux})

    fils = [threading.Thread(target=essayer) for _ in range(30)]
    for fil in fils:
        fil.start()
    for fil in fils:
        fil.join()

    with ix.base() as cx:
        essais = cx.execute("SELECT essais FROM codes WHERE email = %s", (A,)).fetchone()["essais"]
    assert essais == ix.ESSAIS_MAX
    assert c.post("/api/auth/verification", json={"email": A, "code": codes[A]}).status_code == 401


def test_code_a_usage_unique(env):
    c, codes = env
    connecter(c, codes, A)
    assert c.post("/api/auth/verification", json={"email": A, "code": codes[A]}).status_code == 401


def test_limite_de_demandes_et_adresse_invalide(env):
    c, _ = env
    assert c.post("/api/auth/demande", json={"email": "pas-un-email"}).status_code == 422
    for _ in range(5):
        assert c.post("/api/auth/demande", json={"email": A}).status_code == 200
    assert c.post("/api/auth/demande", json={"email": A}).status_code == 429


def test_limite_de_demandes_tient_sur_une_heure(env, monkeypatch):
    c, _ = env
    debut = ix.time.time()
    horloge = [debut]
    monkeypatch.setattr(ix.time, "time", lambda: horloge[0])

    for _ in range(5):
        assert c.post("/api/auth/demande", json={"email": A}).status_code == 200

    # Les codes ont expiré (10 min), mais ils comptent encore dans la limite horaire.
    horloge[0] = debut + ix.DUREE_CODE + 1
    assert c.post("/api/auth/demande", json={"email": A}).status_code == 429

    horloge[0] = debut + ix.FENETRE_DEMANDES + 1
    assert c.post("/api/auth/demande", json={"email": A}).status_code == 200
    with ix.base() as cx:
        restants = cx.execute("SELECT COUNT(*) AS n FROM codes WHERE email = %s", (A,)).fetchone()["n"]
    assert restants == 1  # les anciens codes sont purgés une fois la fenêtre passée


def test_code_expire_reste_refuse_pendant_la_fenetre_de_limite(env, monkeypatch):
    c, codes = env
    debut = ix.time.time()
    horloge = [debut]
    monkeypatch.setattr(ix.time, "time", lambda: horloge[0])
    c.post("/api/auth/demande", json={"email": A})

    horloge[0] = debut + ix.DUREE_CODE + 1
    assert c.post("/api/auth/verification", json={"email": A, "code": codes[A]}).status_code == 401


def test_les_limites_indiquent_le_delai_avant_de_reessayer(env, monkeypatch):
    c, _ = env
    debut = ix.time.time()
    horloge = [debut]
    monkeypatch.setattr(ix.time, "time", lambda: horloge[0])
    for _ in range(ix.DEMANDES_MAX):
        c.post("/api/auth/demande", json={"email": A})
    horloge[0] = debut + 600
    r = c.post("/api/auth/demande", json={"email": A})
    assert r.status_code == 429 and int(r.headers["retry-after"]) == ix.FENETRE_DEMANDES - 600

    monkeypatch.setattr(ix, "VERIFICATIONS_MAX_IP", 1)
    corps, ip = {"email": B, "code": "000000"}, {"X-Forwarded-For": IP_A}
    c.post("/api/auth/verification", json=corps, headers=ip)
    horloge[0] = debut + 1200
    r = c.post("/api/auth/verification", json=corps, headers=ip)
    assert r.status_code == 429 and int(r.headers["retry-after"]) == ix.FENETRE_DEMANDES - 600
    assert r.json()["detail"] == "trop de tentatives"


def test_limite_de_demandes_par_ip(env):
    c, _ = env
    entetes = {"X-Forwarded-For": IP_A}
    for i in range(ix.DEMANDES_MAX_IP):
        assert c.post("/api/auth/demande", json={"email": f"test-ip-{i}@example.com"}, headers=entetes).status_code == 200
    assert c.post("/api/auth/demande", json={"email": A}, headers=entetes).status_code == 429
    assert c.post("/api/auth/demande", json={"email": A}, headers={"X-Forwarded-For": IP_B}).status_code == 200
    with ix.base() as cx:
        assert IP_A not in str(cx.execute("SELECT * FROM limites_ip").fetchall())


def test_limite_ip_ne_consomme_pas_les_essais_du_compte(env, monkeypatch):
    c, codes = env
    monkeypatch.setattr(ix, "VERIFICATIONS_MAX_IP", 2)
    c.post("/api/auth/demande", json={"email": A})
    faux = "000000" if codes[A] != "000000" else "111111"
    attaquant = {"X-Forwarded-For": IP_A}
    statuts = [c.post("/api/auth/verification", json={"email": A, "code": faux}, headers=attaquant).status_code for _ in range(4)]
    assert statuts == [401, 401, 429, 429]
    r = c.post("/api/auth/verification", json={"email": A, "code": codes[A]}, headers={"X-Forwarded-For": IP_B})
    assert r.status_code == 200


def test_limite_verifications_par_ip_reglable_par_variable(env, monkeypatch):
    """SM_VERIFICATIONS_MAX_IP (confort de test, SM-023) : comme les autres seuils ; absente ou invalide, 60."""
    c, _ = env
    corps = {"email": A, "code": "000000"}
    monkeypatch.delenv("SM_VERIFICATIONS_MAX_IP", raising=False)
    assert ix._seuil("SM_VERIFICATIONS_MAX_IP", ix.VERIFICATIONS_MAX_IP) == 60
    monkeypatch.setenv("SM_VERIFICATIONS_MAX_IP", "pas-un-nombre")
    assert ix._seuil("SM_VERIFICATIONS_MAX_IP", ix.VERIFICATIONS_MAX_IP) == 60
    monkeypatch.setenv("SM_VERIFICATIONS_MAX_IP", "2")
    entetes = {"X-Forwarded-For": "198.51.100.77"}
    assert [c.post("/api/auth/verification", json=corps, headers=entetes).status_code for _ in range(3)] == [401, 401, 429]


def test_limite_ip_repart_apres_la_fenetre(env, monkeypatch):
    c, _ = env
    monkeypatch.setattr(ix, "VERIFICATIONS_MAX_IP", 1)
    debut = ix.time.time()
    horloge = [debut]
    monkeypatch.setattr(ix.time, "time", lambda: horloge[0])
    corps, entetes = {"email": A, "code": "000000"}, {"X-Forwarded-For": "2001:db8::1"}
    assert c.post("/api/auth/verification", json=corps, headers=entetes).status_code == 401
    # Une autre adresse du même /64 partage le compteur.
    assert c.post("/api/auth/verification", json=corps, headers={"X-Forwarded-For": "2001:db8::2"}).status_code == 429
    horloge[0] = debut + ix.FENETRE_DEMANDES + 1
    assert c.post("/api/auth/verification", json=corps, headers=entetes).status_code == 401


def _horloge(monkeypatch):
    horloge = [ix.time.time()]
    monkeypatch.setattr(ix.time, "time", lambda: horloge[0])
    return horloge


def _creer(c, codes, email, ip):
    """Demande puis vérification d'un code depuis une IP ; renvoie la réponse de la vérification."""
    entetes = {"X-Forwarded-For": ip}
    assert c.post("/api/auth/demande", json={"email": email}, headers=entetes).status_code == 200
    return c.post("/api/auth/verification", json={"email": email, "code": codes[email]}, headers=entetes)


def test_limite_de_demandes_par_ip_sur_24_heures(env, monkeypatch):
    c, _ = env
    monkeypatch.setattr(ix, "DEMANDES_MAX_IP_JOUR", 3)
    horloge = _horloge(monkeypatch)
    debut, entetes = horloge[0], {"X-Forwarded-For": IP_A}
    for i in range(3):  # réparties sur plusieurs heures : la limite horaire ne joue pas
        horloge[0] = debut + i * 2 * ix.FENETRE_DEMANDES
        assert c.post("/api/auth/demande", json={"email": f"test-j{i}@example.com"}, headers=entetes).status_code == 200
    horloge[0] = debut + 7 * ix.FENETRE_DEMANDES
    r = c.post("/api/auth/demande", json={"email": A}, headers=entetes)
    assert r.status_code == 429 and int(r.headers["retry-after"]) == ix.FENETRE_JOUR - 7 * ix.FENETRE_DEMANDES
    # La purge horaire ne doit pas effacer le compteur de 24 h.
    assert c.post("/api/auth/demande", json={"email": A}, headers=entetes).status_code == 429
    horloge[0] = debut + ix.FENETRE_JOUR + 1
    assert c.post("/api/auth/demande", json={"email": A}, headers=entetes).status_code == 200


def test_la_demande_ne_revele_pas_si_le_compte_existe(env, monkeypatch):
    c, codes = env
    connecter(c, codes, A)
    monkeypatch.setattr(ix, "DEMANDES_MAX", 1)
    existant, nouveau = (c.post("/api/auth/demande", json={"email": e}) for e in (A, B))
    assert (existant.status_code, existant.json()) == (nouveau.status_code, nouveau.json()) == (200, {"ok": True})
    existant, nouveau = (c.post("/api/auth/demande", json={"email": e}) for e in (A, B))
    assert existant.status_code == nouveau.status_code == 429 and existant.json() == nouveau.json()


def test_creations_de_comptes_limitees_par_ip(env, monkeypatch):
    c, codes = env
    monkeypatch.setattr(ix, "COMPTES_MAX_IP_JOUR", 2)
    for i in range(2):
        assert _creer(c, codes, f"test-c{i}@example.com", IP_A).status_code == 200
    # La demande de code reste acceptée, comme pour toute adresse : rien ne trahit l'absence de compte.
    r = _creer(c, codes, A, IP_A)
    assert r.status_code == 429 and r.json()["detail"] == ix.INSCRIPTIONS_LIMITEES
    assert int(r.headers["retry-after"]) > ix.FENETRE_DEMANDES
    with ix.base() as cx:
        assert not cx.execute("SELECT 1 FROM users WHERE email = %s", (A,)).fetchone()
    # Un compte existant se connecte toujours depuis cette IP…
    assert _creer(c, codes, "test-c0@example.com", IP_A).status_code == 200
    # … et la création réussit depuis une autre IP, avec le même code.
    r = c.post("/api/auth/verification", json={"email": A, "code": codes[A]}, headers={"X-Forwarded-For": IP_B})
    assert r.status_code == 200


def test_creations_de_comptes_limitees_globalement(env, monkeypatch):
    c, codes = env
    monkeypatch.setattr(ix, "COMPTES_MAX_HEURE", 2)
    horloge = _horloge(monkeypatch)
    assert _creer(c, codes, "test-g0@example.com", IP_A).status_code == 200
    assert _creer(c, codes, "test-g1@example.com", IP_B).status_code == 200
    r = _creer(c, codes, A, "192.0.2.50")
    assert r.status_code == 429 and r.json()["detail"] == ix.INSCRIPTIONS_LIMITEES
    assert _creer(c, codes, "test-g0@example.com", "192.0.2.50").status_code == 200  # membres non bloqués
    # Le refus global n'a pas consommé le quota de l'IP ; la variable d'environnement relève le seuil.
    monkeypatch.setenv("SM_COMPTES_MAX_HEURE", "3")
    assert c.post("/api/auth/verification", json={"email": A, "code": codes[A]},
                  headers={"X-Forwarded-For": "192.0.2.50"}).status_code == 200
    monkeypatch.delenv("SM_COMPTES_MAX_HEURE")
    horloge[0] += ix.FENETRE_DEMANDES + 1
    assert _creer(c, codes, B, IP_A).status_code == 200


def test_demandes_de_code_limitees_globalement(env, monkeypatch):
    c, _ = env
    monkeypatch.setattr(ix, "DEMANDES_MAX_HEURE", 3)
    ips = ["192.0.2.1", "192.0.2.2", "192.0.2.3", "192.0.2.4"]
    for i, ip in enumerate(ips[:3]):
        assert c.post("/api/auth/demande", json={"email": f"test-d{i}@example.com"},
                      headers={"X-Forwarded-For": ip}).status_code == 200
    r = c.post("/api/auth/demande", json={"email": A}, headers={"X-Forwarded-For": ips[3]})
    assert r.status_code == 429 and r.json()["detail"] == "trop de tentatives"


def test_seuil_global_invalide_garde_la_valeur_par_defaut(monkeypatch):
    monkeypatch.setenv("SM_COMPTES_MAX_HEURE", "beaucoup")
    assert ix._seuil("SM_COMPTES_MAX_HEURE", 30) == 30
    monkeypatch.setenv("SM_COMPTES_MAX_HEURE", "0")
    assert ix._seuil("SM_COMPTES_MAX_HEURE", 30) == 1


def test_script_de_deblocage(env, monkeypatch):
    sys.path.insert(0, str(ix.Path(__file__).resolve().parent.parent / "scripts"))
    from debloquer import debloquer

    c, codes = env
    monkeypatch.setattr(ix, "COMPTES_MAX_IP_JOUR", 1)
    monkeypatch.setattr(ix, "DEMANDES_MAX", 1)
    assert _creer(c, codes, "test-x@example.com", IP_A).status_code == 200
    assert _creer(c, codes, A, IP_A).status_code == 429
    assert c.post("/api/auth/demande", json={"email": B}).status_code == 200
    assert c.post("/api/auth/demande", json={"email": B}).status_code == 429
    with ix.base() as cx:
        apercu = debloquer(cx, ips=[IP_A], emails=[B])
        assert any("compte (" + IP_A + ") : 1" in ligne for ligne in apercu)
        assert f"codes de connexion de {B} : 1" in apercu
    verifier_a = {"email": A, "code": codes[A]}
    assert c.post("/api/auth/verification", json=verifier_a, headers={"X-Forwarded-For": IP_A}).status_code == 429
    assert c.post("/api/auth/demande", json={"email": B}).status_code == 429  # l'aperçu n'efface rien
    with ix.base() as cx:
        debloquer(cx, ips=[IP_A], emails=[B], appliquer=True)
    assert c.post("/api/auth/verification", json=verifier_a, headers={"X-Forwarded-For": IP_A}).status_code == 200
    assert c.post("/api/auth/demande", json={"email": B}).status_code == 200
    with ix.base() as cx, pytest.raises(ValueError):
        debloquer(cx, ips=["pas-une-ip"])


def test_identifiants_base_refuses_renvoient_503_sans_exposer_url(monkeypatch):
    monkeypatch.setenv("DATABASE_URL", "postgresql://dbuser:placeholder@secret-host/db")

    def connexion_refusee(*_args, **_kwargs):
        raise ix.psycopg.OperationalError(
            "password authentication failed for user 'dbuser' at secret-host"
        )

    monkeypatch.setattr(ix.psycopg, "connect", connexion_refusee)
    response = TestClient(ix.app).post("/api/auth/demande", json={"email": A})

    assert response.status_code == 503
    assert response.json()["detail"] == "Identifiants PostgreSQL refusés. Actualise DATABASE_URL depuis Neon."
    assert "secret-host" not in response.text


def test_echec_envoi_ne_bloque_pas_une_nouvelle_demande(env, monkeypatch):
    c, _ = env

    def echec(_email, _code):
        raise ix.HTTPException(503, "configuration Resend invalide")

    monkeypatch.setattr(ix, "envoyer_code", echec)
    assert c.post("/api/auth/demande", json={"email": A}).status_code == 503
    with ix.base() as cx:
        assert cx.execute("SELECT COUNT(*) AS n FROM codes WHERE email = %s", (A,)).fetchone()["n"] == 0

    monkeypatch.setattr(ix, "envoyer_code", lambda email, code: None)
    assert c.post("/api/auth/demande", json={"email": A}).status_code == 200


def test_refus_resend_indique_une_configuration_a_corriger(monkeypatch):
    monkeypatch.setenv("RESEND_API_KEY", "cle-de-test")

    def refuse(*_args, **_kwargs):
        raise ix.urllib.error.HTTPError("https://api.resend.com/emails", 403, "forbidden", None, None)

    monkeypatch.setattr(ix.urllib.request, "urlopen", refuse)
    with pytest.raises(ix.HTTPException) as erreur:
        ix.envoyer_code(A, "123456")

    assert erreur.value.status_code == 503
    assert "MAIL_FROM" in erreur.value.detail


def test_deconnexion_invalide_la_session(env):
    c, codes = env
    h = connecter(c, codes, A)
    assert c.post("/api/auth/deconnexion", headers=h).status_code == 204
    assert c.get("/api/cans", headers=h).status_code == 401


def test_le_proprietaire_recupere_la_collection_historique(env, monkeypatch):
    c, codes = env
    with ix.base() as cx:
        cx.execute("DELETE FROM canettes WHERE ean = 'TEST-HIST'")
        cx.execute("INSERT INTO canettes (ean, nom, ajout, maj) VALUES ('TEST-HIST', 'Ancienne', '2025-01-01T00:00:00.000Z', 'x')")
    monkeypatch.setenv("OWNER_EMAIL", A)
    h = connecter(c, codes, A)
    assert "TEST-HIST" in [x["ean"] for x in c.get("/api/cans", headers=h).json()]
    hb = connecter(c, codes, B)
    assert c.get("/api/cans", headers=hb).json() == []
    assert fiche(c, h, "TEST-HIST")["nom"] == "Ancienne"  # reprise dans une collection : elle a sa fiche
    with ix.base() as cx:
        cx.execute("DELETE FROM canettes WHERE ean = 'TEST-HIST'")


def test_version_lue_dans_package_json(env):
    c, codes = env
    h = connecter(c, codes, A)
    attendue = json.loads((ix.Path(ix.__file__).resolve().parent.parent / "package.json").read_text())["version"]
    assert c.get("/api/health", headers=h).json()["version"] == attendue != "0.0.0"
    assert c.get("/api/auth/moi", headers=h).json()["version"] == attendue  # lue par les Réglages (P-F-02)


def test_documentation_fermee(env):
    c, _ = env
    assert all(c.get(p).status_code == 404 for p in ("/docs", "/redoc", "/openapi.json"))


def test_moi_donne_le_statut_de_proprietaire(env, monkeypatch):
    """P-F-02 : les Réglages lisent le statut d'administrateur dans /auth/moi (plus besoin de /stats)."""
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", A)
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    assert c.get("/api/auth/moi", headers=ha).json()["proprietaire"] is True
    assert c.get("/api/auth/moi", headers=hb).json()["proprietaire"] is False


def test_stats_reservees_au_proprietaire(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", A)
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    assert c.get("/api/stats").status_code == 401
    assert c.get("/api/stats", headers=hb).status_code == 403
    c.put("/api/cans", json=canette(nb=3), headers=ha)
    c.put("/api/cans", json=canette("2000000000022", nb=2), headers=hb)
    avant = c.get("/api/stats", headers=ha).json()
    assert avant["utilisateurs"] >= 2 and avant["references"] >= 2
    c.put("/api/cans", json=canette("2000000000039", nb=4), headers=ha)
    apres = c.get("/api/stats", headers=ha).json()
    assert apres["references"] == avant["references"] + 1
    assert apres["connexions_uniques"] == avant["connexions_uniques"]


def test_stats_comptent_les_adresses_ip_uniques(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", A)
    ha = connecter(c, codes, A, IP_A)
    avant = c.get("/api/stats", headers=ha).json()["connexions_uniques"]

    connecter(c, codes, B, IP_A)
    meme_ip = c.get("/api/stats", headers=ha).json()["connexions_uniques"]
    assert meme_ip == avant

    c.post("/api/auth/demande", json={"email": A})
    r = c.post(
        "/api/auth/verification",
        json={"email": A, "code": codes[A]},
        headers={"X-Forwarded-For": IP_B},
    )
    assert r.status_code == 200
    nouvelles = c.get("/api/stats", headers=ha).json()["connexions_uniques"]
    assert nouvelles == avant + 1

    with ix.base() as cx:
        empreintes = cx.execute(
            "SELECT ip_hash FROM connexions_uniques WHERE ip_hash = ANY(%s)",
            ([ix._empreinte_ip(IP_A), ix._empreinte_ip(IP_B)],),
        ).fetchall()
    assert len(empreintes) == 2
    assert IP_A not in str(empreintes) and IP_B not in str(empreintes)


def test_empreintes_ip_purgees_apres_13_mois(env):
    c, _ = env
    vieille, recente = ix._empreinte_ip(IP_A), ix._empreinte_ip(IP_B)
    maintenant = int(ix.time.time())
    with ix.base() as cx:
        cx.execute(
            "INSERT INTO connexions_uniques (ip_hash, premiere_connexion) VALUES (%s, %s), (%s, %s)",
            (vieille, maintenant - ix.DUREE_EMPREINTES_IP - 60, recente, maintenant - 86400),
        )
    c.post("/api/auth/demande", json={"email": A})
    with ix.base() as cx:
        restantes = {r["ip_hash"] for r in cx.execute(
            "SELECT ip_hash FROM connexions_uniques WHERE ip_hash = ANY(%s)", ([vieille, recente],),
        ).fetchall()}
    assert restantes == {recente}


def test_stats_refusees_sans_proprietaire_configure(env, monkeypatch):
    c, codes = env
    monkeypatch.delenv("OWNER_EMAIL", raising=False)
    h = connecter(c, codes, A)
    assert c.get("/api/stats", headers=h).status_code == 403


def test_liste_sans_photos_et_photo_chargee_a_part(env):
    c, codes = env
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    c.put("/api/cans", json=canette(photo=PNG_1PX), headers=ha)
    c.put("/api/cans", json=canette("2000000000022"), headers=ha)

    r = c.get("/api/cans", headers=ha)
    assert "base64" not in r.text and all("photo" not in x for x in r.json())
    versions = {x["ean"]: x["photo_version"] for x in r.json()}
    assert versions["2000000000015"] and versions["2000000000022"] is None
    assert "base64" not in c.get("/api/cans/2000000000015", headers=ha).text

    photo = c.get("/api/cans/2000000000015/photo", headers=ha)
    assert photo.status_code == 200 and photo.content.startswith(b"\x89PNG")
    assert photo.headers["vary"] == "Authorization" and "private" in photo.headers["cache-control"]
    assert c.get("/api/cans/2000000000015/photo").status_code == 401
    assert c.get("/api/cans/2000000000015/photo", headers=hb).status_code == 404
    assert c.get("/api/cans/2000000000022/photo", headers=ha).status_code == 404


def test_enregistrer_sans_champ_photo_conserve_la_photo(env):
    c, codes = env
    h = connecter(c, codes, A)
    c.put("/api/cans", json=canette(photo=PNG_1PX), headers=h)
    assert c.put("/api/cans", json=canette(nom="Renommée"), headers=h).json()["photo_version"]
    assert c.get("/api/cans/2000000000015/photo", headers=h).status_code == 200
    # La photo est devenue celle de la fiche du Wiki : retirer la photo personnelle ne la retire pas.
    r = c.put("/api/cans", json=canette(photo=None), headers=h).json()
    assert r["photo_version"] and r["photo_wiki"]


def test_upc_a_normalise_sans_doublon(env):
    c, codes = env
    h = connecter(c, codes, A)
    assert c.put("/api/cans", json=canette("036000291452"), headers=h).json()["ean"] == "0036000291452"
    assert c.put("/api/cans", json=canette("0036000291452"), headers=h).status_code == 200
    assert c.put("/api/cans", json=canette("96385074"), headers=h).json()["ean"] == "96385074"  # EAN-8
    assert sorted(x["ean"] for x in c.get("/api/cans", headers=h).json()) == ["0036000291452", "96385074"]


@pytest.mark.parametrize("code", ["12345", "2000000000016", "036000291453", "abc", "LOCAL-", "local-abc", "LOCAL-a b"])
def test_code_barres_invalide_refuse(env, code):
    c, codes = env
    h = connecter(c, codes, A)
    assert c.put("/api/cans", json=canette(code), headers=h).status_code == 422
    assert c.get("/api/cans", headers=h).json() == []


def test_fiche_ancienne_au_code_non_conforme_reste_modifiable(env):
    c, codes = env
    h = connecter(c, codes, A)
    with ix.base() as cx:
        uid = cx.execute("SELECT id FROM users WHERE email = %s", (A,)).fetchone()["id"]
        cx.execute(
            "INSERT INTO collection (user_id, ean, nom, ajout, maj) VALUES (%s, '036000291452', 'Ancienne', 'x', 'x')",
            (uid,),
        )
    r = c.put("/api/cans", json=canette("036000291452", nom="Corrigée"), headers=h)
    assert r.status_code == 200 and r.json()["ean"] == "036000291452"
    assert [x["nom"] for x in c.get("/api/cans", headers=h).json()] == ["Corrigée"]


@pytest.mark.parametrize("champ,taille", [("nom", 201), ("volume", 41), ("etat", 41)])
def test_longueurs_refusees(env, champ, taille):
    c, codes = env
    h = connecter(c, codes, A)
    assert c.put("/api/cans", json=canette(**{champ: "x" * taille}), headers=h).status_code == 422


@pytest.mark.parametrize("photo", ["pas une image", "data:image/svg+xml;base64,PHN2Zy8+", "data:image/png;base64,abc"])
def test_format_de_photo_refuse(env, photo):
    c, codes = env
    h = connecter(c, codes, A)
    assert c.put("/api/cans", json=canette(photo=photo), headers=h).status_code == 422


def test_ajuster_une_canette_dont_la_fiche_est_protegee(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", A)
    h = connecter(c, codes, A)
    c.put("/api/cans", json=canette(), headers=h)
    assert c.delete("/api/wiki/2000000000015", headers=h).status_code == 409  # possédée : pas de suppression
    assert c.patch("/api/cans/2000000000015/nb", json={"delta": 1}, headers=h).json()["nb"] == 2


def restaurer(monkeypatch, tmp_path, fiches, email):
    from scripts import importer_collection

    fichier = tmp_path / "sauvegarde.json"
    fichier.write_text(json.dumps(fiches), encoding="utf-8")
    monkeypatch.setattr(sys, "argv", ["importer_collection.py", str(fichier), "--email", email])
    importer_collection.main()


def test_restauration_dans_un_compte_existant(env, monkeypatch, tmp_path):
    c, codes = env
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    c.put("/api/cans", json=canette("2000000000022", nom="Hors sauvegarde"), headers=ha)
    c.put("/api/cans", json=canette(nom="Avant", photo=PNG_1PX), headers=ha)
    fiche_sauvee = {
        "ean": "2000000000015", "nom": "Mango", "volume": "500 ml", "categorie": "Juiced/Punch Monster",
        "flavor": "Mango", "status": "Active", "region": "Global", "etat": "Pleine", "nb": 4, "notes": "Rare",
        "photo": None, "ajout": "2025-01-01T00:00:00.000Z",
    }
    locale = {"ean": "LOCAL-RESTO", "nom": "Perso", "photo": PNG_1PX, "nb": 2, "ajout": "2025-01-02T00:00:00.000Z"}

    restaurer(monkeypatch, tmp_path, [fiche_sauvee, locale], A.upper())
    restaurer(monkeypatch, tmp_path, [fiche_sauvee, locale], A)  # relance sans doublon

    cans = {x["ean"]: x for x in c.get("/api/cans", headers=ha).json()}
    assert set(cans) == {"2000000000015", "2000000000022", "LOCAL-RESTO"}
    r = cans["2000000000015"]
    # Le nom affiché est celui de la fiche du Wiki (« Avant », première valeur reçue) ; le reste est restauré.
    assert (r["nom"], r["etat"], r["nb"], r["notes"], r["ajout"]) == (
        "Avant", "Pleine", 4, "Rare", "2025-01-01T00:00:00.000Z",
    )
    assert r["categorie"] == "Juiced/Punch Monster" and r["flavor"] == "Mango"
    assert r["photo_version"]  # une sauvegarde sans photo n'efface pas la photo existante
    assert cans["LOCAL-RESTO"]["photo_version"]
    assert fiche(c, hb, "LOCAL-RESTO")["photo"] is None  # restaurée : elle a sa fiche, sans photo publiée
    assert fiche(c, hb, "2000000000015")["photo"]  # photo envoyée par l'API avant la restauration
    assert c.get("/api/cans", headers=hb).json() == []


def test_restauration_refuse_un_compte_inconnu(env, monkeypatch, tmp_path):
    with pytest.raises(SystemExit, match="Aucun compte"):
        restaurer(monkeypatch, tmp_path, [{"ean": "2000000000015"}], "test-inconnu@example.com")


def test_restauration_tout_ou_rien(env, monkeypatch, tmp_path):
    c, codes = env
    h = connecter(c, codes, A)
    with pytest.raises(Exception):
        restaurer(monkeypatch, tmp_path, [{"ean": "2000000000015"}, {"ean": "2000000000022", "nb": "pas un nombre"}], A)
    assert c.get("/api/cans", headers=h).json() == []


def test_deconnexion_partout_revoque_toutes_les_sessions(env):
    c, codes = env
    h1, h2, autre = connecter(c, codes, A), connecter(c, codes, A), connecter(c, codes, B)
    assert c.post("/api/auth/deconnexion-partout").status_code == 401
    assert c.post("/api/auth/deconnexion-partout", headers=h1).status_code == 204
    assert c.get("/api/auth/moi", headers=h1).status_code == 401
    assert c.get("/api/auth/moi", headers=h2).status_code == 401
    assert c.get("/api/auth/moi", headers=autre).status_code == 200


def test_deconnexion_ne_touche_pas_les_autres_appareils(env):
    c, codes = env
    h1, h2 = connecter(c, codes, A), connecter(c, codes, A)
    assert c.post("/api/auth/deconnexion", headers=h1).status_code == 204
    assert c.get("/api/auth/moi", headers=h1).status_code == 401
    assert c.get("/api/auth/moi", headers=h2).status_code == 200


def _horloge_session(monkeypatch):
    horloge = [ix.time.time()]
    monkeypatch.setattr(ix.time, "time", lambda: horloge[0])
    return horloge


def _session(h):
    with ix.base() as cx:
        return cx.execute("SELECT * FROM sessions WHERE hash = %s",
                          (ix._hash_session(h["Authorization"].removeprefix("Bearer ")),)).fetchone()


def test_session_expire_apres_30_jours_sans_utilisation(env, monkeypatch):
    c, codes = env
    horloge = _horloge_session(monkeypatch)
    debut = horloge[0]
    h = connecter(c, codes, A)
    horloge[0] = debut + ix.INACTIVITE_SESSION - 60
    assert c.get("/api/auth/moi", headers=h).status_code == 200
    horloge[0] = debut + ix.INACTIVITE_SESSION + 60  # utilisée la veille : échéance repoussée
    assert c.get("/api/auth/moi", headers=h).status_code == 200
    horloge[0] += ix.INACTIVITE_SESSION + 1  # puis 30 jours sans utilisation
    assert c.get("/api/auth/moi", headers=h).status_code == 401


def test_session_prolongee_au_plus_une_fois_par_heure(env, monkeypatch):
    c, codes = env
    horloge = _horloge_session(monkeypatch)
    h = connecter(c, codes, A)
    echeance = _session(h)["expire"]
    horloge[0] += ix.PROLONGATION_MIN - 60
    c.get("/api/auth/moi", headers=h)
    assert _session(h)["expire"] == echeance  # pas d'écriture à chaque requête
    horloge[0] += 120
    c.get("/api/auth/moi", headers=h)
    assert _session(h)["expire"] == int(horloge[0]) + ix.INACTIVITE_SESSION


def test_session_plafonnee_a_90_jours_meme_utilisee(env, monkeypatch):
    c, codes = env
    horloge = _horloge_session(monkeypatch)
    debut = horloge[0]
    h = connecter(c, codes, A)
    while horloge[0] < debut + ix.DUREE_MAX_SESSION - 10 * 86400:  # dernier usage au 80e jour
        horloge[0] += 10 * 86400
        assert c.get("/api/auth/moi", headers=h).status_code == 200
    assert _session(h)["expire"] == int(debut) + ix.DUREE_MAX_SESSION
    horloge[0] = debut + ix.DUREE_MAX_SESSION + 1
    assert c.get("/api/auth/moi", headers=h).status_code == 401


def test_rotation_quotidienne_du_jeton(env, monkeypatch):
    c, codes = env
    horloge = _horloge_session(monkeypatch)
    debut = horloge[0]
    h = connecter(c, codes, A)
    assert c.post("/api/auth/renouveler").status_code == 401
    assert c.post("/api/auth/renouveler", headers=h).json() == {"token": None}  # jeton du jour

    horloge[0] = debut + ix.ROTATION_SESSION + 1
    nouveau = c.post("/api/auth/renouveler", headers=h).json()["token"]
    h2 = {"Authorization": f"Bearer {nouveau}"}
    assert nouveau and c.get("/api/auth/moi", headers=h2).json()["email"] == A
    # L'ancien jeton reste valable quelques minutes, ne se renouvelle plus et n'est plus prolongé.
    assert c.get("/api/auth/moi", headers=h).status_code == 200
    assert c.post("/api/auth/renouveler", headers=h).json() == {"token": None}
    horloge[0] += ix.PROLONGATION_MIN + ix.GRACE_ROTATION
    assert c.get("/api/auth/moi", headers=h).status_code == 401
    assert c.get("/api/auth/moi", headers=h2).status_code == 200
    # Le nouveau jeton garde la date de connexion : le plafond de 90 jours ne repart pas.
    assert _session(h2)["cree"] == int(debut)
    horloge[0] = debut + ix.DUREE_MAX_SESSION + 1
    assert c.get("/api/auth/moi", headers=h2).status_code == 401


def test_rotations_simultanees_ne_creent_qu_un_jeton(env, monkeypatch):
    c, codes = env
    horloge = _horloge_session(monkeypatch)
    h = connecter(c, codes, A)
    horloge[0] += ix.ROTATION_SESSION + 1
    depart, jetons = threading.Barrier(8), []

    def tourner():
        depart.wait()
        jetons.append(c.post("/api/auth/renouveler", headers=h).json()["token"])

    fils = [threading.Thread(target=tourner) for _ in range(8)]
    for fil in fils:
        fil.start()
    for fil in fils:
        fil.join()
    assert len([j for j in jetons if j]) == 1
    with ix.base() as cx:
        assert cx.execute("SELECT COUNT(*) AS n FROM sessions s JOIN users u ON u.id = s.user_id "
                          "WHERE u.email = %s", (A,)).fetchone()["n"] == 2


def test_revocation_atteint_aussi_les_jetons_renouveles(env, monkeypatch):
    c, codes = env
    horloge = _horloge_session(monkeypatch)
    h = connecter(c, codes, A)
    horloge[0] += ix.ROTATION_SESSION + 1
    h2 = {"Authorization": f"Bearer {c.post('/api/auth/renouveler', headers=h).json()['token']}"}
    assert c.post("/api/auth/deconnexion-partout", headers=h2).status_code == 204
    assert c.get("/api/auth/moi", headers=h).status_code == 401
    assert c.get("/api/auth/moi", headers=h2).status_code == 401


def test_migration_12_garde_l_echeance_des_sessions_existantes(env):
    c, codes = env
    h = connecter(c, codes, A)
    with ix.connecter() as cx:
        expire = _session(h)["expire"]
        cx.execute("ALTER TABLE sessions DROP COLUMN cree, DROP COLUMN emis, DROP COLUMN remplacee")
        cx.execute("DELETE FROM schema_migrations WHERE version >= 12")
        assert ix.appliquer_migrations(cx) == [v for v, _ in ix.MIGRATIONS if v >= 12]
    s = _session(h)
    assert (s["expire"], s["cree"], s["emis"], s["remplacee"]) == (expire, expire - 30 * 86400, expire - 30 * 86400, None)
    assert c.get("/api/auth/moi", headers=h).status_code == 200


def test_vider_sa_collection_seulement(env):
    c, codes = env
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    c.put("/api/cans", json=canette("2000000000015", nom="Mango", photo=PNG_1PX, notes="privé"), headers=ha)
    c.put("/api/cans", json=canette("2000000000022", nom="Monster Ultra"), headers=ha)
    c.put("/api/cans", json=canette("2000000000015", nom="Mango"), headers=hb)
    vider = lambda h, corps: c.request("DELETE", "/api/cans", json=corps, headers=h)
    assert vider({}, {"confirmation": "vider"}).status_code == 401
    assert vider(ha, {}).status_code == 422  # confirmation obligatoire
    assert vider(ha, {"confirmation": "oui"}).status_code == 422
    assert len(c.get("/api/cans", headers=ha).json()) == 2
    r = vider(ha, {"confirmation": "vider"})
    assert r.status_code == 200 and r.json() == {"retirees": 2}
    assert c.get("/api/cans", headers=ha).json() == []
    assert c.get("/api/auth/moi", headers=ha).status_code == 200  # le compte reste
    assert [x["nom"] for x in c.get("/api/cans", headers=hb).json()] == ["Mango"]  # l'autre collection aussi
    assert fiche(c, hb, "2000000000022")["nom"] == "Monster Ultra"  # le Wiki ne change pas
    assert vider(ha, {"confirmation": "vider"}).json() == {"retirees": 0}


def supprimer(c, h, confirmation):
    return c.request("DELETE", "/api/auth/compte", json={"confirmation": confirmation}, headers=h)


def _delai_ecoule(email, secondes=1):
    """Fait comme si le délai de grâce de 30 jours était écoulé depuis « secondes »."""
    with ix.base() as cx:
        cx.execute("UPDATE users SET suppression_prevue_le = now() - make_interval(secs => %s) WHERE email = %s",
                   (secondes, email))


def _purger(*emails):
    """Délai écoulé pour ces comptes, puis la purge quotidienne (même code que la route cron)."""
    for email in emails:
        _delai_ecoule(email)
    with ix.base() as cx:
        return ix.purger_comptes(cx)


def test_une_session_creee_par_l_ancienne_api_reste_valable(env):
    """L'API v0.4.1, encore en production pendant la migration, insère ses sessions sans cree ni emis."""
    c, codes = env
    connecter(c, codes, A)
    jeton = "ancien-jeton-sans-dates"
    with ix.base() as cx:
        uid = cx.execute("SELECT id FROM users WHERE email = %s", (A,)).fetchone()["id"]
        cx.execute("INSERT INTO sessions (hash, user_id, expire) VALUES (%s, %s, %s)",
                   (ix._hash_session(jeton), uid, int(ix.time.time()) + 30 * 86400))
    s = _session({"Authorization": f"Bearer {jeton}"})
    assert abs(s["cree"] - ix.time.time()) < 60 and s["emis"] == s["cree"]
    assert c.get("/api/auth/moi", headers={"Authorization": f"Bearer {jeton}"}).status_code == 200


def test_suppression_de_compte_efface_ses_donnees_seulement(env):
    c, codes = env
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    ha2 = connecter(c, codes, A)  # un second appareil
    c.put("/api/cans", json=canette(nom="Mango", photo=PNG_1PX, notes="privé"), headers=ha)
    c.put("/api/cans", json=canette(nom="De B"), headers=hb)
    assert c.get("/api/cans/2000000000015/photo", headers=ha).status_code == 200
    c.post("/api/auth/demande", json={"email": A})

    assert supprimer(c, {}, A).status_code == 401
    assert supprimer(c, ha, " TEST-A@example.com ").status_code == 200  # casse et espaces ignorés
    for h in (ha, ha2):  # accès révoqué sur tous les appareils
        assert c.get("/api/auth/moi", headers=h).status_code == 401
        assert c.get("/api/cans", headers=h).status_code == 401
        assert c.get("/api/cans/2000000000015/photo", headers=h).status_code == 401
    assert _purger(A) == 1  # effacement définitif, 30 jours plus tard (#3)
    with ix.base() as cx:
        assert cx.execute("SELECT COUNT(*) AS n FROM users WHERE email = %s", (A,)).fetchone()["n"] == 0
        assert cx.execute("SELECT COUNT(*) AS n FROM codes WHERE email = %s", (A,)).fetchone()["n"] == 0
        # Plus aucune trace de la collection : ni ligne, ni photo, ni note.
        restes = cx.execute("SELECT * FROM collection WHERE notes = 'privé' OR photo IS NOT NULL").fetchall()
        assert restes == []
        assert A not in str(cx.execute("SELECT * FROM wiki WHERE ean = '2000000000015'").fetchall())
    assert [x["nom"] for x in c.get("/api/cans", headers=hb).json()] == ["Mango"]  # nom repris du Wiki
    assert fiche(c, hb, "2000000000015")["nom"] == "Mango"  # le Wiki, anonyme, reste
    # La photo donnée à la fiche (qui n'en avait pas) est une contribution au Wiki, sans lien avec le compte.
    assert c.get("/api/wiki/2000000000015/photo", headers=hb).status_code == 200

    h = connecter(c, codes, A)  # une nouvelle inscription repart de zéro
    assert c.get("/api/cans", headers=h).json() == []


def test_suppression_de_compte_efface_ses_echanges_sans_gener_l_autre(env):
    """#3 : les mises en relation, conversations, messages et recherches du compte partent avec lui (comme
    l'annonce la politique de confidentialité) ; l'autre membre garde une page Échanges qui fonctionne."""
    c, codes = env
    ha, hb, eid = _conversation_ouverte(c, codes)
    c.post(f"/api/echanges/{eid}/messages", json={"texte": "Rendez-vous samedi"}, headers=hb)
    assert supprimer(c, hb, B).status_code == 200
    ea = _echanges(c, ha)
    assert ea["conversations"] == [] and ea["notifications"] == [] and ea["non_lus"] == 0
    assert c.get(f"/api/echanges/{eid}/messages", headers=ha).status_code == 404
    assert _purger(B) == 1
    with ix.base() as cx:
        for table in ("echanges", "messages", "recherches"):
            assert cx.execute(f"SELECT COUNT(*) AS n FROM {table}").fetchone()["n"] == 0, table
    assert c.get("/api/cans/2000000000015", headers=ha).json()["nb"] == 2  # sa collection n'a pas bougé


def test_suppression_exige_l_adresse_du_compte(env):
    c, codes = env
    h = connecter(c, codes, A)
    c.put("/api/cans", json=canette(nom="Mango"), headers=h)
    assert c.delete("/api/auth/compte", headers=h).status_code == 422  # sans confirmation
    assert supprimer(c, h, B).status_code == 422
    assert supprimer(c, h, "").status_code == 422
    assert c.get("/api/auth/moi", headers=h).status_code == 200
    assert len(c.get("/api/cans", headers=h).json()) == 1


def test_le_compte_proprietaire_ne_se_supprime_pas(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", A)
    h = connecter(c, codes, A)
    assert supprimer(c, h, A).status_code == 403
    assert c.get("/api/auth/moi", headers=h).status_code == 200


# --- #3 (SM-019) : délai de grâce de 30 jours avant l'effacement définitif ----------------------------------


def _date(iso):
    from datetime import datetime
    return datetime.fromisoformat(iso)


def test_demande_de_suppression_desactive_le_compte_sans_rien_effacer(env):
    c, codes = env
    ha, ha2 = connecter(c, codes, A), connecter(c, codes, A)
    c.put("/api/cans", json=canette(nom="Mango", photo=PNG_1PX, notes="privé", nb=2), headers=ha)
    r = supprimer(c, ha, A)
    assert r.status_code == 200
    from datetime import datetime, timedelta, timezone
    prevue = _date(r.json()["suppression_prevue_le"])
    assert abs(prevue - (datetime.now(timezone.utc) + timedelta(days=30))) < timedelta(minutes=1)
    for h in (ha, ha2):  # sessions révoquées sur tous les appareils
        assert c.get("/api/auth/moi", headers=h).status_code == 401
    with ix.base() as cx:  # rien n'est effacé : compte, collection, photo et notes restent en base
        assert cx.execute("SELECT COUNT(*) AS n FROM users WHERE email = %s", (A,)).fetchone()["n"] == 1
        assert cx.execute("SELECT nb, notes, photo IS NOT NULL AS p FROM collection c JOIN users u ON u.id = c.user_id "
                          "WHERE u.email = %s", (A,)).fetchone() == {"nb": 2, "notes": "privé", "p": True}
        assert cx.execute("SELECT COUNT(*) AS n FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.email = %s",
                          (A,)).fetchone()["n"] == 0
    # Une deuxième demande (autre appareil, nouvel envoi) ne repousse pas la date.
    h = connecter(c, codes, A)
    assert c.get("/api/auth/moi", headers=h).json()["suppression_prevue_le"] == r.json()["suppression_prevue_le"]


def test_compte_en_attente_de_suppression_refuse_partout_sauf_annuler_ou_se_deconnecter(env):
    c, codes = env
    h = connecter(c, codes, A)
    c.put("/api/cans", json=canette(nom="Mango"), headers=h)
    assert supprimer(c, h, A).status_code == 200
    h = connecter(c, codes, A)  # reconnexion normale par code pendant le délai
    for methode, url, corps in (
        ("GET", "/api/cans", None), ("GET", "/api/cans/2000000000015", None), ("PUT", "/api/cans", canette()),
        ("GET", "/api/cans/2000000000015/photo", None), ("DELETE", "/api/cans", {"confirmation": "vider"}),
        ("GET", "/api/echanges", None), ("GET", "/api/wiki", None), ("GET", "/api/wiki/recherche", None),
        ("POST", "/api/wiki/2000000000015/recherche", None), ("PATCH", "/api/auth/partage-doubles", {"echange": False}),
        ("DELETE", "/api/auth/compte", {"confirmation": A}), ("GET", "/api/health", None), ("GET", "/api/accueil", None),
        ("GET", "/api/annonce", None), ("GET", "/api/admin/comptes", None), ("GET", "/cans", None),
    ):
        r = c.request(methode, url, json=corps, headers=h)
        assert r.status_code == 403 and r.json()["detail"] == ix.SUPPRESSION_PROGRAMMEE, (methode, url, r.status_code)
    assert c.get("/api/auth/moi", headers=h).json()["suppression_prevue_le"]
    assert c.post("/api/auth/renouveler", headers=h).status_code == 200
    assert c.post("/api/auth/deconnexion", headers=h).status_code == 204
    assert c.get("/api/auth/moi", headers=h).status_code == 401
    with ix.base() as cx:  # rien n'a bougé pendant ces essais
        assert cx.execute("SELECT nb FROM collection c JOIN users u ON u.id = c.user_id WHERE u.email = %s",
                          (A,)).fetchall() == [{"nb": 1}]


def test_compte_en_attente_invisible_des_autres_et_echanges_en_cours_annules(env):
    c, codes = env
    ha, hb, eid = _conversation_ouverte(c, codes)  # A a Mango en double, B le cherche : conversation ouverte
    c.post(f"/api/echanges/{eid}/messages", json={"texte": "Samedi ?"}, headers=hb)
    hc = connecter(c, codes, C)
    c.put("/api/cans", json=canette("2000000000022", nom="Monster Ultra"), headers=hc)
    c.post("/api/wiki/2000000000022/recherche", headers=ha)  # A cherche Ultra
    assert fiche(c, hc, "2000000000015")["doubles"] == 1 and fiche(c, hc, "2000000000022")["recherches"] == 1
    assert supprimer(c, ha, A).status_code == 200
    # B n'est pas bloqué : plus de conversation, plus de notification, plus de messages de A.
    eb = _echanges(c, hb)
    assert eb["conversations"] == [] and eb["notifications"] == [] and eb["non_lus"] == 0
    assert c.get(f"/api/echanges/{eid}/messages", headers=hb).status_code == 404
    assert c.post(f"/api/echanges/{eid}/valider", headers=hb).status_code == 404
    # Ni ses doubles ni ses recherches ne comptent sur les fiches ; filtre « doubles » vide.
    for h in (hb, hc):
        assert fiche(c, h, "2000000000015")["doubles"] == 0
        assert fiche(c, h, "2000000000022")["recherches"] == 0
    assert _rechercher(c, hc, doubles="true")["fiches"] == []
    assert c.get("/api/cans", headers=hc).json()[0]["recherches"] == 0  # compteur de la collection de C
    # Aucune nouvelle mise en relation avec lui : C met Ultra en double, A la cherche.
    c.patch("/api/cans/2000000000022/nb", json={"delta": 1}, headers=hc)
    assert _echanges(c, hc)["notifications"] == []
    with ix.base() as cx:  # l'échange en cours est annulé ; ses messages restent jusqu'à la purge
        assert cx.execute("SELECT statut FROM echanges WHERE id = %s", (eid,)).fetchone()["statut"] == "annulee"
        assert cx.execute("SELECT COUNT(*) AS n FROM messages WHERE echange = %s", (eid,)).fetchone()["n"] == 1


def test_annuler_la_suppression_restaure_le_compte(env):
    """Tout redevient comme avant, sauf les échanges annulés lors de la demande ; un échange terminé réapparaît."""
    c, codes = env
    ha, hb, eid = _conversation_ouverte(c, codes, nb=3)
    c.post(f"/api/echanges/{eid}/messages", json={"texte": "Merci !"}, headers=ha)
    for h in (ha, hb):
        assert c.post(f"/api/echanges/{eid}/valider", headers=h).status_code == 200  # échange terminé
    hc = connecter(c, codes, C)
    c.put("/api/cans", json=canette("2000000000022", nom="Monster Ultra", nb=2), headers=hc)
    c.post("/api/wiki/2000000000022/recherche", headers=ha)
    en_cours = _echanges(c, ha)["notifications"][0]["id"]  # A cherche Ultra, C l'a en double : mise en relation
    collection = c.get("/api/cans", headers=ha).json()
    assert supprimer(c, ha, A).status_code == 200
    assert _echanges(c, hb)["conversations"] == []  # échange terminé masqué
    with ix.base() as cx:
        assert cx.execute("SELECT statut FROM echanges WHERE id = %s", (eid,)).fetchone()["statut"] == "terminee"
    ha = connecter(c, codes, A)
    r = c.post("/api/auth/annuler-suppression", headers=ha)
    assert r.status_code == 200 and r.json() == {"suppression_prevue_le": None}
    assert c.get("/api/auth/moi", headers=ha).json()["suppression_prevue_le"] is None
    assert c.get("/api/cans", headers=ha).json() == collection
    conv = _echanges(c, hb)["conversations"]
    assert [(x["id"], x["statut"]) for x in conv] == [(eid, "terminee")]
    assert [m["texte"] for m in c.get(f"/api/echanges/{eid}/messages", headers=hb).json()["messages"]] == ["Merci !"]
    assert fiche(c, hc, "2000000000022")["recherches"] == 1 and fiche(c, hc, "2000000000015")["doubles"] == 1
    with ix.base() as cx:  # l'échange annulé lors de la demande le reste (et n'est pas reproposé)
        assert cx.execute("SELECT statut FROM echanges WHERE id = %s", (en_cours,)).fetchone()["statut"] == "annulee"
    assert all(n["id"] != en_cours for n in _echanges(c, ha)["notifications"])
    assert c.post("/api/auth/annuler-suppression", headers=ha).status_code == 200  # sans effet, sans erreur
    assert _purger() == 0


def test_reinscription_pendant_le_delai_est_une_reconnexion(env):
    c, codes = env
    h = connecter(c, codes, A)
    c.put("/api/cans", json=canette(nom="Mango"), headers=h)
    with ix.base() as cx:
        uid = cx.execute("SELECT id FROM users WHERE email = %s", (A,)).fetchone()["id"]
    prevue = supprimer(c, h, A).json()["suppression_prevue_le"]
    # « Créer un compte » avec la même adresse : même parcours par code, même compte, même écran.
    c.post("/api/auth/demande", json={"email": "Test-A@Example.com"})
    r = c.post("/api/auth/verification", json={"email": A, "code": codes[A]})
    assert r.status_code == 200 and r.json()["suppression_prevue_le"] == prevue
    with ix.base() as cx:
        assert cx.execute("SELECT array_agg(id) AS ids FROM users WHERE email = %s", (A,)).fetchone()["ids"] == [uid]


def test_purge_seulement_apres_le_delai_et_idempotente(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    ha, hb, hc = connecter(c, codes, A), connecter(c, codes, B), connecter(c, codes, C)
    for h in (ha, hb, hc):
        c.put("/api/cans", json=canette(nom="Mango"), headers=h)
    assert supprimer(c, ha, A).status_code == 200 and supprimer(c, hb, B).status_code == 200
    ha = connecter(c, codes, A)
    _delai_ecoule(B, secondes=-3600)  # B : encore une heure de délai
    _delai_ecoule(C)  # propriétaire (ne peut pas le demander) : jamais purgé, par sécurité
    assert _purger() == 0  # personne au-delà du délai
    _delai_ecoule(A)
    assert c.get("/api/auth/moi", headers=ha).status_code == 401  # délai écoulé : la session ne vaut plus
    with ix.base() as cx:
        assert ix.purger_comptes(cx) == 1
        assert ix.purger_comptes(cx) == 0  # relancée : rien de plus
        restants = {r["email"] for r in cx.execute("SELECT email FROM users WHERE email LIKE 'test-%@example.com'")}
        assert restants == {B, C}
        assert cx.execute("SELECT COUNT(*) AS n FROM collection c JOIN users u ON u.id = c.user_id "
                          "WHERE u.email IN (%s, %s)", (B, C)).fetchone()["n"] == 2
        cx.execute("UPDATE users SET suppression_prevue_le = NULL WHERE email = %s", (C,))
    # Délai écoulé mais purge pas encore passée : la connexion efface d'abord l'ancien compte, puis en crée un neuf.
    _delai_ecoule(B)
    hb = connecter(c, codes, B)
    assert c.get("/api/auth/moi", headers=hb).json()["suppression_prevue_le"] is None
    assert c.get("/api/cans", headers=hb).json() == []
    with ix.base() as cx:
        assert cx.execute("SELECT COUNT(*) AS n FROM users WHERE email = %s", (B,)).fetchone()["n"] == 1


def test_route_cron_de_purge_protegee_par_cron_secret(env, monkeypatch):
    c, codes = env
    monkeypatch.delenv("CRON_SECRET", raising=False)
    assert c.get("/api/cron/purge-comptes").status_code == 503  # jamais ouverte sans secret configuré
    monkeypatch.setenv("CRON_SECRET", "secret-cron-de-test")
    h = connecter(c, codes, A)
    for entetes in ({}, {"Authorization": "Bearer faux"}, {"Authorization": "secret-cron-de-test"}, h):
        assert c.get("/api/cron/purge-comptes", headers=entetes).status_code == 401
    assert supprimer(c, h, A).status_code == 200
    _delai_ecoule(A)
    bon = {"Authorization": "Bearer secret-cron-de-test"}
    assert c.get("/api/cron/purge-comptes", headers=bon).json() == {"effaces": 1}
    assert c.get("/cron/purge-comptes", headers=bon).json() == {"effaces": 0}  # sans le préfixe /api aussi
    with ix.base() as cx:
        assert cx.execute("SELECT COUNT(*) AS n FROM users WHERE email = %s", (A,)).fetchone()["n"] == 0


def test_admin_voit_la_suppression_programmee_et_supprime_toujours_tout_de_suite(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    ha, hc = connecter(c, codes, A), connecter(c, codes, C)
    connecter(c, codes, B)
    prevue = supprimer(c, ha, A).json()["suppression_prevue_le"]
    comptes = {x["email"]: x for x in c.get("/api/admin/comptes", headers=hc).json()}
    assert comptes[A]["suppression_prevue_le"] == prevue and comptes[B]["suppression_prevue_le"] is None
    r = c.request("DELETE", f"/api/admin/comptes/{comptes[A]['id']}", json={"confirmation": A}, headers=hc)
    assert r.status_code == 204
    with ix.base() as cx:
        assert cx.execute("SELECT COUNT(*) AS n FROM users WHERE email = %s", (A,)).fetchone()["n"] == 0


def _vieillir_nouveaute(ean, jours):
    with ix.base() as cx:
        cx.execute(
            "UPDATE wiki SET nouveaute_depuis = %s WHERE ean = %s", (int(ix.time.time()) - jours * 86400, ean),
        )


def test_nouveaute_redevient_active_apres_30_jours(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", A)
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    c.put("/api/cans", json=canette(), headers=hb)
    corps = {"nom": "Mango", "status": "Nouveauté"}
    assert c.put("/api/wiki/2000000000015", json=corps, headers=ha).json()["status"] == "Nouveauté"
    assert c.get("/api/cans/2000000000015", headers=hb).json()["status"] == "Nouveauté"

    c.put("/api/cans", json=canette("2000000000022", nom="Ancienne"), headers=hb)
    nouveautes = lambda: [f["ean"] for f in _rechercher(c, hb, nouveautes="true", par_page=60)["fiches"]]
    _vieillir_nouveaute("2000000000015", 29)
    assert fiche(c, hb, "2000000000015")["status"] == "Nouveauté"
    assert "2000000000015" in nouveautes() and "2000000000022" not in nouveautes()  # filtre « Nouveautés »
    _vieillir_nouveaute("2000000000015", 31)
    assert fiche(c, hb, "2000000000015")["status"] == "Active"
    assert "2000000000015" not in nouveautes()
    assert next(x for x in c.get("/api/cans", headers=hb).json() if x["ean"] == "2000000000015")["status"] == "Active"
    assert c.patch("/api/cans/2000000000015/nb", json={"delta": 1}, headers=hb).json()["status"] == "Active"

    # Choisie de nouveau après expiration : 30 nouveaux jours.
    assert c.put("/api/wiki/2000000000015", json=corps, headers=ha).json()["status"] == "Nouveauté"


def test_nouveaute_en_cours_garde_sa_date(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", A)
    h = connecter(c, codes, A)
    c.put("/api/cans", json=canette(), headers=h)
    c.put("/api/wiki/2000000000015", json={"nom": "Mango", "status": "Nouveauté"}, headers=h)
    _vieillir_nouveaute("2000000000015", 25)
    c.put("/api/wiki/2000000000015", json={"nom": "Mango corrigé", "status": "Nouveauté"}, headers=h)
    # La date ne doit pas avoir été remise à zéro.
    with ix.base() as cx:
        depuis = cx.execute("SELECT nouveaute_depuis FROM wiki WHERE ean = '2000000000015'").fetchone()["nouveaute_depuis"]
    assert int(ix.time.time()) - depuis >= 25 * 86400 - 5

    c.put("/api/wiki/2000000000015", json={"nom": "Mango", "status": "Active"}, headers=h)
    with ix.base() as cx:
        assert cx.execute("SELECT nouveaute_depuis FROM wiki WHERE ean = '2000000000015'").fetchone()["nouveaute_depuis"] is None


def test_seul_le_proprietaire_valide_une_nouveaute(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", A)
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    # Proposée par un autre compte : ignorée, sans erreur (le scan recopie le statut d'une fiche).
    r = c.put("/api/cans", json=canette("2000000000022", status="Nouveauté"), headers=hb)
    assert r.status_code == 200 and r.json()["status"] == ""
    assert fiche(c, ha, "2000000000022")["status"] == ""

    assert c.put("/api/cans", json=canette(status="Nouveauté"), headers=ha).json()["status"] == "Nouveauté"
    assert fiche(c, hb, "2000000000015")["status"] == "Nouveauté"
    # Un autre compte qui l'ajoute ensuite la voit telle quelle.
    assert c.put("/api/cans", json=canette(status="Nouveauté"), headers=hb).json()["status"] == "Nouveauté"
    _vieillir_nouveaute("2000000000015", 31)
    assert fiche(c, hb, "2000000000015")["status"] == "Active"
    assert c.put("/api/cans", json=canette(status="Bientôt"), headers=ha).status_code == 422


REELS = ("3017620422003", "0036000291452", "96385074")  # vrais codes du commerce, sans préfixe interne


def _oublier_codes_reels():
    with ix.base() as cx:
        cx.execute("DELETE FROM wiki_codes WHERE ean = ANY(%s) OR fiche = ANY(%s)", (list(REELS), list(REELS)))
        cx.execute("DELETE FROM wiki WHERE ean = ANY(%s)", (list(REELS),))
        cx.execute("DELETE FROM wiki_exclus WHERE ean = ANY(%s)", (list(REELS),))


def test_un_scan_donne_son_vrai_code_a_une_fiche_sans_code_barres(env, monkeypatch):
    c, codes = env
    _oublier_codes_reels()
    monkeypatch.setenv("OWNER_EMAIL", A)
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    c.put("/api/cans", json=canette(nom="Mango Loco", nb=3, photo=PNG_1PX), headers=ha)  # code interne 20…

    assert c.post("/api/wiki/2000000000015/code-barres", json={"ean": REELS[0]}).status_code == 401
    r = c.post("/api/wiki/2000000000015/code-barres", json={"ean": " 036000291452 "}, headers=hb)  # UPC-A
    assert r.status_code == 200 and r.json()["ean"] == REELS[1] and r.json()["nom"] == "Mango Loco"

    assert fiche(c, hb, "2000000000015") is None
    mienne = c.get(f"/api/cans/{REELS[1]}", headers=ha).json()  # la collection du propriétaire a suivi
    assert mienne["nb"] == 3 and mienne["photo_version"]
    c.put("/api/cans", json=canette(nom="Ancien code"), headers=hb)  # l'ancien code ne revient pas
    assert fiche(c, hb, "2000000000015") is None
    _oublier_codes_reels()


def test_association_de_code_refusee(env, monkeypatch):
    c, codes = env
    _oublier_codes_reels()
    monkeypatch.setenv("OWNER_EMAIL", A)
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    c.put("/api/cans", json=canette(nom="Sans code"), headers=ha)
    c.put("/api/cans", json=canette(REELS[0], nom="Déjà réel"), headers=ha)

    associer = lambda ean, code: c.post(f"/api/wiki/{ean}/code-barres", json={"ean": code}, headers=hb)  # noqa: E731
    assert associer("2000000000015", REELS[0]).status_code == 409  # ce code est déjà dans le Wiki
    for invalide in ("3017620422004", "2000000000022", "LOCAL-ABC", "123"):
        assert associer("2000000000015", invalide).status_code == 422
    assert associer("2000000000039", REELS[2]).status_code == 404  # fiche interne inconnue
    assert fiche(c, hb, "2000000000015")["nom"] == "Sans Code"
    _oublier_codes_reels()


def test_fiche_a_plusieurs_codes_barres(env, monkeypatch):
    c, codes = env
    _oublier_codes_reels()
    monkeypatch.setenv("OWNER_EMAIL", A)
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    c.put("/api/cans", json=canette(REELS[0], nom="Ultra Paradise", nb=2), headers=ha)
    # Une autre canette a été enregistrée sous le second code avant qu'on sache que c'est la même.
    c.put("/api/cans", json=canette(REELS[2], nom="Paradise EU"), headers=hb)
    with ix.base() as cx:
        cx.execute("DELETE FROM wiki WHERE ean = %s", (REELS[2],))

    r = c.post(f"/api/wiki/{REELS[0]}/code-barres", json={"ean": REELS[2]}, headers=hb)
    assert r.status_code == 200 and r.json()["ean"] == REELS[0] and r.json()["codes"] == [REELS[2]]
    # D-13 : même forme que les autres routes de fiche (marques du compte, sans la vue du propriétaire).
    assert {"je_cherche", "je_possede", "partage_doubles"} <= r.json().keys() and "moderation" not in r.json()
    assert r.json()["je_possede"] is True  # la canette de B, enregistrée sous le second code, a rejoint la fiche
    assert fiche(c, hb, REELS[0])["codes"] == [REELS[2]]
    # La canette de B rejoint la fiche ; scanner le second code ne crée plus de doublon.
    assert [x["ean"] for x in c.get("/api/cans", headers=hb).json()] == [REELS[0]]
    # A possède déjà la fiche : refus explicite plutôt qu'écraser sa quantité.
    assert c.put("/api/cans", json=canette(REELS[2], nom="Autre nom"), headers=ha).status_code == 409
    assert [(x["ean"], x["nb"]) for x in c.get("/api/cans", headers=ha).json()] == [(REELS[0], 2)]
    hc = connecter(c, codes, "test-c@example.com")  # un nouveau venu qui scanne le second code
    assert c.put("/api/cans", json=canette(REELS[2], nom="Paradise"), headers=hc).json()["ean"] == REELS[0]
    assert all(f["ean"] != REELS[2] for f in c.get("/api/wiki", headers=ha).json()["fiches"])

    assert c.post(f"/api/wiki/{REELS[0]}/code-barres", json={"ean": REELS[2]}, headers=hb).status_code == 409
    assert c.put(f"/api/wiki/{REELS[1]}", json={"ean": REELS[2], "nom": "x"}, headers=ha).status_code in (404, 409)

    # Renommer la fiche garde ses codes ; seul le propriétaire retire un code.
    c.put(f"/api/wiki/{REELS[0]}", json={"ean": REELS[1], "nom": "Ultra Paradise"}, headers=ha)
    assert fiche(c, ha, REELS[1])["codes"] == [REELS[2]]
    assert c.delete(f"/api/wiki/{REELS[1]}/code-barres/{REELS[2]}", headers=hb).status_code == 403
    r = c.delete(f"/api/wiki/{REELS[1]}/code-barres/{REELS[2]}", headers=ha)
    assert r.status_code == 200 and r.json()["codes"] == []
    assert c.delete(f"/api/wiki/{REELS[1]}/code-barres/{REELS[2]}", headers=ha).status_code == 404
    _oublier_codes_reels()


def test_suppression_d_une_fiche_retire_ses_codes(env, monkeypatch):
    c, codes = env
    _oublier_codes_reels()
    monkeypatch.setenv("OWNER_EMAIL", A)
    h = connecter(c, codes, A)
    c.put("/api/cans", json=canette(REELS[0], nom="Mango"), headers=h)
    c.post(f"/api/wiki/{REELS[0]}/code-barres", json={"ean": REELS[2]}, headers=h)
    assert c.delete(f"/api/wiki/{REELS[0]}", headers=h).status_code == 409  # encore possédée
    assert c.delete(f"/api/cans/{REELS[0]}", headers=h).status_code == 204
    assert c.delete(f"/api/wiki/{REELS[0]}", headers=h).status_code == 204
    assert c.get("/api/wiki/" + REELS[2] + "/photo", headers=h).status_code == 404
    # Une fiche retirée par le propriétaire ne revient pas, ni par son code ni par un code secondaire.
    assert c.put("/api/cans", json=canette(REELS[2], nom="Recréée ?"), headers=h).status_code == 409
    assert fiche(c, h, REELS[2]) is None
    _oublier_codes_reels()


# --- Wiki (catalogue partagé) ----------------------------------------------------

PNG_1PX = (
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/"
    "q842iQAAAABJRU5ErkJggg=="
)


def fiche(c, h, ean):
    fiches = c.get("/api/wiki", headers=h).json()["fiches"]
    return next((f for f in fiches if f["ean"] == ean), None)


def test_fiche_encore_possedee_masquee_au_lieu_d_etre_supprimee(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", A)
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    c.put("/api/cans", json=canette("2000000000015", nom="Mango"), headers=hb)
    assert c.delete("/api/wiki/2000000000015", headers=ha).status_code == 409
    r = c.post("/api/wiki/2000000000015/moderation",
               json={"decision": "refusee", "motif": "Masquée : encore dans une collection"}, headers=ha)
    assert r.status_code == 200 and r.json()["moderation"] == "refusee"
    assert fiche(c, hb, "2000000000015") is None  # masquée du Wiki des membres…
    assert [x["nom"] for x in c.get("/api/cans", headers=hb).json()] == ["Mango"]  # … mais gardée dans sa collection
    assert fiche(c, ha, "2000000000015")["moderation"] == "refusee"  # toujours visible du propriétaire
    c.post("/api/wiki/2000000000015/moderation", json={"decision": "acceptee"}, headers=ha)
    assert fiche(c, hb, "2000000000015")["nom"] == "Mango"  # « Accepter la fiche » la fait revenir


def test_wiki_exige_une_session(env):
    c, _ = env
    assert c.get("/api/wiki").status_code == 401
    assert c.get("/api/wiki/2000000000015/photo").status_code == 401
    assert c.put("/api/wiki/2000000000015", json={"description": "x"}).status_code == 401


def test_wiki_et_communaute_ne_sont_plus_publics(env):
    """Les routes publiques (catalogue, photos de membres) ont été retirées : tout exige une session."""
    c, codes = env
    h = connecter(c, codes, B)
    c.put("/api/cans", json=canette(nom="Mango", photo=PNG_1PX), headers=h)
    for chemin in ("/api/public/wiki/recherche", "/api/public/wiki/2000000000015/photo", "/api/public/communaute"):
        assert c.get(chemin).status_code in (401, 404), chemin
    assert c.get("/api/communaute").status_code == 401
    assert c.get("/api/wiki/recherche").status_code == 401


def test_wiki_recoit_les_canettes_ajoutees_sans_donnees_de_collection(env):
    c, codes = env
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    c.put(
        "/api/cans",
        json=canette(nom="Mango Loco", volume="500 ml", edition="Juiced", etat="Pleine", nb=7, notes="secret", photo=PNG_1PX),
        headers=ha,
    )
    f = fiche(c, hb, "2000000000015")  # visible par un autre compte
    assert f["nom"] == "Mango Loco" and f["volume"] == "500 ml"
    assert "edition" not in f  # champ retiré : un ancien client qui l'envoie est ignoré
    assert f["description"] == ""
    assert (f["categorie"], f["flavor"], f["status"], f["region"]) == ("", "", "", "")
    assert set(f) == {
        "ean", "nom", "volume", "categorie", "flavor", "status", "region", "variante",
        "description", "photo", "codes", "doubles", "recherches", "je_cherche", "je_possede",
        "partage_doubles",  # réglage du compte qui consulte, pas de celui qui a ajouté la canette
        "en_verification",  # fiche pas encore validée (#9), sans le statut de modération ni l'auteur
    }
    assert f["photo"]  # la fiche n'avait pas de photo : celle envoyée devient la sienne
    assert c.get("/api/wiki/2000000000015/photo", headers=hb).status_code == 200
    assert "base64" not in str(c.get("/api/wiki", headers=hb).json())
    # Une fiche qui a déjà une photo la garde.
    c.put("/api/cans", json=canette(nom="Mango Loco", photo=PNG_1PX), headers=hb)
    assert fiche(c, hb, "2000000000015")["photo"] == f["photo"]


def test_wiki_la_premiere_fiche_reste_et_se_complete(env):
    c, codes = env
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    c.put("/api/cans", json=canette(nom="Original", volume=""), headers=ha)
    c.put(
        "/api/cans",
        json=canette(nom="Vandale", volume="473 ml", photo=PNG_1PX),
        headers=hb,
    )
    f = fiche(c, ha, "2000000000015")
    assert f["nom"] == "Original"  # pas d'écrasement
    assert f["volume"] == "473 ml"  # mais les champs vides sont complétés
    assert f["photo"]  # la fiche n'avait pas de photo : elle reçoit la première envoyée


def test_wiki_conserve_la_fiche_quand_on_retire_la_canette(env):
    c, codes = env
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    c.put("/api/cans", json=canette(nom="Durable"), headers=ha)
    assert c.delete("/api/cans/2000000000015", headers=ha).status_code == 204
    assert c.get("/api/cans", headers=ha).json() == []
    assert fiche(c, hb, "2000000000015")["nom"] == "Durable"


def test_canette_sans_code_barres_exige_un_nom(env):
    c, codes = env
    ha = connecter(c, codes, A)
    r = c.put("/api/cans", json=canette("LOCAL-TEST", nom="  "), headers=ha)
    assert r.status_code == 422
    assert c.get("/api/cans", headers=ha).json() == []


def test_canette_sans_code_barres_recoit_un_code_tire_du_nom(env):
    c, codes = env
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    code = ix.convert.nom_en_13_chiffres("Test Sans Code")
    try:
        r = c.put("/api/cans", json=canette("LOCAL-TEST", nom="test  sans code", categorie="Monster Ultra"), headers=ha)
        assert r.status_code == 200
        assert (r.json()["ean"], r.json()["nom"]) == (code, "Test Sans Code")
        assert fiche(c, hb, code)["categorie"] == "Monster Ultra"
        # Même nom, autre compte : même code, donc la même fiche du Wiki, sans doublon.
        assert c.put("/api/cans", json=canette("LOCAL-AUTRE", nom="Test Sans Code"), headers=hb).json()["ean"] == code
        # Même nom dans la même collection : refusé plutôt qu'écraser la canette existante.
        assert c.put("/api/cans", json=canette("LOCAL-BIS", nom="Test Sans Code"), headers=ha).status_code == 409
    finally:
        with ix.base() as cx:
            cx.execute("DELETE FROM wiki WHERE ean = %s", (code,))


def test_wiki_photo_reservee_au_proprietaire(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", A)
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    c.put("/api/cans", json=canette(nom="Mango"), headers=hb)
    corps = {"photo": PNG_1PX}

    assert c.put("/api/wiki/2000000000015/photo", json=corps).status_code == 401
    assert c.put("/api/wiki/2000000000015/photo", json=corps, headers=hb).status_code == 403
    assert c.delete("/api/wiki/2000000000015/photo", headers=hb).status_code == 403
    assert fiche(c, hb, "2000000000015")["photo"] is None

    r = c.put("/api/wiki/2000000000015/photo", json=corps, headers=ha)
    assert r.status_code == 200 and r.json()["photo"]
    assert c.put("/api/wiki/TEST-INCONNU/photo", json=corps, headers=ha).status_code == 404
    for refusee in ("data:image/svg+xml;base64,PHN2Zy8+", "data:image/png;base64,abc", "pas une image"):
        assert c.put("/api/wiki/2000000000015/photo", json={"photo": refusee}, headers=ha).status_code == 422

    r = c.delete("/api/wiki/2000000000015/photo", headers=ha)
    assert r.status_code == 200 and r.json()["photo"] is None and r.json()["nom"] == "Mango"
    assert c.get("/api/wiki/2000000000015/photo", headers=hb).status_code == 404
    assert c.delete("/api/wiki/TEST-INCONNU/photo", headers=ha).status_code == 404


def test_wiki_photo_servie_a_part(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", A)
    h = connecter(c, codes, A)
    c.put("/api/cans", json=canette(), headers=h)
    c.put("/api/wiki/2000000000015/photo", json={"photo": PNG_1PX}, headers=h)
    r = c.get("/api/wiki/2000000000015/photo", headers=h)
    assert r.status_code == 200 and r.headers["content-type"] == "image/png"
    assert r.content.startswith(b"\x89PNG") and r.headers["x-content-type-options"] == "nosniff"
    c.put("/api/cans", json=canette("2000000000022"), headers=h)  # sans photo
    assert c.get("/api/wiki/2000000000022/photo", headers=h).status_code == 404
    assert c.get("/api/wiki/TEST-INCONNU/photo", headers=h).status_code == 404


def test_wiki_ne_sert_que_des_formats_d_image_surs(env):
    c, codes = env
    h = connecter(c, codes, A)
    c.put("/api/cans", json=canette(), headers=h)
    with ix.base() as cx:  # une ancienne fiche peut encore contenir un format non servi
        cx.execute("UPDATE wiki SET photo = 'data:image/svg+xml;base64,PHN2Zy8+' WHERE ean = '2000000000015'")
    assert c.get("/api/wiki/2000000000015/photo", headers=h).status_code == 404


def test_wiki_modification_reservee_au_proprietaire(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", A)
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    c.put("/api/cans", json=canette(nom="Mango"), headers=hb)
    assert c.get("/api/wiki", headers=ha).json()["peut_editer"] is True
    assert c.get("/api/wiki", headers=hb).json()["peut_editer"] is False

    corps = {
        "nom": "Monster Mango Loco", "volume": "500 ml",
        "categorie": "Monster Ultra", "flavor": "Mango Tropical", "status": "Active", "region": "Global",
        "description": "Boisson énergisante.",
    }
    assert c.put("/api/wiki/2000000000015", json=corps, headers=hb).status_code == 403
    assert fiche(c, hb, "2000000000015")["description"] == ""

    r = c.put("/api/wiki/2000000000015", json=corps, headers=ha)
    assert r.status_code == 200 and r.json()["description"] == "Boisson énergisante."
    assert "edition" not in r.json()
    assert (r.json()["categorie"], r.json()["flavor"], r.json()["status"], r.json()["region"]) == (
        "Monster Ultra", "Mango Tropical", "Active", "Global",
    )
    assert c.get("/api/cans/2000000000015", headers=hb).json()["categorie"] == "Monster Ultra"
    assert fiche(c, hb, "2000000000015")["description"] == "Boisson énergisante."
    assert c.put("/api/wiki/TEST-INCONNU", json=corps, headers=ha).status_code == 404
    assert c.put("/api/wiki/2000000000015", json={"description": "x" * 4001}, headers=ha).status_code == 422
    assert c.put("/api/wiki/2000000000015", json={**corps, "status": "Discontinued"}, headers=ha).status_code == 422


def test_wiki_changement_de_code_barres_suit_les_collections_sans_doublon(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", A)
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    c.put("/api/cans", json=canette(nom="Mango", categorie="Monster Ultra", photo=PNG_1PX), headers=hb)

    corps = {"ean": "2000000000022", "nom": "Mango", "categorie": "Monster Ultra", "volume": "500 ml"}
    assert c.put("/api/wiki/2000000000015", json=corps, headers=hb).status_code == 403
    assert c.put("/api/wiki/2000000000015", json=corps, headers=ha).status_code == 200

    assert fiche(c, hb, "2000000000015") is None
    assert fiche(c, hb, "2000000000022")["nom"] == "Mango"
    assert c.get("/api/cans/2000000000015", headers=hb).status_code == 404
    r = c.get("/api/cans/2000000000022", headers=hb).json()
    assert r["categorie"] == "Monster Ultra" and r["photo_version"]

    c.put("/api/cans", json=canette(nom="Ancien code"), headers=ha)  # l'ancien code ne recrée pas de fiche
    assert fiche(c, hb, "2000000000015") is None


def test_wiki_changement_de_code_barres_garde_les_deux_lignes_d_un_compte(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", A)
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    c.put("/api/cans", json=canette(nom="Ancienne"), headers=hb)
    with ix.base() as cx:
        uid = cx.execute("SELECT id FROM users WHERE email = %s", (B,)).fetchone()["id"]
        cx.execute(
            "INSERT INTO collection (user_id, ean, nom, ajout, maj) VALUES (%s, '2000000000022', 'Déjà là', 'x', 'x')",
            (uid,),
        )
    assert c.put("/api/wiki/2000000000015", json={"ean": "2000000000022", "nom": "M"}, headers=ha).status_code == 200
    noms = {x["ean"]: x["nom"] for x in c.get("/api/cans", headers=hb).json()}
    # Les deux lignes sont gardées ; l'ancien code mène à la fiche qui l'a remplacé, dont le nom est affiché.
    assert noms == {"2000000000015": "M", "2000000000022": "M"}


def test_wiki_fiche_supprimee_ne_revient_que_par_restauration(env, monkeypatch, tmp_path):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", A)
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    c.put("/api/cans", json=canette(nom="Mango"), headers=hb)
    assert c.delete("/api/cans/2000000000015", headers=hb).status_code == 204
    assert c.delete("/api/wiki/2000000000015", headers=ha).status_code == 204
    assert fiche(c, ha, "2000000000015") is None

    # Un nouvel ajout est refusé : la fiche a été retirée volontairement.
    assert c.put("/api/cans", json=canette(nom="Mango 2"), headers=hb).status_code == 409
    assert fiche(c, ha, "2000000000015") is None
    # Une restauration (opération d'administration) remet la canette, et donc sa fiche.
    restaurer(monkeypatch, tmp_path, [{"ean": "2000000000015", "nom": "Mango 3"}], B)
    assert fiche(c, ha, "2000000000015")["nom"] == "Mango 3"


def test_wiki_refuse_code_barres_deja_utilise(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", A)
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    c.put("/api/cans", json=canette(ean="2000000000015", nom="Mango"), headers=hb)
    c.put("/api/cans", json=canette(ean="2000000000022", nom="Monster Ultra"), headers=hb)

    corps = {"ean": "2000000000022", "nom": "Mango", "volume": "", "description": ""}
    r = c.put("/api/wiki/2000000000015", json=corps, headers=ha)
    assert r.status_code == 409
    assert fiche(c, hb, "2000000000015")["nom"] == "Mango"


def test_wiki_suppression_reservee_au_proprietaire_et_refusee_si_possedee(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", A)
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    c.put("/api/cans", json=canette(nom="Mango"), headers=hb)

    assert c.delete("/api/wiki/2000000000015").status_code == 401
    assert c.delete("/api/wiki/2000000000015", headers=hb).status_code == 403
    assert fiche(c, hb, "2000000000015") is not None

    # Encore dans une collection : la fiche ne se supprime pas, et la collection reste intacte.
    assert c.delete("/api/wiki/2000000000015", headers=ha).status_code == 409
    assert fiche(c, hb, "2000000000015") is not None
    assert c.get("/api/cans/2000000000015", headers=hb).status_code == 200
    assert c.delete("/api/wiki/TEST-INCONNU", headers=ha).status_code == 404


def test_wiki_modification_du_proprietaire_survit_a_un_nouvel_ajout(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", A)
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    c.put("/api/cans", json=canette(nom="Mango"), headers=hb)
    c.put("/api/wiki/2000000000015", json={"nom": "Mango Loco", "description": "Texte."}, headers=ha)
    c.put("/api/cans", json=canette(nom="Autre nom"), headers=hb)
    f = fiche(c, hb, "2000000000015")
    assert (f["nom"], f["description"]) == ("Mango Loco", "Texte.")



def test_wiki_amorce_depuis_les_collections_existantes_une_seule_fois(env):
    c, codes = env
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    c.put("/api/cans", json=canette(nom="", volume=""), headers=ha)
    c.put("/api/cans", json=canette(nom="Nommée", volume="500 ml", photo=PNG_1PX, nb=4, notes="privé"), headers=hb)
    c.put("/api/cans", json=canette("LOCAL-AMORCE", nom="Perso"), headers=ha)
    # Simule une base d'avant le Wiki : la table n'existe pas encore, les collections si.
    with ix.connecter() as cx:
        cx.execute("DROP TABLE signalements_membres")
        cx.execute("DROP TABLE messages")
        cx.execute("DROP TABLE echanges")
        cx.execute("DROP TABLE recherches")
        cx.execute("DROP TABLE wiki_moderations")
        cx.execute("DROP TABLE wiki_signalements")
        cx.execute("DROP TABLE wiki_codes")
        cx.execute("DROP TABLE wiki")
        cx.execute("DELETE FROM schema_migrations")
        assert ix.appliquer_migrations(cx) == [v for v, _ in ix.MIGRATIONS]
    with ix.base() as cx:
        r = cx.execute("SELECT * FROM wiki WHERE ean = '2000000000015'").fetchall()
        assert cx.execute("SELECT COUNT(*) AS n FROM wiki WHERE ean = 'LOCAL-AMORCE'").fetchone()["n"] == 0
        assert cx.execute(  # la canette ajoutée sans code-barres a sa fiche, sous le code tiré du nom
            "SELECT COUNT(*) AS n FROM wiki WHERE ean = %s", (ix.convert.nom_en_13_chiffres("Perso"),)
        ).fetchone()["n"] == 1
    assert len(r) == 1 and r[0]["nom"] == "Nommée" and r[0]["photo"] is None  # les photos restent privées
    assert "privé" not in str(r) and "nb" not in r[0]

    # Une fois la table remplie, un redémarrage ne ré-importe plus rien.
    with ix.connecter() as cx:
        cx.execute("INSERT INTO wiki (ean, cree, maj) VALUES ('2000000000022', 'x', 'x')")
        cx.execute("DELETE FROM wiki WHERE ean = '2000000000015'")
        assert ix.appliquer_migrations(cx) == []
        assert cx.execute("SELECT COUNT(*) AS n FROM wiki WHERE ean = '2000000000015'").fetchone()["n"] == 0


def test_api_refuse_une_base_non_migree_sans_la_modifier(env, monkeypatch):
    c, codes = env
    h = connecter(c, codes, A)
    with ix.connecter() as cx:
        cx.execute("DELETE FROM schema_migrations WHERE version = %s", (ix.MIGRATIONS[-1][0],))
    monkeypatch.setattr(ix, "_schema_pret", False)
    try:
        r = c.get("/api/cans", headers=h)
        assert r.status_code == 503 and "mettre à jour" in r.json()["detail"]
    finally:
        with ix.connecter() as cx:
            assert ix.appliquer_migrations(cx) == [ix.MIGRATIONS[-1][0]]


def test_une_preview_vercel_met_sa_base_a_jour_seule(env, monkeypatch):
    c, codes = env
    h = connecter(c, codes, A)
    with ix.connecter() as cx:
        cx.execute("DELETE FROM schema_migrations WHERE version = %s", (ix.MIGRATIONS[-1][0],))
    monkeypatch.setattr(ix, "_schema_pret", False)
    monkeypatch.setenv("VERCEL_ENV", "preview")
    monkeypatch.setenv("SM_MIGRATION_AUTO", "1")
    assert c.get("/api/cans", headers=h).status_code == 200
    with ix.connecter() as cx:
        v = cx.execute("SELECT MAX(version) AS v FROM schema_migrations").fetchone()["v"]
    assert v == ix.MIGRATIONS[-1][0]


def test_une_preview_sans_sm_migration_auto_ne_migre_pas(env, monkeypatch):
    """Preview qui partage la base de production : elle ne doit pas la migrer d'elle-même."""
    c, codes = env
    h = connecter(c, codes, A)
    with ix.connecter() as cx:
        cx.execute("DELETE FROM schema_migrations WHERE version = %s", (ix.MIGRATIONS[-1][0],))
    monkeypatch.setattr(ix, "_schema_pret", False)
    monkeypatch.setenv("VERCEL_ENV", "preview")
    monkeypatch.delenv("SM_MIGRATION_AUTO", raising=False)
    try:
        assert c.get("/api/cans", headers=h).status_code == 503
        with ix.connecter() as cx:
            v = cx.execute("SELECT MAX(version) AS v FROM schema_migrations").fetchone()["v"]
        assert v == ix.MIGRATIONS[-1][0] - 1
    finally:
        with ix.connecter() as cx:
            assert ix.appliquer_migrations(cx) == [ix.MIGRATIONS[-1][0]]


def test_la_production_ne_migre_jamais_seule(env, monkeypatch):
    c, codes = env
    h = connecter(c, codes, A)
    with ix.connecter() as cx:
        cx.execute("DELETE FROM schema_migrations WHERE version = %s", (ix.MIGRATIONS[-1][0],))
    monkeypatch.setattr(ix, "_schema_pret", False)
    monkeypatch.setenv("VERCEL_ENV", "production")
    monkeypatch.setenv("SM_MIGRATION_AUTO", "1")  # sans effet en production
    try:
        assert c.get("/api/cans", headers=h).status_code == 503
    finally:
        with ix.connecter() as cx:
            assert ix.appliquer_migrations(cx) == [ix.MIGRATIONS[-1][0]]


def test_une_seule_connexion_par_requete(env, monkeypatch):
    c, codes = env
    h = connecter(c, codes, A)
    vraie, appels = ix.psycopg.connect, []
    monkeypatch.setattr(ix.psycopg, "connect", lambda *a, **k: appels.append(1) or vraie(*a, **k))

    assert c.get("/api/cans").status_code == 401 and appels == []
    assert c.get("/api/cans", headers=h).status_code == 200 and len(appels) == 1
    appels.clear()
    assert c.put("/api/cans", json=canette(), headers=h).status_code == 200 and len(appels) == 1
    assert c.delete("/api/cans/2000000000099", headers=h).status_code == 404
    assert c.get("/api/cans", headers={"Authorization": "Bearer faux"}).status_code == 401


@pytest.mark.parametrize(
    ("saisi", "attendu"),
    [
        ("monster energy ultra white", "Monster Energy Ultra White"),
        ("  monster   lo-carb ", "Monster Lo-Carb"),
        ("pipeline punch (USA)", "Pipeline Punch (USA)"),
        ("", ""),
    ],
)
def test_nom_majuscule_a_chaque_mot(saisi, attendu):
    assert ix.formater_nom(saisi) == attendu
    assert ix.Canette(ean="1", nom=saisi).nom == attendu
    assert ix.FicheWiki(nom=saisi).nom == attendu


def test_la_collection_reprend_les_infos_du_wiki(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", A)
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    c.put("/api/cans", json=canette(nom="Mango", volume="500 ml", photo=PNG_1PX, notes="à moi"), headers=hb)
    perso = c.get("/api/cans/2000000000015", headers=hb).json()
    assert perso["dans_wiki"] and perso["photo_wiki"]  # la photo envoyée est devenue celle de la fiche

    corps = {"nom": "Mango Loco", "volume": "473 ml", "description": "Texte du Wiki."}
    assert c.put("/api/wiki/2000000000015", json=corps, headers=ha).status_code == 200

    r = c.get("/api/cans/2000000000015", headers=hb).json()
    assert (r["nom"], r["volume"], r["description"], r["notes"]) == ("Mango Loco", "473 ml", "Texte du Wiki.", "à moi")
    assert r["photo_wiki"] and r["photo_version"].startswith("wiki-")
    assert c.get("/api/cans", headers=hb).json()[0]["nom"] == "Mango Loco"
    assert c.patch("/api/cans/2000000000015/nb", json={"delta": 1}, headers=hb).json()["nom"] == "Mango Loco"
    assert c.get("/api/cans/2000000000015/photo", headers=hb).status_code == 200

    # Photo du Wiki retirée par le propriétaire : la photo personnelle, conservée, revient.
    assert c.delete("/api/wiki/2000000000015/photo", headers=ha).status_code == 200
    r = c.get("/api/cans/2000000000015", headers=hb).json()
    assert r["photo_version"] and not r["photo_wiki"]


def test_migration_cree_la_fiche_des_canettes_hors_wiki(env):
    c, codes = env
    ha = connecter(c, codes, A)
    c.put("/api/cans", json=canette(nom="Mango"), headers=ha)
    with ix.base() as cx:
        uid = cx.execute("SELECT id FROM users WHERE email = %s", (A,)).fetchone()["id"]
        cx.execute(  # ancienne canette privée, d'avant la règle « tout est dans le Wiki »
            "INSERT INTO collection (user_id, ean, nom, photo, ajout, maj) VALUES (%s, 'LOCAL-ANCIENNE', 'Perso', %s, 'x', 'x')",
            (uid, PNG_1PX),
        )
        cx.execute("DELETE FROM wiki WHERE ean = '2000000000015'")
        cx.execute("INSERT INTO wiki_exclus (ean, exclu) VALUES ('2000000000015', 'x') ON CONFLICT DO NOTHING")
        cx.execute(ix.FICHES_MANQUANTES)
        cx.execute(ix.FICHES_MANQUANTES)  # sans effet la seconde fois
        assert cx.execute("SELECT COUNT(*) AS n FROM wiki_exclus WHERE ean = '2000000000015'").fetchone()["n"] == 0
        assert cx.execute("SELECT COUNT(*) AS n FROM collection WHERE user_id = %s", (uid,)).fetchone()["n"] == 2
    assert fiche(c, ha, "2000000000015")["nom"] == "Mango"
    ancienne = fiche(c, ha, "LOCAL-ANCIENNE")
    assert ancienne["nom"] == "Perso" and ancienne["photo"] is None  # les anciennes photos privées le restent


def test_un_ancien_code_mene_a_la_fiche_qui_l_a_remplace(env, monkeypatch):
    c, codes = env
    _oublier_codes_reels()
    monkeypatch.setenv("OWNER_EMAIL", A)
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    interne = ix.convert.nom_en_13_chiffres("Test Redirection")
    try:
        assert c.put("/api/cans", json=canette("LOCAL-X", nom="Test Redirection"), headers=ha).json()["ean"] == interne
        assert c.post(f"/api/wiki/{interne}/code-barres", json={"ean": REELS[0]}, headers=ha).json()["ean"] == REELS[0]
        # Même nom ajouté sans code-barres par un autre compte : il rejoint la fiche, sans doublon.
        r = c.put("/api/cans", json=canette("LOCAL-Y", nom="Test Redirection"), headers=hb)
        assert r.status_code == 200 and r.json()["ean"] == REELS[0]
        assert fiche(c, hb, interne) is None
        assert c.delete(f"/api/wiki/{REELS[0]}", headers=ha).status_code == 409
    finally:
        with ix.base() as cx:
            cx.execute("DELETE FROM wiki_exclus WHERE ean = %s", (interne,))
        _oublier_codes_reels()


def test_le_mail_du_code_a_une_version_html_et_texte(monkeypatch):
    envoye = {}

    class Reponse:
        def close(self):
            pass

    def faux_urlopen(req, timeout):
        envoye.update(json.loads(req.data))
        return Reponse()

    monkeypatch.setenv("RESEND_API_KEY", "cle-de-test")
    monkeypatch.setenv("SITE_URL", "https://exemple.test/")
    monkeypatch.setattr(ix.urllib.request, "urlopen", faux_urlopen)
    ix.envoyer_code("test-a@example.com", "482913")

    assert envoye["to"] == ["test-a@example.com"] and "482913" in envoye["subject"]
    assert "482913" in envoye["text"] and "10 minutes" in envoye["text"]
    html = envoye["html"]
    # Le code est affiché chiffre par chiffre ; le logo et le lien pointent vers le site, sans double barre.
    assert all(f">{c}</div>" in html for c in "482913")
    assert 'src="https://exemple.test/images/logo-mail.png"' in html and "//images" not in html
    assert "<style" not in html  # styles sur chaque balise : Gmail ignore les feuilles de style


def test_provenance_anonyme_visible_du_seul_proprietaire(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", A)
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    c.put("/api/cans", json=canette(nom="Mango"), headers=hb)
    code = ix.convert.nom_en_13_chiffres("Test Provenance")
    try:
        c.put("/api/cans", json=canette("LOCAL-PROV", nom="Test Provenance"), headers=hb)
        assert "provenance" not in fiche(c, hb, "2000000000015")  # un autre compte ne la voit pas
        p = fiche(c, ha, "2000000000015")["provenance"]
        assert p["source"] == "code-barres" and p["cree"] and p["corrigee"] is None
        assert fiche(c, ha, code)["provenance"]["source"] == "sans-code"

        r = c.put("/api/wiki/2000000000015", json={"nom": "Mango Loco"}, headers=ha).json()
        assert r["provenance"]["source"] == "code-barres" and r["provenance"]["corrigee"]
        # Aucune trace du compte : la table wiki n'a pas de colonne d'auteur.
        with ix.base() as cx:
            cols = {x["column_name"] for x in cx.execute(
                "SELECT column_name FROM information_schema.columns WHERE table_name IN ('wiki', 'wiki_signalements')"
            ).fetchall()}
        assert not cols & {"user_id", "email", "auteur"}
    finally:
        with ix.base() as cx:
            cx.execute("DELETE FROM wiki WHERE ean = %s", (code,))


def test_signaler_une_fiche_et_traiter_le_signalement(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", A)
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    c.put("/api/cans", json=canette(nom="Mango"), headers=hb)

    assert c.post("/api/wiki/2000000000015/signalement", json={"motif": "Mauvais"}).status_code == 401
    assert c.post("/api/wiki/2000000000015/signalement", json={"motif": " x "}, headers=hb).status_code == 422
    assert c.post("/api/wiki/TEST-INCONNU/signalement", json={"motif": "Erreur"}, headers=hb).status_code == 404
    r = c.post("/api/wiki/2000000000015/signalement", json={"motif": "  Mauvais   volume : 473 ml "}, headers=hb)
    assert r.status_code == 201

    assert "signalements" not in fiche(c, hb, "2000000000015")  # réservé au propriétaire
    sig = fiche(c, ha, "2000000000015")["signalements"]
    assert len(sig) == 1 and sig[0]["motif"] == "Mauvais volume : 473 ml"

    assert c.post(f"/api/wiki/signalements/{sig[0]['id']}/traite", headers=hb).status_code == 403
    r = c.post(f"/api/wiki/signalements/{sig[0]['id']}/traite", headers=ha)
    assert r.status_code == 200 and r.json()["signalements"] == []
    assert c.post(f"/api/wiki/signalements/{sig[0]['id']}/traite", headers=ha).status_code == 404


def _rechercher(c, h, **params):
    r = c.get("/api/wiki/recherche", params=params, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


def test_recherche_catalogue_par_nom_saveur_pays_gamme_et_code(env, monkeypatch):
    c, codes = env
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    c.put("/api/cans", json=canette("2000000000015", nom="Mango Loco", flavor="Mangue Passion", categorie="Juiced/Punch Monster",
                                     region="Europe", notes="note très privée", nb=7), headers=ha)
    c.put("/api/cans", json=canette("2000000000022", nom="Ultra Rosà", categorie="Monster Ultra", region="US"), headers=ha)
    c.put("/api/cans", json=canette("2000000000039", nom="Pipeline Punch", categorie="Juiced/Punch Monster", region="US"), headers=ha)

    assert c.get("/api/wiki/recherche").status_code == 401
    noms = lambda r: [f["nom"] for f in r["fiches"]]
    # B ne possède rien : la recherche porte sur le catalogue, pas sur les collections.
    assert noms(_rechercher(c, hb, q="mango")) == ["Mango Loco"]
    assert noms(_rechercher(c, hb, q="ROSA")) == ["Ultra Rosà"]  # sans accents ni majuscules
    assert noms(_rechercher(c, hb, q="passion")) == ["Mango Loco"]  # par la saveur
    assert noms(_rechercher(c, hb, q="2000000000022")) == ["Ultra Rosà"]  # par le code-barres
    assert noms(_rechercher(c, hb, q="juiced us")) == ["Pipeline Punch"]  # chaque mot doit correspondre
    assert noms(_rechercher(c, hb, categorie="Juiced/Punch Monster", tri="nom")) == ["Mango Loco", "Pipeline Punch"]
    assert noms(_rechercher(c, hb, region="US", categorie="Monster Ultra")) == ["Ultra Rosà"]
    c.put("/api/cans", json=canette("2000000000046", nom="Sans Gamme"), headers=ha)
    monkeypatch.setenv("OWNER_EMAIL", A)
    sans = noms(_rechercher(c, ha, sans_categorie="true", par_page=60))
    assert "Sans Gamme" in sans and not {"Mango Loco", "Ultra Rosà", "Pipeline Punch"} & set(sans)
    tout = noms(_rechercher(c, hb, sans_categorie="true", par_page=60))  # ignoré pour un membre
    assert {"Mango Loco", "Ultra Rosà", "Pipeline Punch", "Sans Gamme"} <= set(tout)
    assert noms(_rechercher(c, hb, q="100%_")) == []  # % et _ ne sont pas des jokers

    r = _rechercher(c, hb, q="mango")
    assert r["total_catalogue"] >= 3 and r["total"] == 1 and r["pages"] == 1
    fiche_trouvee = r["fiches"][0]
    assert "note" not in str(fiche_trouvee) and "nb" not in fiche_trouvee and "etat" not in fiche_trouvee


def test_recherche_paginee_et_suggestions(env):
    c, codes = env
    h = connecter(c, codes, A)
    for i in range(5):
        code = ix.convert.nom_en_13_chiffres(f"Test Pagination {i}")
        c.put("/api/cans", json=canette(f"LOCAL-P{i}", nom=f"Test Pagination {i}"), headers=h)
    try:
        p1 = _rechercher(c, h, q="pagination", tri="nom", par_page=2)
        p3 = _rechercher(c, h, q="pagination", tri="nom", par_page=2, page=3)
        assert (p1["total"], p1["pages"], len(p1["fiches"])) == (5, 3, 2)
        assert [f["nom"] for f in p3["fiches"]] == ["Test Pagination 4"]
        assert _rechercher(c, h, q="pagination", par_page=2, page=9)["fiches"] == []
        assert c.get("/api/wiki/recherche", params={"par_page": 500}, headers=h).status_code == 422

        r = _rechercher(c, h, q="paginatoin")  # faute de frappe : rien, mais des noms proches
        assert r["total"] == 0 and r["suggestions"] and all("Pagination" in n for n in r["suggestions"])
        assert _rechercher(c, h, q="zzzzqqq")["suggestions"] == []
    finally:
        with ix.base() as cx:
            cx.execute("DELETE FROM wiki WHERE nom LIKE 'Test Pagination %'")


def test_recherche_des_fiches_signalees_reservee_au_proprietaire(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", A)
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    c.put("/api/cans", json=canette(nom="Mango"), headers=hb)
    c.put("/api/cans", json=canette("2000000000022", nom="Monster Ultra"), headers=hb)
    c.post("/api/wiki/2000000000015/signalement", json={"motif": "Mauvais nom"}, headers=hb)

    r = _rechercher(c, ha, signalees="true")
    assert r["signalees"] == 1 and [f["ean"] for f in r["fiches"]] == ["2000000000015"]
    r = _rechercher(c, hb, signalees="true")  # ignoré pour un autre compte
    assert r["signalees"] == 0 and len(r["fiches"]) >= 2



def test_une_fiche_creee_par_un_membre_est_a_verifier(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", A)
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    c.put("/api/cans", json=canette("2000000000015", nom="Mango"), headers=hb)
    c.put("/api/cans", json=canette("2000000000022", nom="Monster Ultra"), headers=ha)
    assert "moderation" not in fiche(c, hb, "2000000000015")  # statut réservé au propriétaire
    assert fiche(c, ha, "2000000000015")["moderation"] == "en_attente"
    assert fiche(c, ha, "2000000000022")["moderation"] == "acceptee"  # créée par le propriétaire
    # Un autre ajout de la même canette ne change pas le statut.
    c.put("/api/cans", json=canette("2000000000015", nom="Mango"), headers=ha)
    assert fiche(c, ha, "2000000000015")["moderation"] == "en_attente"


def test_proposer_une_canette_sans_l_ajouter_a_sa_collection(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", A)
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    corps = {"ean": "2000000000015", "nom": "mango loco", "region": "Europe", "flavor": "Mangue", "volume": "500 ml",
             "photo": PNG_1PX}
    assert c.post("/api/wiki/propositions", json=corps).status_code == 401
    r = c.post("/api/wiki/propositions", json=corps, headers=hb)
    assert r.status_code == 201
    f = r.json()
    assert (f["nom"], f["region"]) == ("Mango Loco", "Europe") and f["photo"] and "moderation" not in f
    assert fiche(c, ha, "2000000000015")["moderation"] == "en_attente"
    assert c.get("/api/cans", headers=hb).json() == []  # proposer n'ajoute pas à la collection

    assert c.post("/api/wiki/propositions", json=corps, headers=hb).status_code == 409  # même code-barres
    assert c.post("/api/wiki/propositions", json={"ean": "123", "nom": "X"}, headers=hb).status_code == 422
    # Nom très proche d'une fiche existante : confirmation demandée, puis acceptée.
    proche = {"nom": "Mango Loko"}
    r = c.post("/api/wiki/propositions", json=proche, headers=hb)
    assert r.status_code == 409 and "Mango Loco" in r.json()["detail"]
    code = ix.convert.nom_en_13_chiffres("Mango Loko")
    try:
        r = c.post("/api/wiki/propositions", json={**proche, "confirmer_doublon": True}, headers=hb)
        assert r.status_code == 201 and r.json()["ean"] == code  # sans code-barres : code tiré du nom
        # Proposée par le propriétaire : acceptée d'emblée.
        r = c.post("/api/wiki/propositions", json={"ean": "2000000000022", "nom": "Pipeline"}, headers=ha)
        assert r.json()["moderation"] == "acceptee"
    finally:
        with ix.base() as cx:
            cx.execute("DELETE FROM wiki WHERE ean = %s", (code,))


def test_moderation_accepter_refuser_et_historique(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", A)
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    c.put("/api/cans", json=canette("2000000000015", nom="Mango"), headers=hb)
    url = "/api/wiki/2000000000015/moderation"
    assert c.post(url, json={"decision": "acceptee"}, headers=hb).status_code == 403
    assert c.post("/api/wiki/TEST-INCONNU/moderation", json={"decision": "acceptee"}, headers=ha).status_code == 404
    assert c.post(url, json={"decision": "peut-etre"}, headers=ha).status_code == 422

    r = c.post(url, json={"decision": "refusee", "motif": "  Doublon de   Mango Loco "}, headers=ha).json()
    assert r["moderation"] == "refusee" and r["moderations"][-1]["motif"] == "Doublon de Mango Loco"
    # Refusée : absente du catalogue des membres (liste, recherche), toujours visible du propriétaire…
    assert fiche(c, hb, "2000000000015") is None
    assert all(f["ean"] != "2000000000015" for f in _rechercher(c, hb, q="mango")["fiches"])
    assert fiche(c, ha, "2000000000015")["moderation"] == "refusee"
    # … et la collection du membre la garde.
    assert c.get("/api/cans/2000000000015", headers=hb).json()["nom"] == "Mango"

    r = c.post(url, json={"decision": "acceptee"}, headers=ha).json()
    assert r["moderation"] == "acceptee" and [m["decision"] for m in r["moderations"]] == ["refusee", "acceptee"]
    assert "moderations" not in fiche(c, hb, "2000000000015")  # historique réservé au propriétaire

    c.put("/api/cans", json=canette("2000000000022", nom="Monster Ultra"), headers=hb)
    r = _rechercher(c, ha, a_verifier="true", par_page=60)
    eans = [f["ean"] for f in r["fiches"]]
    assert "2000000000022" in eans and "2000000000015" not in eans and r["a_verifier"] == len(eans)
    assert all(f["moderation"] == "en_attente" for f in r["fiches"])


# --- Fiches normalisées (issue #5) ----------------------------------------------------


def test_normaliser_volume():
    n = ix.normaliser_volume
    assert [n("500"), n(" 500ml "), n("355 ML"), n("16 oz"), n("16 fl oz"), n("")] == [
        "500 ml", "500 ml", "355 ml", "473 ml", "473 ml", ""]
    assert n("grand") is None and n("5") is None and n("9999") is None


def test_listes_controlees_identiques_au_front():
    """Catégories, pays et variantes : mêmes valeurs dans l'API et dans src/categories.ts."""
    import re
    from pathlib import Path
    ts = (Path(__file__).resolve().parent.parent / "src" / "categories.ts").read_text()

    def liste(nom):
        bloc = re.search(rf"export const {nom} = \[(.*?)\] as const", ts, re.S).group(1)
        return tuple(re.findall(r"'([^']+)'", bloc))

    assert liste("CATEGORIES") == ix.CATEGORIES
    assert liste("REGIONS") == ix.REGIONS
    assert liste("VARIANTES") == ix.VARIANTES


def test_fiche_champs_controles(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", A)
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    c.put("/api/cans", json=canette(nom="Mango"), headers=hb)
    url = "/api/wiki/2000000000015"
    base = {"nom": "Mango Loco", "categorie": "Juiced/Punch Monster", "region": "Europe", "flavor": "Mangue", "variante": "Zero Sugar"}
    r = c.put(url, json={**base, "volume": "500"}, headers=ha)
    assert r.status_code == 200 and r.json()["volume"] == "500 ml" and r.json()["a_reprendre"] == []
    f = fiche(c, hb, "2000000000015")
    assert (f["volume"], f["variante"], f["flavor"]) == ("500 ml", "Zero Sugar", "Mangue")  # visible des membres
    r = c.put(url, json={**base, "volume": "grand"}, headers=ha)
    assert r.status_code == 422 and r.json()["detail"].startswith("volume attendu en ml")
    for mauvais in ({"volume": "grand"}, {"volume": "5"}, {"flavor": "x" * 61}, {"categorie": "Inconnue"},
                    {"region": "Mars"}, {"variante": "Géante"}):
        assert c.put(url, json={**base, **mauvais}, headers=ha).status_code == 422, mauvais
    assert c.put(url, json={**base, "volume": "", "variante": ""}, headers=ha).json()["variante"] == ""


def test_ajout_depuis_la_collection_normalise_sans_bloquer(env):
    c, codes = env
    h = connecter(c, codes, A)
    # Une ancienne appli encore en cache envoie un volume nu ou illisible : accepté, mis au format si possible.
    assert c.put("/api/cans", json=canette("2000000000015", nom="Mango", volume="500", variante="Shot"),
                 headers=h).status_code == 200
    assert c.put("/api/cans", json=canette("2000000000022", nom="Monster Ultra", volume="un grand", variante="Géante"),
                 headers=h).status_code == 200
    f1, f2 = fiche(c, h, "2000000000015"), fiche(c, h, "2000000000022")
    assert (f1["volume"], f1["variante"]) == ("500 ml", "Shot")
    assert (f2["volume"], f2["variante"]) == ("un grand", "")
    assert next(x for x in c.get("/api/cans", headers=h).json() if x["ean"] == "2000000000015")["variante"] == "Shot"


def test_proposition_champs_controles(env):
    c, codes = env
    h = connecter(c, codes, A)
    corps = {"nom": "Ultra Fiesta", "volume": "355 ml", "variante": "Édition limitée", "region": "US"}
    assert c.post("/api/wiki/propositions", json={**corps, "volume": "beaucoup"}, headers=h).status_code == 422
    r = c.post("/api/wiki/propositions", json=corps, headers=h)
    assert r.status_code == 201 and (r.json()["volume"], r.json()["variante"]) == ("355 ml", "Édition limitée")


def test_recherche_par_variante_et_suggestions_de_saveurs(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", A)
    h = connecter(c, codes, A)
    c.put("/api/cans", json=canette("2000000000015", nom="Vanilla Espresso", flavor="Vanille", variante="Shot"), headers=h)
    c.put("/api/cans", json=canette("2000000000022", nom="Ultra Vanille", flavor="Vanille"), headers=h)
    c.put("/api/cans", json=canette("2000000000039", nom="Mango", flavor="Mangue"), headers=h)
    noms = lambda r: [f["nom"] for f in r["fiches"]]
    assert noms(_rechercher(c, h, variante="Shot")) == ["Vanilla Espresso"]
    assert "Vanilla Espresso" in noms(_rechercher(c, h, q="shot"))  # la variante entre dans la recherche
    assert c.get("/api/wiki/saveurs").status_code == 401
    saveurs = c.get("/api/wiki/saveurs", headers=h).json()
    assert saveurs.index("Vanille") < saveurs.index("Mangue")  # la plus fréquente d'abord


def test_migration_14_normalise_les_anciennes_fiches_sans_perte(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", A)
    h = connecter(c, codes, A)
    longue = "Sucré et salé, avec une pointe de vanille onctueuse et une finale caramel."
    anciennes = [
        ("2000000000015", "Monster Energy Zero Sugar Vanilla Shot", "500", longue, "", "Active"),
        ("2000000000022", "Monster VR46 Rossi", "355ml", longue, "Déjà une description", "Discontinued"),
        ("2000000000039", "Monster Ultra White", "un grand", "Agrumes", "", ""),
        ("2000000000046", "Monster Energy X McLaren", "", "", "", ""),
    ]
    with ix.connecter() as cx:
        for ean, nom, volume, flavor, description, status in anciennes:
            cx.execute("INSERT INTO wiki (ean, nom, volume, flavor, description, status, cree, maj) "
                       "VALUES (%s, %s, %s, %s, %s, %s, 'x', 'x')", (ean, nom, volume, flavor, description, status))
        cx.execute("UPDATE wiki SET variante = '' WHERE ean LIKE '200000000%'")
        cx.execute("DROP TABLE IF EXISTS sauvegarde_migration_14")
        cx.execute("DELETE FROM schema_migrations WHERE version = 14")
        assert ix.appliquer_migrations(cx) == [14]
        sauvegarde = {r["ean"]: r for r in cx.execute(
            "SELECT * FROM sauvegarde_migration_14 WHERE source = 'wiki' AND ean LIKE '200000000%'").fetchall()}
    assert sauvegarde["2000000000015"]["volume"] == "500" and sauvegarde["2000000000015"]["flavor"] == longue
    fiches = {f["ean"]: f for f in _rechercher(c, h, q="200000000", par_page=60)["fiches"]}
    shot, vr46, ultra, mclaren = (fiches[e] for e, *_ in anciennes)
    assert (shot["volume"], shot["flavor"], shot["description"], shot["variante"]) == ("500 ml", "", longue, "Shot")
    # Description déjà remplie : la saveur longue reste, signalée à reprendre.
    assert (vr46["volume"], vr46["flavor"], vr46["status"], vr46["variante"]) == ("355 ml", longue, "Stop", "Collaboration")
    assert vr46["a_reprendre"] == ["saveur"]
    assert (ultra["volume"], ultra["a_reprendre"], ultra["variante"]) == ("un grand", ["volume"], "")
    assert mclaren["variante"] == "Collaboration"
    # Les anciennes fiches restent modifiables et valides.
    r = c.put("/api/wiki/2000000000039", json={"nom": "Monster Ultra White", "volume": "500"}, headers=h)
    assert r.status_code == 200 and r.json()["a_reprendre"] == []


def test_migration_15_complete_les_variantes_vides(env):
    c, codes = env
    h = connecter(c, codes, A)
    with ix.connecter() as cx:
        for ean, nom, variante in [("2000000000015", "Monster Energy Limited Edition Gold", ""),
                                   ("2000000000022", "Monster Mango Édition Limitée", ""),
                                   ("2000000000039", "Monster Ultra White", ""),
                                   ("2000000000046", "Monster Energy Zero Sugar", "Zero Sugar"),
                                   ("2000000000053", "", "")]:
            cx.execute("INSERT INTO wiki (ean, nom, variante, cree, maj) VALUES (%s, %s, %s, 'x', 'x')", (ean, nom, variante))
        cx.execute("DELETE FROM schema_migrations WHERE version = 15")
        assert ix.appliquer_migrations(cx) == [15]
        lignes = cx.execute("SELECT ean, variante FROM wiki WHERE ean LIKE '200000000%'").fetchall()
    variantes = {r["ean"]: r["variante"] for r in lignes}
    assert variantes == {"2000000000015": "Édition limitée", "2000000000022": "Édition limitée",
                         "2000000000039": "Standard", "2000000000046": "Zero Sugar", "2000000000053": ""}


# --- Échanges, étape 1 : doubles et recherchées ------------------------------------------


def test_doubles_comptes_sur_la_fiche_sans_dire_qui(env):
    c, codes = env
    ha, hb, hc = connecter(c, codes, A), connecter(c, codes, B), connecter(c, codes, "test-c@example.com")
    c.put("/api/cans", json=canette(nom="Mango", nb=3), headers=ha)
    c.put("/api/cans", json=canette(nom="Mango", nb=1), headers=hb)  # un seul exemplaire : pas de double
    # Partage activé par défaut : les doubles de A comptent d'office, sans rien proposer canette par canette.
    f = fiche(c, hc, "2000000000015")
    assert f["doubles"] == 1 and A not in str(f) and B not in str(f)
    c.patch("/api/cans/2000000000015/nb", json={"delta": -2}, headers=ha)  # plus qu'un exemplaire
    assert fiche(c, hc, "2000000000015")["doubles"] == 0
    c.patch("/api/cans/2000000000015/nb", json={"delta": 1}, headers=ha)
    assert fiche(c, hc, "2000000000015")["doubles"] == 1
    # L'ancienne route de proposition par canette n'existe plus.
    assert c.patch("/api/cans/2000000000015/echange", json={"echange": True}, headers=ha).status_code in (404, 405)


def test_canette_recherchee_puis_trouvee(env):
    c, codes = env
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    c.put("/api/cans", json=canette(nom="Mango"), headers=ha)
    url = "/api/wiki/2000000000015/recherche"
    assert c.post(url).status_code == 401
    assert c.post("/api/wiki/TEST-INCONNU/recherche", headers=hb).status_code == 404
    assert c.post(url, headers=ha).status_code == 409  # déjà dans sa collection
    r = c.post(url, headers=hb)
    assert r.status_code == 200 and r.json()["je_cherche"] is True and r.json()["recherches"] == 1
    assert c.post(url, headers=hb).json()["recherches"] == 1  # deux fois : compté une seule fois
    assert fiche(c, ha, "2000000000015")["recherches"] == 1
    assert fiche(c, ha, "2000000000015")["je_cherche"] is False  # propre à chaque compte
    assert fiche(c, ha, "2000000000015")["je_possede"] is True and fiche(c, hb, "2000000000015")["je_possede"] is False
    resultat = _rechercher(c, hb, je_cherche="true")
    assert [f["ean"] for f in resultat["fiches"]] == ["2000000000015"] and resultat["je_cherche"] == 1
    assert _rechercher(c, ha, je_cherche="true")["fiches"] == []
    # La collection de A montre combien la cherchent.
    assert c.get("/api/cans/2000000000015", headers=ha).json()["recherches"] == 1
    # B l'ajoute à sa collection : elle n'est plus recherchée.
    c.put("/api/cans", json=canette(nom="Mango"), headers=hb)
    assert fiche(c, ha, "2000000000015")["recherches"] == 0
    # Retirer une recherche
    c.delete("/api/cans/2000000000015", headers=hb)
    c.post(url, headers=hb)
    r = c.delete(url, headers=hb)
    assert r.status_code == 200 and r.json()["je_cherche"] is False and r.json()["recherches"] == 0


def test_filtre_doubles_disponibles(env):
    c, codes = env
    ha = connecter(c, codes, A)
    c.put("/api/cans", json=canette("2000000000015", nom="Mango", nb=2), headers=ha)
    c.put("/api/cans", json=canette("2000000000022", nom="Monster Ultra", nb=1), headers=ha)
    assert [f["ean"] for f in _rechercher(c, ha, doubles="true", par_page=60)["fiches"]] == ["2000000000015"]


def test_recherches_suivent_le_compte_et_la_fiche(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", A)
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    c.put("/api/cans", json=canette("2000000000015", nom="Mango"), headers=ha)
    c.delete("/api/cans/2000000000015", headers=ha)
    c.post("/api/wiki/2000000000015/recherche", headers=hb)
    # Le code-barres de la fiche change : la recherche suit.
    c.put("/api/wiki/2000000000015", json={"ean": "2000000000022", "nom": "Mango"}, headers=ha)
    assert fiche(c, hb, "2000000000022")["je_cherche"] is True
    # Fiche supprimée : la recherche disparaît avec elle.
    assert c.delete("/api/wiki/2000000000022", headers=ha).status_code == 204
    with ix.base() as cx:
        assert cx.execute("SELECT COUNT(*) AS n FROM recherches").fetchone()["n"] == 0
    # Compte supprimé : ses recherches aussi.
    c.put("/api/cans", json=canette("2000000000039", nom="Monster Ultra"), headers=ha)
    c.delete("/api/cans/2000000000039", headers=ha)
    c.post("/api/wiki/2000000000039/recherche", headers=hb)
    assert supprimer(c, hb, B).status_code == 200
    assert fiche(c, ha, "2000000000039")["recherches"] == 0  # masquée pendant le délai
    assert _purger(B) == 1
    with ix.base() as cx:
        assert cx.execute("SELECT COUNT(*) AS n FROM recherches").fetchone()["n"] == 0


def test_partage_des_doublons_desactive_dans_les_reglages(env):
    c, codes = env
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    c.put("/api/cans", json=canette(nom="Mango", nb=3), headers=ha)
    assert fiche(c, hb, "2000000000015")["doubles"] == 1
    assert c.patch("/api/auth/partage-doubles", json={"echange": False}).status_code == 401
    r = c.patch("/api/auth/partage-doubles", json={"echange": False}, headers=ha)
    assert r.status_code == 200 and r.json() == {"partage_doubles": False}
    assert c.get("/api/auth/moi", headers=ha).json()["partage_doubles"] is False
    # Les fiches du Wiki portent le réglage du compte connecté (le bloc Échanges y est alors masqué).
    assert fiche(c, ha, "2000000000015")["partage_doubles"] is False
    assert fiche(c, hb, "2000000000015")["partage_doubles"] is True
    # Plus rien n'est compté ni trouvé par le filtre.
    assert fiche(c, hb, "2000000000015")["doubles"] == 0
    assert _rechercher(c, hb, doubles="true", par_page=60)["fiches"] == []
    canette_a = c.get("/api/cans/2000000000015", headers=ha).json()
    assert canette_a["partage_doubles"] is False
    # Réactivé : tous les doubles réapparaissent.
    c.patch("/api/auth/partage-doubles", json={"echange": True}, headers=ha)
    assert fiche(c, hb, "2000000000015")["doubles"] == 1


# --- Échanges, étape 2 : mise en relation et messagerie ----------------------------------------


C = "test-c@example.com"


def _echanges(c, h):
    r = c.get("/api/echanges", headers=h)
    assert r.status_code == 200
    return r.json()


def _mise_en_relation(c, codes, nb=2):
    """A a Mango en double, B le cherche."""
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    c.put("/api/cans", json=canette(nom="Mango", nb=nb), headers=ha)
    c.delete("/api/cans/2000000000015", headers=hb)
    assert c.post("/api/wiki/2000000000015/recherche", headers=hb).status_code == 200
    return ha, hb


def test_echange_complet_jusqu_a_la_messagerie(env):
    c, codes = env
    assert c.get("/api/echanges").status_code == 401
    ha, hb = _mise_en_relation(c, codes)
    hc = connecter(c, codes, C)

    # 1. L'appli repère la paire : le chercheur est notifié, sans savoir qui ; le possesseur, rien encore.
    eb = _echanges(c, hb)
    assert len(eb["notifications"]) == 1 and eb["non_lus"] == 1
    n = eb["notifications"][0]
    assert (n["role"], n["statut"], n["action"], n["fiche"]["nom"]) == ("chercheur", "signalee", True, "Mango")
    assert A not in str(eb)
    assert _echanges(c, ha) == {"notifications": [], "conversations": [], "annonces": [], "annonce": None, "non_lus": 0}
    assert _echanges(c, hb)["notifications"][0]["id"] == n["id"]  # pas de doublon d'une lecture à l'autre

    # Un tiers ne peut rien faire sur cet échange.
    assert c.post(f"/api/echanges/{n['id']}/accepter", headers=hc).status_code == 404
    assert c.post(f"/api/echanges/{n['id']}/annuler", headers=hc).status_code == 404
    # Le possesseur ne peut pas répondre avant la demande.
    assert c.post(f"/api/echanges/{n['id']}/accepter", headers=ha).status_code in (404, 409)

    # 2. « Échange » du chercheur : le possesseur est notifié à son tour.
    r = c.post(f"/api/echanges/{n['id']}/accepter", headers=hb)
    assert r.status_code == 200 and r.json()["statut"] == "demandee"
    assert c.post(f"/api/echanges/{n['id']}/accepter", headers=hb).status_code == 409  # une seule fois
    eb = _echanges(c, hb)
    assert eb["notifications"][0]["action"] is False and eb["non_lus"] == 0  # en attente de réponse
    ea = _echanges(c, ha)
    assert len(ea["notifications"]) == 1 and ea["non_lus"] == 1 and B not in str(ea)
    assert (ea["notifications"][0]["role"], ea["notifications"][0]["action"]) == ("possesseur", True)
    assert c.get(f"/api/echanges/{n['id']}/messages", headers=hb).status_code == 404  # pas encore ouverte

    # 3. « Échange » du possesseur : la messagerie s'ouvre pour les deux.
    assert c.post(f"/api/echanges/{n['id']}/accepter", headers=ha).json()["statut"] == "acceptee"
    for h in (ha, hb):
        e = _echanges(c, h)
        assert e["notifications"] == [] and len(e["conversations"]) == 1

    # 4. Messagerie : seuls les deux membres lisent et écrivent ; jamais d'adresse.
    url = f"/api/echanges/{n['id']}/messages"
    assert c.post(url, json={"texte": "   "}, headers=hb).status_code == 422
    assert c.post(url, json={"texte": "x" * 1001}, headers=hb).status_code == 422
    assert c.post(url, json={"texte": "Salut, je te propose un Ultra"}, headers=hc).status_code == 404
    m = c.post(url, json={"texte": "  Salut, je te propose un Ultra  "}, headers=hb).json()
    assert m["de_moi"] is True and m["texte"] == "Salut, je te propose un Ultra"
    ea = _echanges(c, ha)
    assert ea["non_lus"] == 1 and ea["conversations"][0]["dernier"] == "Salut, je te propose un Ultra"
    assert _echanges(c, hb)["non_lus"] == 0  # ses propres messages ne comptent pas
    lu = c.get(url, headers=ha).json()
    assert [(x["texte"], x["de_moi"]) for x in lu["messages"]] == [("Salut, je te propose un Ultra", False)]
    assert A not in str(lu) and B not in str(lu)
    assert _echanges(c, ha)["non_lus"] == 0
    c.post(url, json={"texte": "Ok !"}, headers=ha)
    assert [x["texte"] for x in c.get(f"{url}?apres={m['id']}", headers=hb).json()["messages"]] == ["Ok !"]
    assert c.get(url, headers=hc).status_code == 404

    # La conversation reste même si la canette n'est plus cherchée.
    c.put("/api/cans", json=canette(nom="Mango"), headers=hb)
    assert len(_echanges(c, hb)["conversations"]) == 1

    # Le compte supprimé emporte ses échanges et ses messages.
    assert supprimer(c, ha, A).status_code == 200
    assert _echanges(c, hb)["conversations"] == []


def test_annuler_ne_previent_personne_et_n_est_pas_repropose(env):
    c, codes = env
    ha, hb = _mise_en_relation(c, codes)
    n = _echanges(c, hb)["notifications"][0]
    assert c.post(f"/api/echanges/{n['id']}/annuler", headers=ha).status_code == 409  # pas encore à lui
    assert c.post(f"/api/echanges/{n['id']}/annuler", headers=hb).json()["statut"] == "annulee"
    assert _echanges(c, hb)["notifications"] == []  # pas recréée
    assert _echanges(c, ha)["notifications"] == []  # A n'a jamais rien su
    assert c.post(f"/api/echanges/{n['id']}/accepter", headers=hb).status_code == 409


def test_le_possesseur_annule_la_demande(env):
    c, codes = env
    ha, hb = _mise_en_relation(c, codes)
    n = _echanges(c, hb)["notifications"][0]
    c.post(f"/api/echanges/{n['id']}/accepter", headers=hb)
    assert c.post(f"/api/echanges/{n['id']}/annuler", headers=ha).json()["statut"] == "annulee"
    assert _echanges(c, ha)["notifications"] == [] and _echanges(c, hb)["notifications"] == []
    assert c.get(f"/api/echanges/{n['id']}/messages", headers=hb).status_code == 404


def test_un_autre_possesseur_est_propose_apres_une_annulation(env):
    c, codes = env
    ha, hb = _mise_en_relation(c, codes)
    hc = connecter(c, codes, C)
    c.put("/api/cans", json=canette(nom="Mango", nb=3), headers=hc)
    notifs = _echanges(c, hb)["notifications"]
    assert len(notifs) == 1  # une seule notification par canette à la fois
    c.post(f"/api/echanges/{notifs[0]['id']}/annuler", headers=hb)
    suivante = _echanges(c, hb)["notifications"]
    assert len(suivante) == 1 and suivante[0]["id"] != notifs[0]["id"]
    # Une demande en cours bloque les autres notifications pour cette canette.
    c.post(f"/api/echanges/{suivante[0]['id']}/accepter", headers=hb)
    assert [x["statut"] for x in _echanges(c, hb)["notifications"]] == ["demandee"]


def test_pas_de_mise_en_relation_sans_double_ni_partage(env):
    c, codes = env
    ha, hb = _mise_en_relation(c, codes, nb=1)
    assert _echanges(c, hb)["notifications"] == []  # un seul exemplaire : pas de double
    c.patch("/api/cans/2000000000015/nb", json={"delta": 1}, headers=ha)
    n = _echanges(c, hb)["notifications"]
    assert len(n) == 1
    # Le possesseur coupe le partage : la notification disparaît, et « Échange » est refusé.
    c.patch("/api/auth/partage-doubles", json={"echange": False}, headers=ha)
    assert _echanges(c, hb)["notifications"] == []
    assert c.post(f"/api/echanges/{n[0]['id']}/accepter", headers=hb).status_code == 409
    c.patch("/api/auth/partage-doubles", json={"echange": True}, headers=ha)
    # Le chercheur coupe le sien : plus de notification non plus.
    c.patch("/api/auth/partage-doubles", json={"echange": False}, headers=hb)
    assert _echanges(c, hb)["notifications"] == []
    c.patch("/api/auth/partage-doubles", json={"echange": True}, headers=hb)
    # Le chercheur ne la cherche plus : masquée.
    c.delete("/api/wiki/2000000000015/recherche", headers=hb)
    assert _echanges(c, hb)["notifications"] == []


def test_messages_limites_par_heure(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("SM_MESSAGES_MAX_HEURE", "2")
    ha, hb = _mise_en_relation(c, codes)
    n = _echanges(c, hb)["notifications"][0]
    c.post(f"/api/echanges/{n['id']}/accepter", headers=hb)
    c.post(f"/api/echanges/{n['id']}/accepter", headers=ha)
    url = f"/api/echanges/{n['id']}/messages"
    assert [c.post(url, json={"texte": str(i)}, headers=hb).status_code for i in range(3)] == [200, 200, 429]
    assert c.post(url, json={"texte": "à moi"}, headers=ha).status_code == 200  # compté par compte


def test_associations_de_code_barres_limitees_par_compte_sauf_proprietaire(env, monkeypatch):
    """S-01 : rattacher un code modifie le catalogue partagé ; limite par compte et par heure (le propriétaire non)."""
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", A)
    monkeypatch.setenv("SM_CODES_BARRES_MAX_HEURE", "2")
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    url = "/api/wiki/2000000000992/code-barres"  # fiche inexistante : 404, mais l'appel est compté
    corps = {"ean": REELS[0]}
    assert [c.post(url, json=corps, headers=hb).status_code for _ in range(3)] == [404, 404, 429]
    assert [c.post(url, json=corps, headers=ha).status_code for _ in range(3)] == [404, 404, 404]


def test_message_refuse_si_la_conversation_est_fermee_entre_les_deux_verifications(env, monkeypatch):
    """S-02 : un signalement qui ferme la conversation pendant l'envoi (après la première lecture, avant l'insertion)
    l'emporte : 409 et aucun message."""
    c, codes = env
    ha, hb, eid = _conversation_ouverte(c, codes)
    compter = ix._compter

    def compter_puis_fermer(*args, **kw):
        compter(*args, **kw)
        with ix.base() as autre:  # le signalement concurrent, validé entre les deux transactions de l'envoi
            autre.execute("UPDATE echanges SET statut = 'fermee' WHERE id = %s", (eid,))

    monkeypatch.setattr(ix, "_compter", compter_puis_fermer)
    assert c.post(f"/api/echanges/{eid}/messages", json={"texte": "trop tard"}, headers=ha).status_code == 409
    monkeypatch.setattr(ix, "_compter", compter)
    assert c.get(f"/api/echanges/{eid}/messages", headers=ha).json()["messages"] == []


def _conversation_ouverte(c, codes, nb=2):
    """A a Mango en double, B le cherche, les deux ont choisi « Échange » : la conversation est ouverte."""
    ha, hb = _mise_en_relation(c, codes, nb=nb)
    n = _echanges(c, hb)["notifications"][0]
    c.post(f"/api/echanges/{n['id']}/accepter", headers=hb)
    c.post(f"/api/echanges/{n['id']}/accepter", headers=ha)
    return ha, hb, n["id"]


def _simultanes(c, appels):
    """Lance les appels (méthode, url, en-têtes) en même temps, chacun dans son fil ; renvoie les réponses."""
    depart = threading.Barrier(len(appels))
    reponses = [None] * len(appels)

    def lancer(i, url, headers):
        depart.wait()
        reponses[i] = c.post(url, headers=headers)

    fils = [threading.Thread(target=lancer, args=(i, url, h)) for i, (url, h) in enumerate(appels)]
    for fil in fils:
        fil.start()
    for fil in fils:
        fil.join()
    return reponses


def _etat_transfert(c, ha, hb, eid):
    with ix.base() as cx:
        e = cx.execute("SELECT statut, valide_chercheur, valide_possesseur FROM echanges WHERE id = %s", (eid,)).fetchone()
        lignes = cx.execute(
            "SELECT u.email, c.nb FROM collection c JOIN users u ON u.id = c.user_id "
            "WHERE c.ean = '2000000000015' AND u.email IN (%s, %s)", (A, B),
        ).fetchall()
    return e, {x["email"]: x["nb"] for x in lignes}


@pytest.mark.parametrize("appels", [2, 8])
def test_validations_simultanees_du_chercheur_un_seul_transfert(env, appels):
    """#39 : le possesseur a déjà validé ; le chercheur envoie plusieurs validations au même instant."""
    c, codes = env
    ha, hb, eid = _conversation_ouverte(c, codes, nb=3)
    assert c.post(f"/api/echanges/{eid}/valider", headers=ha).json()["statut"] == "acceptee"
    reponses = _simultanes(c, [(f"/api/echanges/{eid}/valider", hb)] * appels)
    assert [r.status_code for r in reponses] == [200] * appels
    assert all(r.json()["statut"] == "terminee" for r in reponses)
    e, nb = _etat_transfert(c, ha, hb, eid)
    assert (e["statut"], e["valide_chercheur"], e["valide_possesseur"]) == ("terminee", True, True)
    assert nb == {A: 2, B: 1}  # un seul exemplaire transféré
    assert fiche(c, hb, "2000000000015")["je_cherche"] is False


def test_validations_simultanees_des_deux_membres_un_seul_transfert(env):
    """#39 : aucun n'a encore validé, les deux valident au même instant (et en double) : un transfert, jamais zéro."""
    c, codes = env
    ha, hb, eid = _conversation_ouverte(c, codes, nb=2)
    url = f"/api/echanges/{eid}/valider"
    reponses = _simultanes(c, [(url, ha), (url, hb), (url, ha), (url, hb)])
    assert [r.status_code for r in reponses] == [200] * 4
    e, nb = _etat_transfert(c, ha, hb, eid)
    assert e["statut"] == "terminee"
    assert nb == {A: 1, B: 1}  # le possesseur garde un exemplaire, jamais moins


def test_validations_simultanees_chercheur_qui_a_deja_la_canette(env):
    """#39 : le chercheur a ajouté la canette entre-temps : +1 une seule fois, sans doublon de ligne."""
    c, codes = env
    ha, hb, eid = _conversation_ouverte(c, codes, nb=2)
    c.put("/api/cans", json=canette(nom="Mango", nb=1), headers=hb)
    assert c.post(f"/api/echanges/{eid}/valider", headers=ha).status_code == 200
    reponses = _simultanes(c, [(f"/api/echanges/{eid}/valider", hb)] * 4)
    assert [r.status_code for r in reponses] == [200] * 4
    _, nb = _etat_transfert(c, ha, hb, eid)
    assert nb == {A: 1, B: 2}


def test_validation_refusee_si_le_double_a_disparu_rien_n_est_ecrit(env):
    """#39 : le possesseur n'a plus de double au moment du transfert : 409, ni validation ni transfert enregistrés."""
    c, codes = env
    ha, hb, eid = _conversation_ouverte(c, codes, nb=2)
    assert c.post(f"/api/echanges/{eid}/valider", headers=hb).status_code == 200
    c.put("/api/cans", json=canette(nom="Mango", nb=1), headers=ha)
    reponses = _simultanes(c, [(f"/api/echanges/{eid}/valider", ha)] * 3)
    assert [r.status_code for r in reponses] == [409] * 3
    e, nb = _etat_transfert(c, ha, hb, eid)
    assert (e["statut"], e["valide_chercheur"], e["valide_possesseur"]) == ("acceptee", True, False)
    assert nb == {A: 1}


def test_valider_l_echange_fait_moins_un_et_plus_un(env):
    c, codes = env
    ha, hb, eid = _conversation_ouverte(c, codes, nb=3)
    hc = connecter(c, codes, C)
    assert c.post(f"/api/echanges/{eid}/valider", headers=hc).status_code == 404
    # Le premier qui valide : rien ne bouge encore, l'autre doit valider à son tour (pastille).
    r = c.post(f"/api/echanges/{eid}/valider", headers=ha).json()
    assert (r["statut"], r["valide_moi"], r["valide_autre"]) == ("acceptee", True, False)
    assert c.get("/api/cans/2000000000015", headers=ha).json()["nb"] == 3
    eb = _echanges(c, hb)
    assert eb["conversations"][0]["a_valider"] is True and eb["non_lus"] == 1
    # Le second valide : -1 chez le possesseur, +1 chez le chercheur (ajoutée, plus recherchée).
    r = c.post(f"/api/echanges/{eid}/valider", headers=hb).json()
    assert r["statut"] == "terminee" and r["valide_moi"] and r["valide_autre"]
    assert c.get("/api/cans/2000000000015", headers=ha).json()["nb"] == 2
    recue = c.get("/api/cans/2000000000015", headers=hb).json()
    assert recue["nb"] == 1 and recue["nom"] == "Mango"
    assert fiche(c, hb, "2000000000015")["je_cherche"] is False
    # Appel répété : idempotent (#39), rien ne bouge une seconde fois.
    r = c.post(f"/api/echanges/{eid}/valider", headers=hb)
    assert r.status_code == 200 and r.json()["statut"] == "terminee"
    assert c.post(f"/api/echanges/{eid}/valider", headers=ha).json()["statut"] == "terminee"
    assert c.get("/api/cans/2000000000015", headers=ha).json()["nb"] == 2
    assert c.get("/api/cans/2000000000015", headers=hb).json()["nb"] == 1
    # La conversation reste, pour se remercier.
    assert _echanges(c, hb)["conversations"][0]["statut"] == "terminee"
    assert c.post(f"/api/echanges/{eid}/messages", json={"texte": "Merci !"}, headers=hb).status_code == 200


def test_fiche_en_verification_visible_de_tous_avec_la_mention(env, monkeypatch):
    """#9, option B : la fiche d'un membre reste visible, avec « en_verification » pour tous (sans le statut)."""
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    ha, hb = _mise_en_relation(c, codes)  # créée par A (membre) : en attente
    hc = connecter(c, codes, C)
    f = fiche(c, hb, "2000000000015")
    assert f["en_verification"] is True and "moderation" not in f
    assert [x["en_verification"] for x in _rechercher(c, hb, q="Mango")["fiches"]] == [True]
    # Échanges permis sur une fiche en attente (règle E1).
    assert len(_echanges(c, hb)["notifications"]) == 1
    c.post("/api/wiki/2000000000015/moderation", json={"decision": "acceptee"}, headers=hc)
    assert fiche(c, hb, "2000000000015")["en_verification"] is False


def test_fiche_refusee_masque_les_mises_en_relation_mais_garde_les_conversations(env, monkeypatch):
    """#9, règle E1 : après un refus, plus de nouvelle mise en relation ; celles pas encore acceptées sont
    masquées ; une conversation ouverte reste lisible et validable ; les « Je la cherche » sont gardés, invisibles."""
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    hc = connecter(c, codes, C)
    url = "/api/wiki/2000000000015/moderation"
    # 1. Mise en relation pas encore acceptée : masquée par le refus, de retour si la fiche est réacceptée.
    ha, hb = _mise_en_relation(c, codes)
    assert len(_echanges(c, hb)["notifications"]) == 1
    assert c.post(url, json={"decision": "refusee", "motif": "Doublon"}, headers=hc).status_code == 200
    eb = _echanges(c, hb)
    assert eb["notifications"] == [] and eb["non_lus"] == 0
    assert _rechercher(c, hb, je_cherche="true")["je_cherche"] == 0  # gardée en base, mais invisible
    assert _rechercher(c, hb, je_cherche="true")["fiches"] == []
    c.post(url, json={"decision": "acceptee"}, headers=hc)
    assert len(_echanges(c, hb)["notifications"]) == 1
    assert _rechercher(c, hb, je_cherche="true")["je_cherche"] == 1
    n = _echanges(c, hb)["notifications"][0]
    # 2. Demande envoyée (pas encore acceptée par le possesseur) : masquée, et l'accepter est refusé.
    c.post(f"/api/echanges/{n['id']}/accepter", headers=hb)
    c.post(url, json={"decision": "refusee", "motif": "Doublon"}, headers=hc)
    assert _echanges(c, ha)["notifications"] == []
    assert c.post(f"/api/echanges/{n['id']}/accepter", headers=ha).status_code == 409
    # 3. Conversation déjà ouverte : reste lisible et validable malgré le refus.
    c.post(url, json={"decision": "acceptee"}, headers=hc)
    assert c.post(f"/api/echanges/{n['id']}/accepter", headers=ha).status_code == 200
    c.post(url, json={"decision": "refusee", "motif": "Doublon"}, headers=hc)
    assert [x["id"] for x in _echanges(c, hb)["conversations"]] == [n["id"]]
    assert c.post(f"/api/echanges/{n['id']}/messages", json={"texte": "On garde le rendez-vous ?"}, headers=hb).status_code == 200
    assert c.post(f"/api/echanges/{n['id']}/valider", headers=ha).status_code == 200
    assert c.post(f"/api/echanges/{n['id']}/valider", headers=hb).json()["statut"] == "terminee"
    assert c.get("/api/cans/2000000000015", headers=hb).json()["nb"] == 1
    # La canette reçue s'affiche normalement dans sa collection, même si la fiche lui est cachée dans le Wiki.
    ligne = next(x for x in c.get("/api/cans", headers=hb).json() if x["ean"] == "2000000000015")
    assert ligne["nom"] == "Mango" and ligne["nb"] == 1
    assert fiche(c, hb, "2000000000015") is None  # toujours cachée dans son Wiki


def test_aucune_mise_en_relation_creee_sur_une_fiche_refusee(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    hc = connecter(c, codes, C)
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    c.put("/api/cans", json=canette(nom="Mango", nb=1), headers=ha)
    c.delete("/api/cans/2000000000015", headers=hb)
    assert c.post("/api/wiki/2000000000015/recherche", headers=hb).status_code == 200
    c.post("/api/wiki/2000000000015/moderation", json={"decision": "refusee", "motif": "Doublon"}, headers=hc)
    c.patch("/api/cans/2000000000015/nb", json={"delta": 1}, headers=ha)  # le double arrive après le refus
    assert _echanges(c, hb)["notifications"] == []
    with ix.base() as cx:
        assert cx.execute("SELECT COUNT(*) AS n FROM echanges").fetchone()["n"] == 0


def test_photo_d_une_fiche_refusee_reservee_au_proprietaire(env, monkeypatch):
    """#32 : une fiche peut être refusée pour sa photo ; elle n'est plus servie qu'au propriétaire."""
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    hc = connecter(c, codes, C)
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    c.put("/api/cans", json=canette(nom="Mango", photo=PNG_1PX), headers=ha)  # la photo devient celle de la fiche
    url = "/api/wiki/2000000000015/photo"
    assert [c.get(url, headers=h).status_code for h in (hb, hc)] == [200, 200]
    c.post("/api/wiki/2000000000015/moderation", json={"decision": "refusee", "motif": "Photo"}, headers=hc)
    assert c.get(url).status_code == 401  # sans connexion (déjà le cas avant #32)
    assert c.get(url, headers=hb).status_code == 404  # un membre
    assert c.get(url, headers=ha).status_code == 404  # même celui qui l'a ajoutée
    assert c.get(url, headers=hc).status_code == 200  # le propriétaire
    c.post("/api/wiki/2000000000015/moderation", json={"decision": "acceptee"}, headers=hc)
    assert c.get(url, headers=hb).status_code == 200


def test_fiche_refusee_sans_photo_dans_echanges_et_collection(env, monkeypatch):
    """#32 : conversation ouverte puis canette reçue après le refus : pas de photo (vignette par défaut)."""
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    hc = connecter(c, codes, C)
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    c.put("/api/cans", json=canette(nom="Mango", nb=2, photo=PNG_1PX), headers=ha)
    c.delete("/api/cans/2000000000015", headers=hb)
    c.post("/api/wiki/2000000000015/recherche", headers=hb)
    n = _echanges(c, hb)["notifications"][0]
    assert n["fiche"]["photo"]  # photo visible tant que la fiche n'est pas refusée
    c.post(f"/api/echanges/{n['id']}/accepter", headers=hb)
    c.post(f"/api/echanges/{n['id']}/accepter", headers=ha)
    c.post("/api/wiki/2000000000015/moderation", json={"decision": "refusee", "motif": "Photo"}, headers=hc)
    # Conversation ouverte : plus de photo, ni dans la liste ni dans la conversation.
    assert _echanges(c, hb)["conversations"][0]["fiche"]["photo"] is None
    assert c.get(f"/api/echanges/{n['id']}/messages", headers=hb).json()["fiche"]["photo"] is None
    # Canette reçue après le refus : dans la collection, sans la photo de la fiche refusée.
    c.post(f"/api/echanges/{n['id']}/valider", headers=ha)
    c.post(f"/api/echanges/{n['id']}/valider", headers=hb)
    ligne = next(x for x in c.get("/api/cans", headers=hb).json() if x["ean"] == "2000000000015")
    assert ligne["nom"] == "Mango" and ligne["photo_version"] is None and ligne["photo_wiki"] is False
    assert c.get("/api/cans/2000000000015/photo", headers=hb).status_code == 404
    # Celui qui avait la canette garde sa propre photo, s'il en avait une, mais pas celle de la fiche refusée.
    ligne_a = next(x for x in c.get("/api/cans", headers=ha).json() if x["ean"] == "2000000000015")
    assert ligne_a["photo_wiki"] is False


def test_valider_refuse_si_le_double_n_existe_plus(env):
    c, codes = env
    ha, hb, eid = _conversation_ouverte(c, codes)
    c.post(f"/api/echanges/{eid}/valider", headers=hb)
    c.patch("/api/cans/2000000000015/nb", json={"delta": -1}, headers=ha)  # plus qu'un exemplaire
    assert c.post(f"/api/echanges/{eid}/valider", headers=ha).status_code == 409
    assert c.get("/api/cans/2000000000015", headers=ha).json()["nb"] == 1  # rien n'a bougé
    assert c.get("/api/cans/2000000000015", headers=hb).status_code == 404


def test_signalement_non_traite_bloque_la_suppression_du_compte_vise(env, monkeypatch):
    """#3, option b : le compte visé par un signalement non traité ne peut pas se supprimer (409, message clair) ;
    l'auteur du signalement, lui, le peut ; une fois le signalement traité, la suppression redevient possible."""
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    ha, hb, eid = _conversation_ouverte(c, codes)
    hc = connecter(c, codes, C)
    c.post(f"/api/echanges/{eid}/signaler", json={"motif": "Arnaque ou tentative de vente"}, headers=hb)  # B signale A
    r = supprimer(c, ha, A)
    assert r.status_code == 409 and r.json()["detail"] == ix.SUPPRESSION_SIGNALEMENT
    assert "contact@stackmonsters.fr" in r.json()["detail"]
    assert c.get("/api/auth/moi", headers=ha).status_code == 200  # rien n'a été supprimé
    with ix.base() as cx:
        assert cx.execute("SELECT COUNT(*) AS n FROM signalements_membres").fetchone()["n"] == 1
    # Le propriétaire traite le signalement : la suppression redevient possible (le signalement part avec le compte).
    sid = c.get("/api/admin/signalements-membres", headers=hc).json()[0]["id"]
    assert c.post(f"/api/admin/signalements-membres/{sid}/traite", headers=hc).status_code == 200
    assert supprimer(c, ha, A).status_code == 200


def test_l_auteur_d_un_signalement_peut_supprimer_son_compte(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    ha, hb, eid = _conversation_ouverte(c, codes)
    c.post(f"/api/echanges/{eid}/signaler", json={"motif": "Arnaque ou tentative de vente"}, headers=hb)
    assert supprimer(c, hb, B).status_code == 200


def test_signaler_ferme_la_conversation_et_bloque_la_paire(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    ha, hb, eid = _conversation_ouverte(c, codes)
    hc = connecter(c, codes, C)
    c.post(f"/api/echanges/{eid}/messages", json={"texte": "Achète-moi des canettes à 10 €"}, headers=ha)
    url = f"/api/echanges/{eid}/signaler"
    assert c.post(url, json={"motif": "Inconnu"}, headers=hb).status_code == 422
    assert c.post(url, json={"motif": "Spam ou publicité"}, headers=hc).status_code == 404
    r = c.post(url, json={"motif": "Arnaque ou tentative de vente", "detail": "veut vendre"}, headers=hb)
    assert r.status_code == 200 and r.json()["statut"] == "fermee"
    # Fermée pour les deux : lisible, mais plus d'envoi ni de validation.
    for h in (ha, hb):
        assert _echanges(c, h)["conversations"][0]["statut"] == "fermee"
        assert c.post(f"/api/echanges/{eid}/messages", json={"texte": "?"}, headers=h).status_code == 409
        assert c.post(f"/api/echanges/{eid}/valider", headers=h).status_code == 409
    assert len(c.get(f"/api/echanges/{eid}/messages", headers=ha).json()["messages"]) == 1
    # Plus jamais mis en relation : nouvelle canette cherchée par B, en double chez A.
    c.put("/api/cans", json=canette("2000000000022", nom="Monster Ultra", nb=2), headers=ha)
    c.delete("/api/cans/2000000000022", headers=hb)
    c.post("/api/wiki/2000000000022/recherche", headers=hb)
    assert _echanges(c, hb)["notifications"] == []
    # Le propriétaire voit le signalement et la conversation, sans adresse ; seul lui y a accès.
    assert c.get("/api/admin/signalements-membres", headers=ha).status_code == 403
    liste = c.get("/api/admin/signalements-membres", headers=hc).json()
    assert len(liste) == 1 and liste[0]["motif"] == "Arnaque ou tentative de vente" and liste[0]["detail"] == "veut vendre"
    assert liste[0]["messages"] == [{"de": "signale", "texte": "Achète-moi des canettes à 10 €", "cree": liste[0]["messages"][0]["cree"]}]
    assert A not in str(liste) and B not in str(liste)
    sid = liste[0]["id"]
    assert c.post(f"/api/admin/signalements-membres/{sid}/traite", headers=ha).status_code == 403
    assert c.post(f"/api/admin/signalements-membres/{sid}/traite", headers=hc).status_code == 200
    assert c.post(f"/api/admin/signalements-membres/{sid}/traite", headers=hc).status_code == 404
    assert c.get("/api/admin/signalements-membres", headers=hc).json() == []


# --- Administration : comptes, messages à tous, notifications --------------------------------


def test_admin_comptes_reserve_au_proprietaire(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    ha, hc = connecter(c, codes, A), connecter(c, codes, C)
    c.put("/api/cans", json=canette(nom="Mango"), headers=ha)
    assert c.get("/api/admin/comptes", headers=ha).status_code == 403
    comptes = {x["email"]: x for x in c.get("/api/admin/comptes", headers=hc).json()}
    assert comptes[A]["canettes"] == 1 and comptes[A]["bloque"] is None and comptes[A]["activite"]
    assert comptes[C]["proprietaire"] is True
    # Le compte propriétaire ne peut être ni bloqué ni supprimé.
    cid = comptes[C]["id"]
    assert c.post(f"/api/admin/comptes/{cid}/blocage", json={"bloque": True}, headers=hc).status_code == 403
    assert c.request("DELETE", f"/api/admin/comptes/{cid}", json={"confirmation": C}, headers=hc).status_code == 403
    assert c.post("/api/admin/comptes/999999999/blocage", json={"bloque": True}, headers=hc).status_code == 404


def test_admin_bloque_puis_debloque_un_compte(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    ha, hc = connecter(c, codes, A), connecter(c, codes, C)
    aid = next(x["id"] for x in c.get("/api/admin/comptes", headers=hc).json() if x["email"] == A)
    assert c.post(f"/api/admin/comptes/{aid}/blocage", json={"bloque": True}, headers=ha).status_code == 403
    r = c.post(f"/api/admin/comptes/{aid}/blocage", json={"bloque": True}, headers=hc)
    assert r.status_code == 200 and r.json()["bloque"]
    assert c.get("/api/cans", headers=ha).status_code == 401  # sessions fermées
    # Plus de code de connexion (réponse identique, rien n'est envoyé), et un ancien code est refusé.
    codes.pop(A, None)
    assert c.post("/api/auth/demande", json={"email": A}).status_code == 200
    assert A not in codes
    # Débloqué : il peut se reconnecter, sa collection est intacte.
    c.post(f"/api/admin/comptes/{aid}/blocage", json={"bloque": False}, headers=hc)
    ha = connecter(c, codes, A)
    assert c.get("/api/cans", headers=ha).status_code == 200


def test_compte_bloque_refuse_avec_un_code_deja_recu(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    connecter(c, codes, A)
    hc = connecter(c, codes, C)
    assert c.post("/api/auth/demande", json={"email": A}).status_code == 200
    code = codes[A]
    aid = next(x["id"] for x in c.get("/api/admin/comptes", headers=hc).json() if x["email"] == A)
    c.post(f"/api/admin/comptes/{aid}/blocage", json={"bloque": True}, headers=hc)
    r = c.post("/api/auth/verification", json={"email": A, "code": code})
    assert r.status_code == 403 and r.json()["detail"] == "compte bloqué"


def test_admin_supprime_un_compte(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    ha, hc = connecter(c, codes, A), connecter(c, codes, C)
    c.put("/api/cans", json=canette(nom="Mango"), headers=ha)
    aid = next(x["id"] for x in c.get("/api/admin/comptes", headers=hc).json() if x["email"] == A)
    url = f"/api/admin/comptes/{aid}"
    assert c.request("DELETE", url, json={"confirmation": A}, headers=ha).status_code == 403
    assert c.request("DELETE", url, json={"confirmation": B}, headers=hc).status_code == 422
    assert c.request("DELETE", url, json={"confirmation": A.upper()}, headers=hc).status_code == 204
    assert c.get("/api/cans", headers=ha).status_code == 401
    assert A not in str(c.get("/api/admin/comptes", headers=hc).json())
    assert fiche(c, hc, "2000000000015") is not None  # le Wiki reste


ABONNEMENT = {"endpoint": "https://push.example.com/appareil-1", "p256dh": "B" * 87, "auth": "a" * 22}


def test_message_d_accueil_une_fois_pour_les_nouveaux_comptes(env, monkeypatch):
    """#34 : désactivé par défaut (texte provisoire) ; actif, il s'affiche une fois par compte non encore vu,
    tous appareils confondus ; les comptes d'avant la migration 22 (accueil_vu = true) ne le voient pas."""
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    hc = connecter(c, codes, C)
    ha = connecter(c, codes, A)
    assert c.get("/api/accueil", headers=ha).json() == {"accueil": None}  # rien tant qu'il n'est pas actif
    r = c.get("/api/admin/accueil", headers=hc).json()
    assert r["actif"] is False and r["titre"] == ix.ACCUEIL_PROVISOIRE["titre"] and r["maj"] is None
    # Réservé au propriétaire.
    assert c.get("/api/admin/accueil", headers=ha).status_code == 403
    assert c.put("/api/admin/accueil", json={"texte": "x", "actif": True}, headers=ha).status_code == 403
    assert c.put("/api/admin/accueil", json={"titre": "T", "texte": "  ", "actif": True}, headers=hc).status_code == 422
    assert c.put("/api/admin/accueil", json={"texte": "x" * (ix.ANNONCE_MAX + 1)}, headers=hc).status_code == 422
    # Un compte « d'avant » : la migration l'a laissé à vu.
    hb = connecter(c, codes, B)
    with ix.base() as cx:
        cx.execute("UPDATE users SET accueil_vu = true WHERE email = %s", (B,))
    r = c.put("/api/admin/accueil", json={"titre": "  Salut   toi ", "texte": " Bienvenue ! ", "actif": True}, headers=hc)
    assert r.status_code == 200 and (r.json()["titre"], r.json()["texte"], r.json()["actif"]) == ("Salut toi", "Bienvenue !", True)
    assert c.get("/api/accueil", headers=ha).json() == {"accueil": {"titre": "Salut toi", "texte": "Bienvenue !"}}
    assert c.get("/api/accueil", headers=hb).json() == {"accueil": None}
    assert c.post("/api/accueil/vu", headers=ha).status_code == 204
    ha2 = connecter(c, codes, A)  # un autre appareil du même compte
    assert c.get("/api/accueil", headers=ha2).json() == {"accueil": None}
    # Un compte créé ensuite le voit ; désactivé, plus personne ne le voit (sans perdre le « non vu »).
    hd = connecter(c, codes, "test-d@example.com")
    assert c.get("/api/accueil", headers=hd).json()["accueil"]["texte"] == "Bienvenue !"
    c.put("/api/admin/accueil", json={"titre": "Salut toi", "texte": "Bienvenue !", "actif": False}, headers=hc)
    assert c.get("/api/accueil", headers=hd).json() == {"accueil": None}
    attente = c.get("/api/admin/accueil", headers=hc).json()["comptes_en_attente"]
    assert attente >= 1
    with ix.base() as cx:  # un compte bloqué ne compte pas parmi ceux qui attendent l'accueil
        cx.execute("UPDATE users SET bloque = 'test' WHERE email = 'test-d@example.com'")
    assert c.get("/api/admin/accueil", headers=hc).json()["comptes_en_attente"] == attente - 1


def test_migration_22_laisse_les_comptes_existants_a_vu(env):
    c, codes = env
    connecter(c, codes, A)
    with ix.connecter() as cx:
        cx.execute("DROP TABLE accueil")
        cx.execute("ALTER TABLE users DROP COLUMN accueil_vu")
        cx.execute("DELETE FROM schema_migrations WHERE version = 22")
        assert 22 in ix.appliquer_migrations(cx)
        assert cx.execute("SELECT accueil_vu FROM users WHERE email = %s", (A,)).fetchone()["accueil_vu"] is True
        assert cx.execute("SELECT COUNT(*) AS n FROM accueil").fetchone()["n"] == 0  # aucun texte inséré


def test_message_a_tous_popup_une_fois_et_notifications(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    monkeypatch.setenv("VAPID_PUBLIC_KEY", "cle-publique")
    monkeypatch.setenv("VAPID_PRIVATE_KEY", "cle-privee")
    envois = []
    reponses = {"https://push.example.com/appareil-1": 201, "https://push.example.com/perime": 410}
    monkeypatch.setattr(ix, "envoyer_push", lambda ab, charge, privee: envois.append((ab["endpoint"], charge, privee))
                        or reponses[ab["endpoint"]])
    ha, hb, hc = connecter(c, codes, A), connecter(c, codes, B), connecter(c, codes, C)
    assert c.get("/api/push/cle", headers=ha).json() == {"cle": "cle-publique"}
    assert c.post("/api/push/abonnement", json={**ABONNEMENT, "endpoint": "http://x.example.com/1"}, headers=ha).status_code == 422
    assert c.post("/api/push/abonnement", json=ABONNEMENT, headers=ha).status_code == 204
    assert c.post("/api/push/abonnement", json={**ABONNEMENT, "endpoint": "https://push.example.com/perime"},
                  headers=hb).status_code == 204
    assert c.get("/api/annonce", headers=ha).json() == {"annonce": None}

    assert c.post("/api/admin/annonces", json={"texte": "Coucou"}, headers=ha).status_code == 403
    assert c.post("/api/admin/annonces", json={"texte": "x" * 1001}, headers=hc).status_code == 422
    assert c.post("/api/admin/annonces", json={"titre": "t" * 61, "texte": "x"}, headers=hc).status_code == 422
    r = c.post("/api/admin/annonces", json={"titre": "  Mise   à jour ", "texte": "  Nouvelle version disponible !  "},
               headers=hc)
    assert r.status_code == 201 and r.json()["notifies"] == 1 and r.json()["appareils"] == 2
    assert {e[0] for e in envois} == set(reponses) and envois[0][1]["texte"] == "Nouvelle version disponible !"
    assert envois[0][2] == "cle-privee" and envois[0][1]["titre"] == "Mise à jour"
    # L'abonnement expiré (410) est effacé.
    historique = c.get("/api/admin/annonces", headers=hc).json()
    assert historique["appareils"] == 1 and historique["annonces"][0]["notifies"] == 1

    # Popup : une fois par compte, jamais pour l'auteur.
    a = c.get("/api/annonce", headers=ha).json()["annonce"]
    assert a["texte"] == "Nouvelle version disponible !" and a["titre"] == "Mise à jour"
    assert _echanges(c, ha)["annonce"] == a  # P-F-03 : aussi portée par /echanges, que l'appli relit seule
    assert c.post(f"/api/annonce/{a['id']}/vue", headers=ha).status_code == 204
    assert c.get("/api/annonce", headers=ha).json()["annonce"] is None
    assert _echanges(c, ha)["annonce"] is None
    assert c.get("/api/annonce", headers=hb).json()["annonce"]["id"] == a["id"]
    assert c.get("/api/annonce", headers=hc).json()["annonce"] is None
    # Le message reste aussi dans l'onglet Notifications (hors pastille), même une fois vu.
    eb = _echanges(c, ha)
    assert [x["texte"] for x in eb["annonces"]] == ["Nouvelle version disponible !"] and eb["non_lus"] == 0


def test_message_a_tous_sans_cles_de_notification(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    monkeypatch.delenv("VAPID_PUBLIC_KEY", raising=False)
    monkeypatch.delenv("VAPID_PRIVATE_KEY", raising=False)
    monkeypatch.setattr(ix, "envoyer_push", lambda *a: (_ for _ in ()).throw(AssertionError("aucun envoi")))
    ha, hc = connecter(c, codes, A), connecter(c, codes, C)
    assert c.get("/api/push/cle", headers=ha).json() == {"cle": None}
    c.post("/api/push/abonnement", json=ABONNEMENT, headers=ha)
    r = c.post("/api/admin/annonces", json={"texte": "Popup seulement"}, headers=hc).json()  # sans titre
    assert r["push"] is False and r["notifies"] == 0
    assert c.get("/api/annonce", headers=ha).json()["annonce"]["texte"] == "Popup seulement"


def test_abonnement_push_suit_le_compte(env):
    c, codes = env
    ha, hb = connecter(c, codes, A), connecter(c, codes, B)
    c.post("/api/push/abonnement", json=ABONNEMENT, headers=ha)
    c.post("/api/push/abonnement", json=ABONNEMENT, headers=hb)  # même appareil, autre compte
    with ix.base() as cx:
        assert cx.execute("SELECT COUNT(*) AS n FROM abonnements_push").fetchone()["n"] == 1
    c.post("/api/push/desabonnement", json=ABONNEMENT, headers=ha)  # pas le sien : sans effet
    c.post("/api/push/desabonnement", json=ABONNEMENT, headers=hb)
    with ix.base() as cx:
        assert cx.execute("SELECT COUNT(*) AS n FROM abonnements_push").fetchone()["n"] == 0


# --- Boîte de contact : transfert des e-mails reçus par Resend ---------------------------------


import base64 as _b64
import hashlib as _hashlib
import hmac as _hmac
import time as _time

SECRET_WEBHOOK = "whsec_" + _b64.b64encode(b"secret-de-test-du-webhook-resend").decode()


def _signe(corps: bytes, ident="msg_1", horodatage=None, secret=SECRET_WEBHOOK):
    horodatage = str(horodatage or int(_time.time()))
    cle = _b64.b64decode(secret.split("_", 1)[1])
    sig = _b64.b64encode(_hmac.new(cle, f"{ident}.{horodatage}.".encode() + corps, _hashlib.sha256).digest()).decode()
    return {"svix-id": ident, "svix-timestamp": horodatage, "svix-signature": f"v1,{sig}", "Content-Type": "application/json"}


def _evenement(email_id="e-123", type_="email.received"):
    return json.dumps({"type": type_, "created_at": "2026-11-22T13:06:24Z",
                       "data": {"email_id": email_id, "from": "client@exemple.fr", "to": ["contact@mail.stackmonsters.fr"]}}).encode()


@pytest.fixture
def boite(monkeypatch):
    monkeypatch.setenv("RESEND_WEBHOOK_SECRET", SECRET_WEBHOOK)
    monkeypatch.setenv("MAIL_TRANSFERT", "proprio@exemple.fr")
    appels = []

    def appel(methode, chemin, corps=None, entetes=None):
        appels.append((methode, chemin, corps, entetes))
        if chemin == "/emails/receiving/e-123":
            return {"id": "e-123", "from": "client@exemple.fr", "headers": {"from": "Client <client@exemple.fr>"},
                    "to": ["contact@mail.stackmonsters.fr"], "subject": "Une question", "html": None,
                    "text": "Bonjour <b>vous</b>", "attachments": [{"id": "a1"}]}
        if chemin == "/emails/receiving/e-123/attachments":
            return {"data": [{"id": "a1", "filename": "photo.png", "content_type": "image/png", "size": 4,
                              "content_disposition": "attachment", "download_url": "https://cdn.exemple/a1"}]}
        return {"id": "envoye"}

    monkeypatch.setattr(ix, "appel_resend", appel)
    monkeypatch.setattr(ix, "telecharger", lambda url: b"\x89PNG")
    return TestClient(ix.app), appels


def test_signature_svix_exemple_officiel(monkeypatch):
    # Vecteur de https://docs.svix.com/receiving/verifying-payloads/how-manual
    monkeypatch.setenv("RESEND_WEBHOOK_SECRET", "whsec_plJ3nmyCDGBKInavdOK15jsl")
    monkeypatch.setattr(ix.time, "time", lambda: 1731705121)
    entetes = {"svix-id": "msg_loFOjxBNrRLzqYUf", "svix-timestamp": "1731705121",
               "svix-signature": "v1,rAvfW3dJ/X/qxhsaXPOyyCGmRKsaKWcsNccKXlIktD0="}
    assert ix._verifier_webhook_resend(b'{"event_type":"ping","data":{"success":true}}', entetes) == "msg_loFOjxBNrRLzqYUf"


def test_mail_entrant_refuse_sans_signature_valide(boite, monkeypatch):
    c, appels = boite
    corps = _evenement()
    assert c.post("/api/mail/entrant", content=corps).status_code == 400  # en-têtes absents
    faux = _signe(corps, secret="whsec_" + _b64.b64encode(b"autre-secret").decode())
    assert c.post("/api/mail/entrant", content=corps, headers=faux).status_code == 401
    vieux = _signe(corps, horodatage=int(_time.time()) - 3600)
    assert c.post("/api/mail/entrant", content=corps, headers=vieux).status_code == 401
    modifie = _signe(corps)
    assert c.post("/api/mail/entrant", content=corps + b" ", headers=modifie).status_code == 401
    assert appels == []  # rien n'est lu ni envoyé
    monkeypatch.delenv("RESEND_WEBHOOK_SECRET")
    assert c.post("/api/mail/entrant", content=corps, headers=_signe(corps)).status_code == 503


def test_mail_entrant_transfere_vers_la_boite_du_proprietaire(boite):
    c, appels = boite
    corps = _evenement()
    r = c.post("/api/mail/entrant", content=corps, headers=_signe(corps, ident="msg_42"))
    assert r.status_code == 200 and r.json() == {"transfere": "e-123"}
    methode, chemin, envoi, entetes = appels[-1]
    assert (methode, chemin) == ("POST", "/emails")
    assert envoi["to"] == ["proprio@exemple.fr"] and envoi["reply_to"] == "client@exemple.fr"
    assert envoi["subject"] == "[Contact] Une question"
    assert "Client &lt;client@exemple.fr&gt;" in envoi["html"]
    assert "Bonjour &lt;b&gt;vous&lt;/b&gt;" in envoi["html"]  # texte brut échappé, jamais interprété
    assert envoi["attachments"] == [{"filename": "photo.png", "content": _b64.b64encode(b"\x89PNG").decode(),
                                     "content_type": "image/png"}]
    assert entetes == {"Idempotency-Key": "transfert-msg_42"}  # un renvoi de Resend ne crée pas de doublon
    # Fonctionne aussi sans le préfixe /api (selon ce que Vercel transmet).
    assert c.post("/mail/entrant", content=corps, headers=_signe(corps)).status_code == 200


def test_mail_entrant_ignore_les_autres_evenements(boite):
    c, appels = boite
    corps = _evenement(type_="email.delivered")
    r = c.post("/api/mail/entrant", content=corps, headers=_signe(corps))
    assert r.status_code == 200 and r.json() == {"ignore": "email.delivered"} and appels == []


# --- Notification de test (propriétaire, #31) -------------------------------------------------


def test_notification_de_test_seulement_vers_les_appareils_du_proprietaire(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    monkeypatch.setenv("NOTIF_TEST_ACTIVE", "1")
    monkeypatch.setenv("VAPID_PUBLIC_KEY", "cle-publique")
    monkeypatch.setenv("VAPID_PRIVATE_KEY", "cle-privee")
    envois = []
    reponses = {"https://web.push.apple.com/proprio-1": 201, "https://fcm.googleapis.com/fcm/send/proprio-2": 410,
                "https://updates.push.services.mozilla.com/proprio-3": 403, "https://web.push.apple.com/membre": 201}
    monkeypatch.setattr(ix, "envoyer_push", lambda ab, charge, privee: envois.append((ab["endpoint"], charge)) or reponses[ab["endpoint"]])
    ha, hc = connecter(c, codes, A), connecter(c, codes, C)
    url = "/api/admin/push/test"
    assert c.post(url, headers=ha).status_code == 403  # réservé au propriétaire

    # Aucun appareil abonné : rien n'est envoyé, le résultat le dit.
    assert c.post(url, headers=hc).json() == {"push": True, "appareils": 0, "notifies": 0, "erreurs": []}
    assert envois == []

    c.post("/api/push/abonnement", json={**ABONNEMENT, "endpoint": "https://web.push.apple.com/membre"}, headers=ha)
    for e in ("https://web.push.apple.com/proprio-1", "https://fcm.googleapis.com/fcm/send/proprio-2",
              "https://updates.push.services.mozilla.com/proprio-3"):
        c.post("/api/push/abonnement", json={**ABONNEMENT, "endpoint": e}, headers=hc)
    with ix.base() as cx:
        annonces_avant = cx.execute("SELECT COUNT(*) AS n FROM annonces").fetchone()["n"]
    r = c.post(url, headers=hc).json()
    assert r["push"] is True and r["appareils"] == 3 and r["notifies"] == 1 and r["expires"] == 1
    assert sorted(r["erreurs"], key=lambda e: e["code"]) == [{"service": "Mozilla", "code": 403}, {"service": "Google", "code": 410}]
    assert "web.push.apple.com/membre" not in str(envois)  # jamais les appareils des membres
    assert all(charge["texte"].startswith("Notification de test") for _, charge in envois)
    assert "proprio" not in str(r)  # le résultat ne montre pas les adresses d'abonnement
    with ix.base() as cx:
        assert cx.execute("SELECT COUNT(*) AS n FROM annonces").fetchone()["n"] == annonces_avant  # ni popup ni historique
        restants = {x["endpoint"] for x in cx.execute("SELECT endpoint FROM abonnements_push").fetchall()}
    assert "https://fcm.googleapis.com/fcm/send/proprio-2" not in restants  # abonnement expiré effacé
    assert c.get("/api/annonce", headers=ha).json()["annonce"] is None


def test_notification_de_test_desactivee_sans_la_variable(env, monkeypatch):
    """#31 : sans NOTIF_TEST_ACTIVE=1 (la production), la route répond 404 à tous et l'Administration le sait."""
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    monkeypatch.delenv("NOTIF_TEST_ACTIVE", raising=False)
    monkeypatch.setattr(ix, "envoyer_push", lambda *a: (_ for _ in ()).throw(AssertionError("aucun envoi")))
    hc, ha = connecter(c, codes, C), connecter(c, codes, A)
    assert c.post("/api/admin/push/test", headers=hc).status_code == 404
    assert c.post("/api/admin/push/test", headers=ha).status_code == 404  # même réponse pour un membre
    assert c.get("/api/admin/annonces", headers=hc).json()["notif_test"] is False
    for valeur in ("0", "true", ""):  # seule la valeur exacte « 1 » l'active
        monkeypatch.setenv("NOTIF_TEST_ACTIVE", valeur)
        assert c.post("/api/admin/push/test", headers=hc).status_code == 404
    monkeypatch.setenv("NOTIF_TEST_ACTIVE", "1")
    assert c.get("/api/admin/annonces", headers=hc).json()["notif_test"] is True
    assert c.post("/api/admin/push/test", headers=ha).status_code == 403  # activée : réservée au propriétaire


def test_notification_de_test_sans_cles(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    monkeypatch.setenv("NOTIF_TEST_ACTIVE", "1")
    monkeypatch.delenv("VAPID_PUBLIC_KEY", raising=False)
    monkeypatch.delenv("VAPID_PRIVATE_KEY", raising=False)
    monkeypatch.setattr(ix, "envoyer_push", lambda *a: (_ for _ in ()).throw(AssertionError("aucun envoi")))
    hc = connecter(c, codes, C)
    c.post("/api/push/abonnement", json=ABONNEMENT, headers=hc)
    assert c.post("/api/admin/push/test", headers=hc).json() == {"push": False, "appareils": 1, "notifies": 0, "erreurs": []}


# ---------------------------------------------------------------- 0.7.3, lot 4 et BUG-02

def test_bug02_adresse_bloquee_apres_effacement_par_le_proprietaire(env, monkeypatch):
    """BUG-02 : un compte bloqué puis supprimé par le propriétaire ne se réinscrit pas avec la même adresse ;
    seule une empreinte HMAC est gardée, jamais l'adresse en clair."""
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    connecter(c, codes, A)
    hc = connecter(c, codes, C)
    comptes = {x["email"]: x for x in c.get("/api/admin/comptes", headers=hc).json()}
    ida = comptes[A]["id"]
    assert c.post(f"/api/admin/comptes/{ida}/blocage", json={"bloque": True}, headers=hc).status_code == 200
    r = c.request("DELETE", f"/api/admin/comptes/{ida}", json={"confirmation": A}, headers=hc)
    assert r.status_code == 204
    with ix.base() as cx:
        lignes = cx.execute("SELECT empreinte FROM adresses_bloquees").fetchall()
        assert {"empreinte": ix._empreinte_adresse(A)} in lignes
        assert all(A not in l["empreinte"] and "@" not in l["empreinte"] for l in lignes)
    codes.pop(A, None)
    assert c.post("/api/auth/demande", json={"email": " Test-A@Example.com "}).status_code == 200  # même réponse
    assert A not in codes
    # Code obtenu avant l'effacement (ou deviné) : la vérification refuse aussi.
    with ix.base() as cx:
        cx.execute("INSERT INTO codes (email, hash, expire, cree) VALUES (%s, %s, %s, %s)",
                   (A, ix._hash_code(A, "123456"), int(ix.time.time()) + 600, int(ix.time.time())))
    assert c.post("/api/auth/verification", json={"email": A, "code": "123456"}).status_code == 403
    # Une autre adresse n'est pas touchée.
    connecter(c, codes, B)
    # Levée par le script (même secret que le site) : la personne peut recréer un compte.
    sys.path.insert(0, str(ix.Path(__file__).resolve().parent.parent / "scripts"))
    from debloquer import debloquer
    with ix.connecter() as cx:
        assert debloquer(cx, leves=[A]) == [f"adresse bloquée {A} : enregistrée"]
        debloquer(cx, leves=[A], appliquer=True)
    with ix.base() as cx:
        assert cx.execute("SELECT 1 FROM adresses_bloquees WHERE empreinte = %s", (ix._empreinte_adresse(A),)).fetchone() is None
    connecter(c, codes, A)


def test_bug02_sans_secret_le_compte_bloque_n_est_pas_efface(env, monkeypatch):
    """Sans SM_SECRET_ADRESSES, l'empreinte ne peut pas être gardée : le blocage prime, le compte attend."""
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    ha, hc = connecter(c, codes, A), connecter(c, codes, C)
    assert supprimer(c, ha, A).status_code == 200
    ida = {x["email"]: x for x in c.get("/api/admin/comptes", headers=hc).json()}[A]["id"]
    assert c.post(f"/api/admin/comptes/{ida}/blocage", json={"bloque": True}, headers=hc).status_code == 200
    monkeypatch.delenv("SM_SECRET_ADRESSES")
    assert _purger(A) == 0
    r = c.request("DELETE", f"/api/admin/comptes/{ida}", json={"confirmation": A}, headers=hc)
    assert r.status_code == 503 and "SM_SECRET_ADRESSES" in r.json()["detail"]
    with ix.base() as cx:
        assert cx.execute("SELECT 1 FROM users WHERE id = %s", (ida,)).fetchone()
    monkeypatch.setenv("SM_SECRET_ADRESSES", "secret-adresses-de-test")
    assert _purger(A) == 1
    codes.pop(A, None)
    c.post("/api/auth/demande", json={"email": A})
    assert A not in codes


def test_bug02_deblocage_et_compte_non_bloque_sans_empreinte(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    ha, hc = connecter(c, codes, A), connecter(c, codes, C)
    ida = {x["email"]: x for x in c.get("/api/admin/comptes", headers=hc).json()}[A]["id"]
    c.post(f"/api/admin/comptes/{ida}/blocage", json={"bloque": True}, headers=hc)
    assert c.post(f"/api/admin/comptes/{ida}/blocage", json={"bloque": False}, headers=hc).status_code == 200
    ha = connecter(c, codes, A)
    assert supprimer(c, ha, A).status_code == 200
    assert _purger(A) == 1
    with ix.base() as cx:
        assert cx.execute("SELECT 1 FROM adresses_bloquees WHERE empreinte = %s", (ix._empreinte_adresse(A),)).fetchone() is None
    connecter(c, codes, A)  # compte non bloqué : aucune trace, réinscription libre


def test_wiki_par_code_principal_secondaire_inconnu_et_forme(env, monkeypatch):
    """P-F-01 : /wiki/code/{code} trouve la fiche par son code principal ou secondaire, sous la forme de /wiki."""
    c, codes = env
    monkeypatch.setenv("OWNER_EMAIL", C)
    ha, hc = connecter(c, codes, A), connecter(c, codes, C)
    c.put("/api/cans", json=canette(nom="Mango"), headers=ha)
    with ix.base() as cx:  # code réel : hors du ménage de la fixture
        cx.execute("DELETE FROM wiki WHERE ean = '4006381333931'")
        cx.execute("DELETE FROM wiki_codes WHERE ean IN ('4006381333931', '5000112548167') OR fiche = '4006381333931'")
    # Code réel associé à la fiche de code interne : il devient le code principal, l'interne reste secondaire.
    assert c.post("/api/wiki/2000000000015/code-barres", json={"ean": "4006381333931"}, headers=hc).status_code == 200
    # Puis un code supplémentaire (autre pays).
    assert c.post("/api/wiki/4006381333931/code-barres", json={"ean": "5000112548167"}, headers=hc).status_code == 200
    attendue = fiche(c, ha, "4006381333931")
    assert attendue and attendue["codes"] == ["5000112548167"]
    for code in ("4006381333931", "5000112548167", " 5000112548167 "):
        r = c.get(f"/api/wiki/code/{code}", headers=ha)
        assert r.status_code == 200 and r.json()["fiche"] == attendue, code
    assert c.get("/api/wiki/code/4006381333948", headers=ha).json() == {"fiche": None}
    assert c.get("/api/wiki/code/" + "1" * 80, headers=ha).json() == {"fiche": None}
    assert c.get("/api/wiki/code/2000000000015").status_code == 401
    # Vue du propriétaire : mêmes champs que dans son /wiki (modération, provenance…).
    assert c.get("/api/wiki/code/5000112548167", headers=hc).json()["fiche"] == fiche(c, hc, "4006381333931")
    # Fiche refusée : absente pour un membre, visible du propriétaire.
    c.post("/api/wiki/4006381333931/moderation", json={"decision": "refusee", "motif": "Photo"}, headers=hc)
    assert c.get("/api/wiki/code/4006381333931", headers=ha).json() == {"fiche": None}
    assert c.get("/api/wiki/code/5000112548167", headers=ha).json() == {"fiche": None}
    assert c.get("/api/wiki/code/5000112548167", headers=hc).json()["fiche"]["moderation"] == "refusee"
    with ix.base() as cx:
        cx.execute("DELETE FROM wiki WHERE ean = '4006381333931'")
        cx.execute("DELETE FROM wiki_codes WHERE fiche = '4006381333931'")


def test_migration_24_index_utilises_et_requetes_reecrites(env, monkeypatch):
    """P-API-01 et D-03 : les index de la migration 24 existent, et la règle « doubles » n'est écrite qu'une fois."""
    with ix.base() as cx:
        noms = {r["indexname"] for r in cx.execute("SELECT indexname FROM pg_indexes WHERE tablename IN "
                                                   "('collection', 'signalements_membres')").fetchall()}
    assert {"collection_ean_doubles", "signalements_membres_signale"} <= noms
    source = open(ix.__file__, encoding="utf-8").read()
    assert source.count("c.ean IN (SELECT k.ean FROM wiki_codes k WHERE k.fiche = wiki.ean)") == 0
    assert "c.ean = wiki.ean OR" not in source and "c.ean = e.fiche OR" not in source and "c.ean = r.fiche OR" not in source


def test_echanges_relu_n_insere_pas_une_paire_deja_connue(env):
    """P-API-03 : relire /echanges ne retente aucune insertion pour une paire existante (même annulée)."""
    c, codes = env
    ha, hb = _mise_en_relation(c, codes)
    assert len(_echanges(c, hb)["notifications"]) == 1  # première lecture : la paire est créée
    with ix.base() as cx:
        avant = cx.execute("SELECT COUNT(*) AS n, MAX(id) AS m FROM echanges").fetchone()
        eid = cx.execute("SELECT nextval(pg_get_serial_sequence('echanges', 'id')) AS v").fetchone()["v"]
    for _ in range(3):
        _echanges(c, ha), _echanges(c, hb)
    with ix.base() as cx:
        apres = cx.execute("SELECT COUNT(*) AS n, MAX(id) AS m FROM echanges").fetchone()
        suivant = cx.execute("SELECT nextval(pg_get_serial_sequence('echanges', 'id')) AS v").fetchone()["v"]
    assert apres == avant
    assert suivant == eid + 1  # aucune insertion tentée (une tentative en conflit consommerait la séquence)


def test_cans_partage_doubles_lu_une_fois_meme_forme(env):
    """P-API-06 : /cans garde partage_doubles dans chaque ligne, à jour du réglage du compte."""
    c, codes = env
    ha = connecter(c, codes, A)
    c.put("/api/cans", json=canette(nom="Mango"), headers=ha)
    c.put("/api/cans", json=canette(ean="2000000000022", nom="Monster Ultra"), headers=ha)
    assert {x["partage_doubles"] for x in c.get("/api/cans", headers=ha).json()} == {True}
    c.patch("/api/auth/partage-doubles", json={"echange": False}, headers=ha)
    lignes = c.get("/api/cans", headers=ha).json()
    assert len(lignes) == 2 and {x["partage_doubles"] for x in lignes} == {False}
    assert c.get("/api/cans/2000000000022", headers=ha).json()["partage_doubles"] is False
