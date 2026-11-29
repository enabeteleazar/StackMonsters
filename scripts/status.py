#!/usr/bin/env python3
"""Active ou désactive le mode maintenance de STACKMONSTERS en production.

Utilisation (depuis la racine du projet) :
  scripts/status.py maintenance
  scripts/status.py production
  (l'ancienne forme « scripts/status.py -- maintenance » reste acceptée)

Options via variables d'environnement :
  SIMULATION=1          affiche les commandes Vercel sans rien modifier
  SANS_REDEPLOIEMENT=1  enregistre STATUS_APP sans reconstruire le site

STATUS_APP est lue au build (vite.config.ts). Il faut donc reconstruire le
dernier déploiement de production pour appliquer le changement de mode.
"""

from __future__ import annotations

import argparse
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

VARIABLE = "STATUS_APP"
ENVIRONNEMENT = "production"
RACINE_PROJET = Path(__file__).resolve().parent.parent
SIMULATION = os.getenv("SIMULATION", "0") == "1"
SANS_REDEPLOIEMENT = os.getenv("SANS_REDEPLOIEMENT", "0") == "1"


class ErreurCommande(Exception):
    """Erreur lors de l'exécution d'une commande externe."""


def lancer(
    arguments: list[str],
    *,
    entree: str | None = None,
    afficher: bool = True,
    verifier: bool = True,
) -> subprocess.CompletedProcess[str]:
    """Exécute une commande et retourne son résultat."""
    try:
        resultat = subprocess.run(
            arguments,
            input=entree,
            text=True,
            capture_output=not afficher,
            check=False,
        )
    except FileNotFoundError as exc:
        raise ErreurCommande(f"Commande introuvable : {arguments[0]}") from exc

    if verifier and resultat.returncode != 0:
        details = resultat.stderr.strip() if resultat.stderr else ""
        if not details and resultat.stdout:
            details = resultat.stdout.strip()
        raise ErreurCommande(
            details or f"La commande a échoué (code {resultat.returncode})."
        )
    return resultat


def vercel_modifie(*arguments: str) -> bool:
    """Lance une commande Vercel modificatrice, ou l'affiche en simulation."""
    commande = ["vercel", *arguments]
    if SIMULATION:
        print("[simulation]", " ".join(commande))
        return True

    resultat = lancer(commande, verifier=False)
    return resultat.returncode == 0


def enregistrer(valeur: str) -> bool:
    """Enregistre STATUS_APP dans l'environnement de production."""
    commande = [
        "vercel", "env", "add", VARIABLE,
        "--environment", ENVIRONNEMENT,
        "--no-sensitive", "--force", "--yes",
    ]

    if SIMULATION:
        print(f"[simulation] printf '%s' '{valeur}' | {' '.join(commande)}")
        return True

    resultat = subprocess.run(
        commande,
        input=valeur,
        text=True,
        check=False,
    )
    if resultat.returncode == 0:
        return True

    print(
        "Remplacement refusé : suppression de l'ancienne variable, "
        "puis nouvel essai..."
    )
    if not vercel_modifie(
        "env", "rm", VARIABLE,
        "--environment", ENVIRONNEMENT, "--yes",
    ):
        print("Attention : la suppression de l'ancienne variable a échoué.")

    resultat = subprocess.run(
        commande,
        input=valeur,
        text=True,
        check=False,
    )
    if resultat.returncode != 0:
        print(
            f"Attention : {VARIABLE} n'existe peut-être plus en {ENVIRONNEMENT}. "
            "Le site en ligne ne change pas ; sans variable, "
            "le prochain build serait en PRODUCTION."
        )
    return resultat.returncode == 0


def trouver_dernier_deploiement() -> str | None:
    """Récupère l'URL du dernier déploiement READY de production."""
    resultat = lancer(
        [
            "vercel", "list",
            "--environment", ENVIRONNEMENT,
            "--status", "READY",
        ],
        afficher=False,
        verifier=False,
    )
    if resultat.returncode != 0:
        details = resultat.stderr.strip()
        if details:
            print(details, file=sys.stderr)
        return None

    correspondance = re.search(
        r"https://[a-z0-9.-]+\.vercel\.app",
        resultat.stdout,
        flags=re.IGNORECASE,
    )
    return correspondance.group(0) if correspondance else None


