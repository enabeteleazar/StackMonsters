"""Tests du garde-fou de scripts/migrer_schema.py, sans base réelle : connexion simulée.

    python -m pytest scripts/tests -q
"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from scripts import migrer_schema as ms  # noqa: E402

PROD = "postgresql://u:secret@ep-prod-abcdef-123456.us-east-1.aws.neon.tech/neondb?sslmode=require"
PREVIEW = "postgresql://u:secret@ep-preview-zz-999999-pooler.us-east-1.aws.neon.tech/neondb"
LOCALE = "postgresql://postgres@127.0.0.1:55432/test_x"


class FausseConnexion:
    def __init__(self, faites: set[int] | None):
        self.faites = faites
        self.appliquee = False
        self.commits = 0

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False

    def commit(self):
        self.commits += 1

    def execute(self, sql, *_a):
        cx = self

        class R:
            def fetchone(self):
                return {"t": "schema_migrations" if cx.faites is not None else None}

            def fetchall(self):
                return [{"version": v} for v in sorted(cx.faites or ())]

        return R()


@pytest.fixture
def base(monkeypatch):
    """Base simulée : MIGRATIONS 1..5 ; appliquer_migrations ne fait que noter l'appel."""
    etat = {}

    def regler(url: str, faites: set[int] | None, prod_hote: str = "ep-prod-abcdef-123456.us-east-1.aws.neon.tech"):
        cx = FausseConnexion(faites)
        etat["cx"] = cx
        monkeypatch.setenv("DATABASE_URL", url)
        monkeypatch.setenv("SM_PROD_DB_HOST", prod_hote)
        monkeypatch.setattr(ms, "MIGRATIONS", [(v, "SQL") for v in range(1, 6)])
        monkeypatch.setattr(ms, "connecter", lambda: cx)

        def appliquer(c):
            c.appliquee = True
            return [v for v in range(1, 6) if v not in (faites or set())]

        monkeypatch.setattr(ms, "appliquer_migrations", appliquer)
        monkeypatch.setattr(ms, "entree_interactive", lambda: True)
        return cx

    return regler


def repondre(monkeypatch, texte):
    monkeypatch.setattr("builtins.input", lambda _i="": texte)


def interdit(monkeypatch):
    monkeypatch.setattr("builtins.input", lambda _i="": pytest.fail("aucune question attendue"))


def test_base_a_jour_aucune_question(base, monkeypatch, capsys):
    cx = base(PROD, {1, 2, 3, 4, 5})
    interdit(monkeypatch)
    assert ms.main([]) == 0
    assert not cx.appliquee
    assert capsys.readouterr().out.strip() == "Base déjà à jour."  # sortie inchangée (check-list, 2e passage)


def test_base_locale_aucune_question(base, monkeypatch, capsys):
    cx = base(LOCALE, {1, 2, 3})
    interdit(monkeypatch)
    assert ms.main([]) == 0
    assert cx.appliquee
    sortie = capsys.readouterr().out
    assert "locale (127.0.0.1 / test_x)" in sortie
    assert "version 3 → 5" in sortie
    assert "Migrations appliquées : [4, 5]" in sortie


def test_base_distante_oui_applique(base, monkeypatch, capsys):
    cx = base(PROD, {1, 2, 3, 4})
    repondre(monkeypatch, "OUI")
    assert ms.main([]) == 0
    assert cx.appliquee
    assert cx.commits >= 1  # lecture validée avant la question
    sortie = capsys.readouterr().out
    assert "PRODUCTION (déclarée dans SM_PROD_DB_HOST)" in sortie
    assert "version 4 → 5 (migrations à appliquer : [5])" in sortie
    assert "Migrations appliquées : [5]" in sortie


@pytest.mark.parametrize("reponse", ["", "oui", "non", "y"])
def test_base_distante_autre_reponse_annule(base, monkeypatch, capsys, reponse):
    cx = base(PROD, {1, 2, 3, 4})
    repondre(monkeypatch, reponse)
    assert ms.main([]) == 1
    assert not cx.appliquee
    assert "Annulé" in capsys.readouterr().out


def test_base_distante_sans_terminal_refuse(base, monkeypatch, capsys):
    cx = base(PREVIEW, set())
    monkeypatch.setattr(ms, "entree_interactive", lambda: False)
    interdit(monkeypatch)
    assert ms.main([]) == 1
    assert not cx.appliquee
    assert "--confirmer" in capsys.readouterr().out


def test_option_confirmer_non_interactive(base, monkeypatch, capsys):
    cx = base(PREVIEW, None)  # base neuve : pas encore de table schema_migrations
    monkeypatch.setattr(ms, "entree_interactive", lambda: False)
    interdit(monkeypatch)
    assert ms.main(["--confirmer"]) == 0
    assert cx.appliquee
    sortie = capsys.readouterr().out
    assert "version 0 → 5" in sortie
    assert "PRODUCTION" not in sortie


def test_aucun_secret_affiche(base, monkeypatch, capsys):
    base(PROD, {1})
    repondre(monkeypatch, "non")
    ms.main([])
    sortie = capsys.readouterr().out
    assert "secret" not in sortie
    assert "ep-prod-abcdef-123456" not in sortie  # identifiant d'endpoint masqué
    assert "ep-pro…3456.us-east-1.aws.neon.tech" in sortie


def test_url_illisible_traitee_comme_distante():
    locale, description = ms.decrire_base("mysql://x", env={})
    assert not locale
    assert "illisible" in description
