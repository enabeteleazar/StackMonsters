#!/usr/bin/env python3
"""Active ou désactive le mode maintenance de STACKMONSTERS en production.

Utilisation (depuis la racine du projet) :
  scripts/status.py maintenance
  scripts/status.py production
  (l'ancienne forme « scripts/status.py -- maintenance » reste acceptée)

Options :
  --simulation          affiche les commandes Vercel sans rien modifier (comme SIMULATION=1)
  --oui                 confirme d'avance, pour un usage sans terminal (sinon : saisir OUI)

Options via variables d'environnement :
  SIMULATION=1          affiche les commandes Vercel sans rien modifier
  SANS_REDEPLOIEMENT=1  enregistre STATUS_APP sans reconstruire le site

STATUS_APP est lue au build (vite.config.ts). Il faut donc reconstruire le
déploiement de production pour appliquer le changement de mode. Le script
reconstruit celui que le domaine sert RÉELLEMENT (vercel inspect du domaine),
et non le dernier déploiement READY : après un retour arrière instantané
(Instant Rollback), ce dernier est justement la version retirée.

Rien n'est modifié avant la confirmation : le script affiche d'abord le projet,
le déploiement servi, le mode en ligne et le mode demandé.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

VARIABLE = "STATUS_APP"
ENVIRONNEMENT = "production"
DOMAINE = "stackmonsters.fr"
RACINE_PROJET = Path(__file__).resolve().parent.parent
SIMULATION = os.getenv("SIMULATION", "0") == "1"
SANS_REDEPLOIEMENT = os.getenv("SANS_REDEPLOIEMENT", "0") == "1"
# Délais (s) avant de relire le déploiement servi après le redéploiement : l'alias du domaine bascule à la fin du
# build, parfois quelques secondes après.
ATTENTES_ALIAS = (0, 5, 10, 20)
# Marqueur de maintenance.html, pour lire le mode réellement en ligne.
TITRE_MAINTENANCE = "— Maintenance</title>"


class ErreurCommande(Exception):
    """Erreur lors de l'exécution d'une commande externe."""


def vercel() -> str:
    """Exécutable de la CLI Vercel ; SM_VERCEL_BIN permet aux tests d'injecter un faux vercel."""
    return os.environ.get("SM_VERCEL_BIN") or "vercel"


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
    commande = [vercel(), *arguments]
    if SIMULATION:
        print("[simulation]", " ".join(["vercel", *arguments]))
        return True

    resultat = lancer(commande, verifier=False)
    return resultat.returncode == 0


def enregistrer(valeur: str) -> bool:
    """Enregistre STATUS_APP dans l'environnement de production."""
    arguments = [
        "env", "add", VARIABLE,
        "--environment", ENVIRONNEMENT,
        "--no-sensitive", "--force", "--yes",
    ]
    commande = [vercel(), *arguments]

    if SIMULATION:
        print(f"[simulation] printf '%s' '{valeur}' | vercel {' '.join(arguments)}")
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


def deploiement_servi() -> dict[str, str]:
    """Déploiement que le domaine de production sert réellement (lecture seule : vercel inspect --json).

    Lève ErreurCommande si la réponse est illisible, ou si ce n'est pas un déploiement de production READY.
    """
    resultat = lancer(
        [vercel(), "inspect", DOMAINE, "--json"],
        afficher=False,
        verifier=True,
    )
    texte = resultat.stdout
    debut = texte.find("{")
    try:
        donnees = json.loads(texte[debut:]) if debut >= 0 else None
    except json.JSONDecodeError:
        donnees = None
    if not isinstance(donnees, dict) or not donnees.get("url") or not donnees.get("id"):
        raise ErreurCommande(f"réponse illisible de « vercel inspect {DOMAINE} --json ».")
    if donnees.get("target") != ENVIRONNEMENT:
        raise ErreurCommande(
            f"{DOMAINE} sert un déploiement « {donnees.get('target')} », pas « {ENVIRONNEMENT} »."
        )
    if donnees.get("readyState") != "READY":
        raise ErreurCommande(
            f"le déploiement servi n'est pas READY (état : {donnees.get('readyState')})."
        )
    url = str(donnees["url"])
    if not url.startswith("https://"):
        url = f"https://{url}"
    cree = donnees.get("createdAt")
    date = (
        datetime.fromtimestamp(cree / 1000, tz=timezone.utc).strftime("%d/%m/%Y %H:%M UTC")
        if isinstance(cree, (int, float))
        else "inconnue"
    )
    return {
        "id": str(donnees["id"]),
        "url": url,
        "projet": str(donnees.get("name") or "inconnu"),
        "date": date,
    }


def mode_en_ligne() -> str:
    """Mode affiché par le domaine (lecture seule, GET public) : MAINTENANCE, PRODUCTION ou « inconnu »."""
    try:
        requete = urllib.request.Request(
            f"https://{DOMAINE}/", headers={"Cache-Control": "no-cache"}
        )
        with urllib.request.urlopen(requete, timeout=10) as reponse:
            page = reponse.read(200_000).decode("utf-8", errors="replace")
    except (urllib.error.URLError, OSError, ValueError):
        return "inconnu"
    return "MAINTENANCE" if TITRE_MAINTENANCE in page else "PRODUCTION"


