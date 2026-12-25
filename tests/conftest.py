"""Les tests écrivent dans une vraie base Postgres : variable dédiée exigée, jamais la production."""
import os
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

URL_TEST = os.environ.get("TEST_DATABASE_URL")
if not URL_TEST:
    pytest.skip("TEST_DATABASE_URL non défini", allow_module_level=True)

os.environ["DATABASE_URL"] = URL_TEST
os.environ["SESSION_SECRET"] = "secret-de-test"
os.environ["SM_SECRET_ADRESSES"] = "secret-adresses-de-test"  # BUG-02 : empreintes des adresses bloquées
# Les tests utilisent les seuils définis dans api/index.py, pas ceux de .env.local.
for nom in (
    "SM_DEMANDES_MAX_IP",
    "SM_DEMANDES_MAX_IP_JOUR",
    "SM_DEMANDES_MAX_HEURE",
):
    os.environ.pop(nom, None)
os.environ.pop("RESEND_API_KEY", None)
os.environ.pop("OWNER_EMAIL", None)


@pytest.fixture(scope="session", autouse=True)
def schema():
    import api.index as ix

    with ix.connecter() as cx:
        ix.appliquer_migrations(cx)


@pytest.fixture()
def accueil_reinitialise():
    """Message d'accueil remis à zéro après le test."""
    import api.index as ix

    yield
    with ix.base() as cx:
        cx.execute("DELETE FROM accueil")