VALEURS = {
    "maintenance": "MAINTENANCE",
    "production": "PRODUCTION",
}


def lire_arguments(arguments: list[str] | None = None) -> argparse.Namespace:
    """Lit la ligne de commande ; « -- » avant le mode reste accepté (ancienne forme)."""
    parseur = argparse.ArgumentParser(
        prog="scripts/status.py",
        description="Active ou désactive le mode maintenance de STACKMONSTERS en production.",
        epilog="Variables : SIMULATION=1 (aucune modification), SANS_REDEPLOIEMENT=1 (variable seule).",
    )
    parseur.add_argument(
        "mode",
        type=lambda texte: texte.strip().lower(),
        choices=sorted(VALEURS),
        help="mode demandé",
    )
    return parseur.parse_args(arguments)


def main(arguments: list[str] | None = None) -> int:
    valeur = VALEURS[lire_arguments(arguments).mode]

    os.chdir(RACINE_PROJET)

    print("======================================")
    print("       STACKMONSTERS — GESTION DU SITE")
    print("======================================")
    if SIMULATION:
        print("        (simulation : aucune modification)")
    print(f"Mode demandé : {valeur}")
    print()

    if not shutil.which("vercel"):
        print("ERREUR : Vercel CLI n'est pas installé (npm i -g vercel).")
        return 1

    dossier_vercel = RACINE_PROJET / ".vercel"
    if not (
        (dossier_vercel / "project.json").is_file()
        or (dossier_vercel / "repo.json").is_file()
    ):
        print("ERREUR : aucun projet Vercel lié à ce dossier.")
        print("Lance d'abord, à la racine du projet : vercel link")
        return 1

    print("Compte Vercel :")
    try:
        lancer(["vercel", "whoami"])
    except ErreurCommande:
        print("ERREUR : non connecté. Lance d'abord : vercel login")
        return 1

    print()
    print("--------------------------------------")
    print(f"1. {VARIABLE} = {valeur} ({ENVIRONNEMENT})")
    print("--------------------------------------")

    try:
        if not enregistrer(valeur):
            print(f"ERREUR : {VARIABLE} n'a pas pu être enregistrée.")
            print("Aucun redéploiement n'a été lancé ; le site en ligne ne change pas.")
            return 1
    except (ErreurCommande, OSError) as exc:
        print(f"ERREUR : {exc}")
        return 1

    print(f"{VARIABLE} enregistrée : {valeur}.")

    if SANS_REDEPLOIEMENT:
        print()
        print(
            "Redéploiement non lancé (SANS_REDEPLOIEMENT=1) : "
            "le site en ligne ne change pas."
        )
        print(
            f"Le mode {valeur} s'appliquera au prochain déploiement "
            "de production (vercel --prod)."
        )
        return 0

    print()
    print("--------------------------------------")
    print("2. REDÉPLOIEMENT DE LA PRODUCTION")
    print("--------------------------------------")

    try:
        dernier = trouver_dernier_deploiement()
    except ErreurCommande as exc:
        print(f"ERREUR lors de la recherche du déploiement : {exc}")
        return 1

    if not dernier:
        print(
            "Aucun déploiement de production trouvé : "
            "lance vercel --prod pour publier le site."
        )
        return 1

    print(f"Reconstruction de {dernier} avec {VARIABLE}={valeur} (même code)...")
    if not vercel_modifie(
        "redeploy", dernier, "--environment", ENVIRONNEMENT
    ):
        print("ERREUR : le redéploiement a échoué.")
        print(
            f'Relance « vercel redeploy {dernier} '
            '--environment production » ou utilise « Redeploy » '
            "dans le tableau de bord."
        )
        return 1

    print()
    print("======================================")
    print(
        "  Site en MAINTENANCE."
        if valeur == "MAINTENANCE"
        else "  Site en PRODUCTION."
    )
    print("======================================")
    print(
        "Les téléphones qui ont installé l'appli verront le changement "
        "à la prochaine ouverture avec le réseau."
    )
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except ErreurCommande as exc:
        print(f"ERREUR : {exc}", file=sys.stderr)
        raise SystemExit(1)
