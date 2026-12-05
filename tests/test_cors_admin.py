"""SM-038 : l'API accepte les appels du Dashboard (autre origine) seulement depuis SM_ADMIN_ORIGINS ; l'autorisation
reste celle des routes (jeton du compte propriétaire, 403 sinon)."""
import api.index as ix
from test_api import A, connecter, env  # noqa: F401  (env est une fixture)

DASH = "https://dashboard.example.com"
O = "test-o@example.com"


def _preflight(c, origine, methode="GET", chemin="/api/admin/comptes"):
    return c.options(chemin, headers={"Origin": origine, "Access-Control-Request-Method": methode,
                                      "Access-Control-Request-Headers": "authorization, content-type"})


def test_sans_variable_aucune_reponse_cors(env, monkeypatch):
    c, _ = env
    monkeypatch.delenv("SM_ADMIN_ORIGINS", raising=False)
    r = _preflight(c, DASH)
    assert "access-control-allow-origin" not in r.headers
    assert "access-control-allow-origin" not in c.get("/api/auth/moi", headers={"Origin": DASH}).headers


def test_origine_du_dashboard_acceptee_avec_le_jeton(env, monkeypatch):
    c, codes = env
    monkeypatch.setenv("SM_ADMIN_ORIGINS", f"{DASH}/, http://127.0.0.1:5191")
    monkeypatch.setenv("OWNER_EMAIL", O)
    r = _preflight(c, DASH, "DELETE")
    assert r.status_code == 200 and r.headers["access-control-allow-origin"] == DASH
    assert "authorization" in r.headers["access-control-allow-headers"].lower()
    assert "DELETE" in r.headers["access-control-allow-methods"]
    assert "access-control-allow-credentials" not in r.headers  # jeton en en-tête, jamais de cookie
    # Parcours de connexion du Dashboard : demande, vérification, puis routes protégées.
    assert c.post("/api/auth/demande", json={"email": O}, headers={"Origin": DASH}).headers[
        "access-control-allow-origin"] == DASH
    r = c.post("/api/auth/verification", json={"email": O, "code": codes[O]}, headers={"Origin": DASH})
    h = {"Authorization": f"Bearer {r.json()['token']}", "Origin": DASH}
    r = c.get("/api/admin/comptes", headers=h)
    assert r.status_code == 200 and r.headers["access-control-allow-origin"] == DASH
    assert "Origin" in r.headers["vary"] and "Authorization" in r.headers["vary"]
    # Un membre : la réponse CORS passe (le Dashboard affiche le refus), mais l'API refuse (403).
    hm = {**connecter(c, codes, A), "Origin": DASH}
    for methode, chemin in (("GET", "/api/admin/comptes"), ("GET", "/api/stats"), ("GET", "/api/admin/fusions"),
                            ("GET", "/api/admin/signalements-membres"), ("GET", "/api/admin/annonces"),
                            ("GET", "/api/admin/accueil")):
        r = c.request(methode, chemin, headers=hm)
        assert r.status_code == 403 and r.headers["access-control-allow-origin"] == DASH, chemin
    # Sans jeton : 401, lisible par le Dashboard.
    r = c.get("/api/admin/comptes", headers={"Origin": DASH})
    assert r.status_code == 401 and r.headers["access-control-allow-origin"] == DASH
    # Seconde origine de la liste (Dashboard local).
    assert _preflight(c, "http://127.0.0.1:5191").headers["access-control-allow-origin"] == "http://127.0.0.1:5191"


def test_autre_origine_refusee(env, monkeypatch):
    c, _ = env
    monkeypatch.setenv("SM_ADMIN_ORIGINS", DASH)
    for origine in ("https://evil.example.com", "https://dashboard.example.com.evil.com", "null", "http://dashboard.example.com"):
        r = _preflight(c, origine)
        assert r.status_code == 400 and "access-control-allow-origin" not in r.headers, origine
        assert "access-control-allow-origin" not in c.get("/api/auth/moi", headers={"Origin": origine}).headers


def test_aucune_origine_joker(monkeypatch):
    monkeypatch.setenv("SM_ADMIN_ORIGINS", "*, https://*.vercel.app, https://ok.example.com, pas-une-url")
    monkeypatch.delenv("VERCEL_ENV", raising=False)
    assert ix.origines_admin() == ("https://ok.example.com",)
    # En production, https seulement (un Dashboard local n'y a rien à faire).
    monkeypatch.setenv("SM_ADMIN_ORIGINS", "http://127.0.0.1:5191,https://ok.example.com")
    monkeypatch.setenv("VERCEL_ENV", "production")
    assert ix.origines_admin() == ("https://ok.example.com",)
