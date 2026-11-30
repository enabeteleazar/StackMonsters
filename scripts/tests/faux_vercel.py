#!/usr/bin/env python3
"""Faux « vercel » pour les tests de scripts/status.py : aucun réseau, aucune action réelle.

Chaque appel est consigné (arguments et entrée standard) dans $FAUX_VERCEL_DOSSIER/journal.jsonl.
Réglages par variables d'environnement :
  FAUX_INSPECT_ECHEC=1    « inspect » échoue
  FAUX_TARGET, FAUX_ETAT  cible et état du déploiement servi (défaut : production, READY)
  FAUX_ALIAS_FIGE=1       après « redeploy », le domaine sert toujours l'ancien déploiement (retour arrière actif)
  FAUX_ENV_ADD_RC=1,1     codes de retour successifs de « env add » (défaut : 0)
  FAUX_REDEPLOY_RC=1      code de retour de « redeploy »
"""
import json
import os
import sys
from pathlib import Path

dossier = Path(os.environ["FAUX_VERCEL_DOSSIER"])
args = sys.argv[1:]
entree = sys.stdin.read() if args[:2] == ["env", "add"] else None
with open(dossier / "journal.jsonl", "a", encoding="utf-8") as journal:
    journal.write(json.dumps({"args": args, "stdin": entree}) + "\n")

if args == ["whoami"]:
    print("testeur")
    sys.exit(0)

if args[:1] == ["inspect"]:
    if os.environ.get("FAUX_INSPECT_ECHEC") == "1":
        print("Error: introuvable", file=sys.stderr)
        sys.exit(1)
    nouveau = (dossier / "redeploye").exists() and os.environ.get("FAUX_ALIAS_FIGE") != "1"
    print(json.dumps({
        "id": "dpl_nouveau" if nouveau else "dpl_servi",
        "url": "projet-nouveau.vercel.app" if nouveau else "projet-servi.vercel.app",
        "name": "projet-test",
        "target": os.environ.get("FAUX_TARGET", "production"),
        "readyState": os.environ.get("FAUX_ETAT", "READY"),
        "createdAt": 1795974358790,
        "aliases": ["stackmonsters.fr"],
    }))
    sys.exit(0)

if args[:2] == ["env", "add"]:
    compteur = dossier / "env_add"
    rang = int(compteur.read_text()) if compteur.exists() else 0
    compteur.write_text(str(rang + 1))
    codes = [int(c) for c in os.environ.get("FAUX_ENV_ADD_RC", "0").split(",")]
    sys.exit(codes[min(rang, len(codes) - 1)])

if args[:2] == ["env", "rm"]:
    sys.exit(0)

if args[:1] == ["redeploy"]:
    rc = int(os.environ.get("FAUX_REDEPLOY_RC", "0"))
    if rc == 0:
        (dossier / "redeploye").touch()
    sys.exit(rc)

if args[:1] == ["list"]:
    # L'ancien comportement (« dernier READY ») : ne doit plus jamais être utilisé.
    print("https://dernier-ready-retire.vercel.app")
    sys.exit(0)

print(f"faux vercel : commande inattendue {args}", file=sys.stderr)
sys.exit(97)
