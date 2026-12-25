#!/usr/bin/env python3
"""Lancement manuel de la purge des comptes dont le délai de grâce de 30 jours est écoulé (#3, SM-019).

    DATABASE_URL=postgresql://... python scripts/purger_comptes.py            # efface, comme le cron quotidien
    DATABASE_URL=postgresql://... python scripts/purger_comptes.py --liste    # compte seulement, n'efface rien

Même code que la route GET /api/cron/purge-comptes (Vercel Cron). Pour les bases de test et de développement :
le garde-fou de ./dev.sh (scripts/garde_prod.py) refuse la base de production. En production, la purge ne passe
que par le cron (CRON_SECRET), jamais par ce script.
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import garde_prod  # noqa: E402


def main(arguments: list[str]) -> int:
    if garde_prod.main() != 0:
        return 1
    from api.index import connecter, purger_comptes  # noqa: E402

    with connecter() as cx:
        if "--liste" in arguments:
            n = cx.execute("SELECT COUNT(*) AS n FROM users WHERE suppression_prevue_le <= now()").fetchone()["n"]
            attente = cx.execute("SELECT COUNT(*) AS n FROM users WHERE suppression_prevue_le > now()").fetchone()["n"]
            print(f"Comptes à purger : {n} ; encore dans le délai de grâce : {attente}.")
            return 0
        print(f"Comptes effacés : {purger_comptes(cx)}.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
