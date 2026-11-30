"""Tests de scripts/status.py avec un faux vercel (faux_vercel.py) : aucun réseau, aucune action Vercel réelle.

Sûreté : SM_VERCEL_BIN désigne le faux, et PATH est réduit à /usr/bin:/bin, où la vraie CLI Vercel n'est pas
installée ; le GET de la page d'accueil (mode_en_ligne) est remplacé. Lancement :
    python -m pytest scripts/tests -q
"""

from __future__ import annotations

import importlib.util
import json
import shutil
import sys
import urllib.request
from pathlib import Path

import pytest

ICI = Path(__file__).resolve().parent
SCRIPT = ICI.parent / "status.py"
FAUX = ICI / "faux_vercel.py"
MODIFICATRICES = ("env", "redeploy", "promote", "rollback", "deploy", "alias")


@pytest.fixture
def projet(tmp_path, monkeypatch):
    """Copie de status.py dans un faux projet lié (.vercel/repo.json), avec le faux vercel injecté."""
    racine = tmp_path / "projet"
    (racine / "scripts").mkdir(parents=True)
    (racine / ".vercel").mkdir()
    (racine / ".vercel" / "repo.json").write_text("{}")
    shutil.copy(SCRIPT, racine / "scripts" / "status.py")
    journal = tmp_path / "journal"
    journal.mkdir()

    for nom in ("SIMULATION", "SANS_REDEPLOIEMENT", "FAUX_INSPECT_ECHEC", "FAUX_TARGET", "FAUX_ETAT",
                "FAUX_ALIAS_FIGE", "FAUX_ENV_ADD_RC", "FAUX_REDEPLOY_RC"):
        monkeypatch.delenv(nom, raising=False)
    monkeypatch.setenv("PATH", "/usr/bin:/bin")
    monkeypatch.setenv("SM_VERCEL_BIN", str(FAUX))
    monkeypatch.setenv("FAUX_VERCEL_DOSSIER", str(journal))

    spec = importlib.util.spec_from_file_location(f"status_test_{id(tmp_path)}", racine / "scripts" / "status.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module.mode_en_ligne = lambda: "PRODUCTION"
    module.ATTENTES_ALIAS = (0, 0)
    module.entree_interactive = lambda: True
    monkeypatch.chdir(tmp_path)

    class Projet:
        status = module

        @staticmethod
        def appels() -> list[dict]:
            fichier = journal / "journal.jsonl"
            if not fichier.exists():
                return []
            return [json.loads(ligne) for ligne in fichier.read_text().splitlines()]

        @classmethod
        def modifications(cls) -> list[list[str]]:
            return [a["args"] for a in cls.appels() if a["args"][0] in MODIFICATRICES]

    return Projet


def repondre(monkeypatch, texte: str) -> None:
    monkeypatch.setattr("builtins.input", lambda _invite="": texte)


def test_faux_vercel_seulement():
    """Garde-fou des tests eux-mêmes : la vraie CLI n'est pas joignable avec le PATH réduit."""
    assert shutil.which("vercel", path="/usr/bin:/bin") is None


def test_confirmation_oui_reconstruit_le_deploiement_servi(projet, monkeypatch, capsys):
    repondre(monkeypatch, "OUI")
    assert projet.status.main(["maintenance"]) == 0
    sortie = capsys.readouterr().out
    assert projet.modifications() == [
        ["env", "add", "STATUS_APP", "--environment", "production", "--no-sensitive", "--force", "--yes"],
        ["redeploy", "https://projet-servi.vercel.app", "--environment", "production"],
    ]
    assert [a["stdin"] for a in projet.appels() if a["args"][:2] == ["env", "add"]] == ["MAINTENANCE"]
    # Jamais l'ancien « dernier READY » (vercel list) : c'est la version retirée après un retour arrière.
    assert not [a for a in projet.appels() if a["args"][0] == "list"]
    assert "Déploiement servi : https://projet-servi.vercel.app (dpl_servi" in sortie
    assert "Site en MAINTENANCE." in sortie
    assert "https://projet-nouveau.vercel.app" in sortie


def test_recapitulatif_affiche_avant_la_question(projet, monkeypatch, capsys):
    vu = {}

    def question(_invite=""):
        vu["avant"] = capsys.readouterr().out
        vu["modifs"] = projet.modifications()
        return "OUI"

    monkeypatch.setattr("builtins.input", question)
    assert projet.status.main(["production"]) == 0
    for attendu in ("Projet Vercel     : projet-test", "Mode en ligne     : PRODUCTION",
                    "Mode demandé      : PRODUCTION", "reconstruire https://projet-servi.vercel.app"):
        assert attendu in vu["avant"]
    assert vu["modifs"] == []  # rien n'est modifié avant la réponse


@pytest.mark.parametrize("reponse", ["", "oui", "non", "OUI !", "o"])
def test_toute_autre_reponse_annule_sans_rien_modifier(projet, monkeypatch, capsys, reponse):
    repondre(monkeypatch, reponse)
    assert projet.status.main(["maintenance"]) == 1
    assert projet.modifications() == []
    assert "Annulé : rien n'a été modifié." in capsys.readouterr().out


def test_sans_terminal_ni_oui_refuse(projet, monkeypatch, capsys):
    projet.status.entree_interactive = lambda: False
    monkeypatch.setattr("builtins.input", lambda _i="": pytest.fail("aucune question sans terminal"))
    assert projet.status.main(["maintenance"]) == 1
    assert projet.modifications() == []
    assert "--oui" in capsys.readouterr().out


def test_option_oui_sans_terminal(projet, monkeypatch):
    projet.status.entree_interactive = lambda: False
    monkeypatch.setattr("builtins.input", lambda _i="": pytest.fail("--oui : aucune question"))
    assert projet.status.main(["production", "--oui"]) == 0
    assert [a["stdin"] for a in projet.appels() if a["args"][:2] == ["env", "add"]] == ["PRODUCTION"]


@pytest.mark.parametrize("par_variable", [True, False])
def test_simulation_ne_modifie_rien_et_ne_demande_rien(projet, monkeypatch, capsys, par_variable):
    monkeypatch.setattr("builtins.input", lambda _i="": pytest.fail("simulation : aucune question"))
    if par_variable:
        monkeypatch.setenv("SIMULATION", "1")
        arguments = ["maintenance"]
    else:
        arguments = ["maintenance", "--simulation"]
    assert projet.status.main(arguments) == 0
    sortie = capsys.readouterr().out
    assert projet.modifications() == []
    assert [a["args"][0] for a in projet.appels()] == ["whoami", "inspect"]  # lectures seulement
    assert "[simulation] printf '%s' 'MAINTENANCE' | vercel env add STATUS_APP" in sortie
    assert "[simulation] vercel redeploy https://projet-servi.vercel.app --environment production" in sortie


def test_ancienne_forme_avec_double_tiret(projet, monkeypatch):
    repondre(monkeypatch, "OUI")
    assert projet.status.main(["--", "Maintenance"]) == 0


def test_mode_inconnu(projet):
    with pytest.raises(SystemExit) as fin:
        projet.status.main(["--", "pause"])
    assert fin.value.code == 2
    assert projet.appels() == []


@pytest.mark.parametrize("reglage", [{"FAUX_INSPECT_ECHEC": "1"}, {"FAUX_TARGET": "preview"},
                                     {"FAUX_ETAT": "BUILDING"}])
def test_deploiement_servi_douteux_rien_n_est_modifie(projet, monkeypatch, capsys, reglage):
    for cle, valeur in reglage.items():
        monkeypatch.setenv(cle, valeur)
    monkeypatch.setattr("builtins.input", lambda _i="": pytest.fail("refus avant la question"))
    assert projet.status.main(["maintenance"]) == 1
    assert projet.modifications() == []
    assert "Rien n'a été modifié." in capsys.readouterr().out


def test_domaine_non_rebascule_signale(projet, monkeypatch, capsys):
    """Retour arrière instantané actif : le nouveau déploiement n'est pas en ligne, il faut le dire."""
    monkeypatch.setenv("FAUX_ALIAS_FIGE", "1")
    repondre(monkeypatch, "OUI")
    assert projet.status.main(["maintenance"]) == 1
    sortie = capsys.readouterr().out
    assert "sert toujours https://projet-servi.vercel.app" in sortie
    assert "Site en MAINTENANCE." not in sortie


def test_variable_perdue_signalee_et_pas_de_redeploiement(projet, monkeypatch, capsys):
    monkeypatch.setenv("FAUX_ENV_ADD_RC", "1,1")
    repondre(monkeypatch, "OUI")
    assert projet.status.main(["maintenance"]) == 1
    sortie = capsys.readouterr().out
    assert "le prochain build serait en PRODUCTION" in sortie
    assert [m[:2] for m in projet.modifications()] == [["env", "add"], ["env", "rm"], ["env", "add"]]


def test_remplacement_refuse_puis_reussi(projet, monkeypatch):
    monkeypatch.setenv("FAUX_ENV_ADD_RC", "1,0")
    repondre(monkeypatch, "OUI")
    assert projet.status.main(["maintenance"]) == 0
    assert [m[:2] for m in projet.modifications()] == [["env", "add"], ["env", "rm"], ["env", "add"], ["redeploy", "https://projet-servi.vercel.app"]]


def test_sans_redeploiement(projet, monkeypatch, capsys):
    monkeypatch.setenv("SANS_REDEPLOIEMENT", "1")
    repondre(monkeypatch, "OUI")
    assert projet.status.main(["maintenance"]) == 0
    assert [m[:2] for m in projet.modifications()] == [["env", "add"]]
    assert "Redéploiement non lancé" in capsys.readouterr().out


def test_redeploiement_en_echec(projet, monkeypatch, capsys):
    monkeypatch.setenv("FAUX_REDEPLOY_RC", "1")
    repondre(monkeypatch, "OUI")
    assert projet.status.main(["maintenance"]) == 1
    assert "le redéploiement a échoué" in capsys.readouterr().out


def test_projet_non_lie(projet, monkeypatch, capsys):
    (Path(projet.status.RACINE_PROJET) / ".vercel" / "repo.json").unlink()
    assert projet.status.main(["maintenance"]) == 1
    assert projet.appels() == []
    assert "vercel link" in capsys.readouterr().out


class _Reponse:
    def __init__(self, page: str):
        self.page = page.encode()

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False

    def read(self, _n=-1):
        return self.page


@pytest.mark.parametrize(("page", "attendu"), [
    ("<title>StackMonsters — Maintenance</title>", "MAINTENANCE"),
    ("<title>StackMonsters — collection Monster</title>", "PRODUCTION"),
])
def test_mode_en_ligne(monkeypatch, page, attendu):
    spec = importlib.util.spec_from_file_location("status_mode", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    monkeypatch.setattr(urllib.request, "urlopen", lambda *_a, **_k: _Reponse(page))
    assert module.mode_en_ligne() == attendu


def test_mode_en_ligne_injoignable(monkeypatch):
    spec = importlib.util.spec_from_file_location("status_mode2", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)

    def panne(*_a, **_k):
        raise OSError("réseau coupé")

    monkeypatch.setattr(urllib.request, "urlopen", panne)
    assert module.mode_en_ligne() == "inconnu"


if __name__ == "__main__":
    sys.exit(pytest.main([__file__, "-q"]))
