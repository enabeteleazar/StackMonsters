#!/usr/bin/env python3
"""Applique les migrations manquantes à la base désignée par DATABASE_URL.

    DATABASE_URL=postgresql://... python scripts/migrer_schema.py
    DATABASE_URL=postgresql://... python scripts/migrer_schema.py --confirmer   (sans question)

À lancer AVANT de déployer une version qui ajoute une migration : l'API répond 503 tant que la base
est en retard. Sans effet si la base est à jour ; tout passe dans une seule transaction.

Garde-fou (0.7.3, I-28) : avant d'appliquer quoi que ce soit, le script affiche la base visée (identifiant
d'endpoint masqué, jamais l'URL ni le mot de passe) et la version du schéma, actuelle → cible. Si la base
n'est pas locale, il attend la saisie de « OUI » ; --confirmer donne cette confirmation d'avance (usage sans
terminal). Sans terminal et sans --confirmer, il refuse. Base locale, ou base déjà à jour : aucune question.
"""

from __future__ import annotations

import argparse
import os
import sys
import urllib.parse
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from api.index import MIGRATIONS, appliquer_migrations, connecter  # noqa: E402
from scripts.garde_prod import Illisible, _endpoint, _est_local, _separer, hotes  # noqa: E402


def _masquer(texte: str, debut: int = 6, fin: int = 4) -> str:
    return texte if len(texte) <= debut + fin + 1 else f"{texte[:debut]}…{texte[-fin:]}"


def decrire_base(url: str, env: dict[str, str] | None = None) -> tuple[bool, str]:
    """(locale, description sans secret) de la base de DATABASE_URL."""
    env = os.environ if env is None else env
    try:
        liste = hotes(url, env)
    except Illisible as exc:
        return False, f"illisible ({exc}) : traitée comme distante"
    distants = [h for h in liste if not _est_local(h)]
    if not distants:
        base = urllib.parse.urlsplit(url).path.lstrip("/") if "://" in url else ""
        return True, f"locale ({', '.join(liste) or 'socket Unix'}{' / ' + base if base else ''})"
    prod = {_endpoint(h) for h in _separer(env.get("SM_PROD_DB_HOST", ""))}
    morceaux = []
    for hote in distants:
        nom, _, domaine = hote.lower().partition(".")
        morceaux.append(f"{_masquer(nom)}{'.' + domaine if domaine else ''}")
    description = "distante : " + ", ".join(morceaux)
    if any(_endpoint(h) in prod for h in distants):
        description += "  <<< PRODUCTION (déclarée dans SM_PROD_DB_HOST) >>>"
    return False, description


def entree_interactive() -> bool:
    return sys.stdin.isatty()


def confirmer(deja: bool) -> bool:
    if deja:
        print("Confirmation donnée d'avance (--confirmer).")
        return True
    if not entree_interactive():
        print("Refusé : base distante et aucun terminal pour confirmer. Ajoute --confirmer si la décision est prise.")
        return False
    try:
        reponse = input("Base distante : tape OUI (en majuscules) pour appliquer ces migrations : ")
    except EOFError:
        reponse = ""
    return reponse.strip() == "OUI"


def main(arguments: list[str] | None = None) -> int:
    parseur = argparse.ArgumentParser(
        prog="scripts/migrer_schema.py",
        description="Applique les migrations manquantes à la base de DATABASE_URL.",
    )
    parseur.add_argument(
        "--confirmer", action="store_true",
        help="confirme d'avance pour une base distante (sinon : saisir OUI)",
    )
    options = parseur.parse_args(arguments)

    url = os.environ.get("DATABASE_URL") or os.environ.get("POSTGRES_URL") or ""
    locale, description = decrire_base(url)
    cible = MIGRATIONS[-1][0]

    with connecter() as cx:
        existe = cx.execute("SELECT to_regclass('schema_migrations') AS t").fetchone()["t"]
        faites: set[int] = set()
        if existe:
            faites = {r["version"] for r in cx.execute("SELECT version FROM schema_migrations").fetchall()}
        cx.commit()  # lecture terminée : aucune transaction ouverte pendant la question
        manquantes = [version for version, _sql in MIGRATIONS if version not in faites]
        if not manquantes:
            print("Base déjà à jour.")
            return 0

        print(f"Base visée : {description}")
        print(f"Schéma : version {max(faites, default=0)} → {cible} (migrations à appliquer : {manquantes})")
        if not locale and not confirmer(options.confirmer):
            print("Annulé : aucune migration appliquée.")
            return 1

        appliquees = appliquer_migrations(cx)
    print(f"Migrations appliquées : {appliquees}" if appliquees else "Base déjà à jour.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