def entree_interactive() -> bool:
    """Vrai si une personne peut répondre dans le terminal."""
    return sys.stdin.isatty()


def confirmer(oui: bool) -> bool:
    """Confirmation explicite : saisir OUI, ou --oui donné d'avance."""
    if oui:
        print("Confirmation donnée d'avance (--oui).")
        return True
    if not entree_interactive():
        print("ERREUR : confirmation impossible sans terminal.")
        print("Relance dans un terminal, ou ajoute --oui si la décision est déjà prise.")
        return False
    try:
        reponse = input("Tape OUI (en majuscules) pour confirmer : ")
    except EOFError:
        reponse = ""
    return reponse.strip() == "OUI"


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
    parseur.add_argument(
        "--simulation",
        action="store_true",
        help="affiche les commandes Vercel sans rien modifier (comme SIMULATION=1)",
    )
    parseur.add_argument(
        "--oui",
        action="store_true",
        help="confirme d'avance (usage sans terminal) ; sinon, saisir OUI",
    )
    return parseur.parse_args(arguments)


def main(arguments: list[str] | None = None) -> int:
    global SIMULATION, SANS_REDEPLOIEMENT
    options = lire_arguments(arguments)
    valeur = VALEURS[options.mode]
    SIMULATION = options.simulation or os.getenv("SIMULATION", "0") == "1"
    SANS_REDEPLOIEMENT = os.getenv("SANS_REDEPLOIEMENT", "0") == "1"

    os.chdir(RACINE_PROJET)

    print("======================================")
    print("       STACKMONSTERS — GESTION DU SITE")
    print("======================================")
    if SIMULATION:
        print("        (simulation : aucune modification)")
    print(f"Mode demandé : {valeur}")
    print()

    if not shutil.which(vercel()):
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
        lancer([vercel(), "whoami"])
    except ErreurCommande:
        print("ERREUR : non connecté. Lance d'abord : vercel login")
        return 1

    # Lecture seule, AVANT toute modification : ce que le domaine sert réellement.
    servi: dict[str, str] | None = None
    try:
        servi = deploiement_servi()
    except ErreurCommande as exc:
        print(f"ERREUR : déploiement servi par {DOMAINE} introuvable : {exc}")
        if not SANS_REDEPLOIEMENT:
            print("Rien n'a été modifié.")
            return 1
        print("SANS_REDEPLOIEMENT=1 : seule la variable changera.")

    print()
    print("--------------------------------------")
    print("RÉCAPITULATIF (rien n'est encore modifié)")
    print("--------------------------------------")
    if servi:
        print(f"Projet Vercel     : {servi['projet']}")
        print(f"Domaine           : {DOMAINE}")
        print(f"Déploiement servi : {servi['url']} ({servi['id']}, créé le {servi['date']})")
    print(f"Mode en ligne     : {mode_en_ligne()}")
    print(f"Mode demandé      : {valeur}")
    print(f"Action 1          : {VARIABLE}={valeur} en {ENVIRONNEMENT}")
    if SANS_REDEPLOIEMENT:
        print("Action 2          : aucune (SANS_REDEPLOIEMENT=1)")
    elif servi:
        print(f"Action 2          : reconstruire {servi['url']} (même code, nouveau mode)")
    print()

    if not SIMULATION and not confirmer(options.oui):
        print("Annulé : rien n'a été modifié.")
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

    assert servi is not None
    print()
    print("--------------------------------------")
    print("2. REDÉPLOIEMENT DE LA PRODUCTION")
    print("--------------------------------------")

    print(f"Reconstruction de {servi['url']} avec {VARIABLE}={valeur} (même code)...")
    if not vercel_modifie(
        "redeploy", servi["url"], "--environment", ENVIRONNEMENT
    ):
        print("ERREUR : le redéploiement a échoué.")
        print(
            f'Relance « vercel redeploy {servi["url"]} '
            '--environment production » ou utilise « Redeploy » '
            "dans le tableau de bord."
        )
        return 1

    if SIMULATION:
        print("[simulation] puis vérification que", DOMAINE, "sert le nouveau déploiement.")
        return 0

    # Vérification : le domaine doit servir un NOUVEAU déploiement. Après un retour arrière instantané, Vercel
    # n'attribue plus automatiquement le domaine aux nouveaux déploiements de production.
    nouveau: dict[str, str] | None = None
    for attente in ATTENTES_ALIAS:
        time.sleep(attente)
        try:
            lu = deploiement_servi()
        except ErreurCommande:
            continue
        if lu["id"] != servi["id"]:
            nouveau = lu
            break
    if not nouveau:
        print()
        print(f"ATTENTION : {DOMAINE} sert toujours {servi['url']}.")
        print("Le nouveau déploiement est construit mais pas en ligne. Cause probable : un retour arrière")
        print("instantané est actif (le domaine n'est plus attribué automatiquement). Vérifie dans")
        print("Vercel → Deployments, puis « vercel promote <url du nouveau déploiement> » si c'est voulu.")
        return 1

    print()
    print("======================================")
    print(
        "  Site en MAINTENANCE."
        if valeur == "MAINTENANCE"
        else "  Site en PRODUCTION."
    )
    print("======================================")
    print(f"Déploiement servi : {nouveau['url']} ({nouveau['id']})")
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
