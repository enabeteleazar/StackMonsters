#!/usr/bin/env python3
"""Copie manuelle, à la demande, d'une base PostgreSQL (prévu pour la base de production StackMonsters).

Usage :
    python3 scripts/backup_db.py                          # étiquette « copie »
    python3 scripts/backup_db.py --etiquette avant-0.7.2  # juste avant une migration

Ce que fait le script :
  1. Il demande l'URL de la base avec une saisie masquée (getpass). Utiliser l'URL DIRECTE de Neon,
     pas l'URL poolée (« -pooler » dans l'hôte), qui est refusée.
  2. Il lance pg_dump --format=custom --no-owner --no-acl vers
     ~/sauvegardes-stackmonsters/dumps/sm-prod-<etiquette>-<AAAAMMJJ-HHMM UTC>.dump
     (dossier en 700, fichier en 600, umask 077 ; un fichier existant n'est jamais écrasé).
  3. Il vérifie le dump avec pg_restore --list : au moins une entrée « TABLE DATA », sinon échec.
  4. Il affiche seulement le chemin, la taille, le nombre de TABLE DATA et l'heure UTC du début du
     dump (point de retour dans l'historique Neon). Aucune donnée n'est affichée.
  En cas d'échec ou d'interruption (Ctrl-C), le fichier partiel est supprimé.

Protection de l'URL :
  - jamais affichée, jamais journalisée, jamais écrite sur disque, jamais passée en argument
    (elle serait visible dans « ps ») ;
  - elle est découpée en PGHOST, PGPORT, PGUSER, PGDATABASE, PGSSLMODE... dans l'environnement du seul
    sous-processus pg_dump ; le mot de passe passe par un fichier pgpass ANONYME en mémoire (memfd,
    hors disque, droits 600), transmis à pg_dump par un descripteur hérité. Il n'est donc ni dans
    les arguments ni dans l'environnement (« ps e ») ;
  - les variables PG* déjà présentes dans le shell sont ignorées ; le script ne lit aucun fichier .env.
  Limite : comme pour tout processus, l'utilisateur lui-même et root peuvent lire la mémoire de pg_dump.

Codes de sortie :
  0 succès ; 1 erreur inattendue ; 2 mauvaise option ; 3 URL absente ou invalide ; 4 URL poolée refusée ;
  5 pg_dump ou pg_restore introuvable ; 6 dossier ou fichier de destination (déjà existant, droits) ;
  7 échec de pg_dump (connexion, mot de passe, droits) ; 8 vérification du dump échouée ; 130 interruption.

Bibliothèque standard uniquement. Ce n'est pas la sauvegarde automatique (option C, suspendue).
"""

import argparse
import getpass
import os
import re
import shutil
import signal
import stat
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import parse_qsl, unquote, urlsplit

DOSSIER_DEFAUT = Path.home() / "sauvegardes-stackmonsters" / "dumps"
ETIQUETTE_DEFAUT = "copie"

OK, ERREUR, USAGE, URL_INVALIDE, URL_POOLEE, OUTIL, DESTINATION, ECHEC_DUMP, ECHEC_VERIF = 0, 1, 2, 3, 4, 5, 6, 7, 8
INTERRUPTION = 130

# Paramètres d'URL acceptés -> variable libpq. Tout autre paramètre est refusé (nom affiché, jamais la valeur).
PARAMETRES = {
    "sslmode": "PGSSLMODE",
    "channel_binding": "PGCHANNELBINDING",
    "sslnegotiation": "PGSSLNEGOTIATION",
    "sslrootcert": "PGSSLROOTCERT",
    "connect_timeout": "PGCONNECT_TIMEOUT",
    "application_name": "PGAPPNAME",
    "options": "PGOPTIONS",
    "target_session_attrs": "PGTARGETSESSIONATTRS",
}
HOTES_LOCAUX = {"localhost", "127.0.0.1", "::1"}


class Echec(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def _terminer(signum, _frame):
    raise KeyboardInterrupt


def lire_url(depuis_stdin):
    if depuis_stdin:  # option de test cachée
        url = sys.stdin.readline()
    else:
        url = getpass.getpass("URL directe de la base (saisie masquée, rien ne s'affiche) : ")
    url = url.strip().strip("'\"").strip()
    if not url:
        raise Echec(URL_INVALIDE, "URL absente.")
    return url


def connexion(url):
    """Découpe l'URL en variables libpq. Les messages d'erreur ne citent jamais l'URL ni une valeur."""
    try:
        u = urlsplit(url)
        hote = u.hostname or ""
        port = u.port or 5432
        utilisateur = unquote(u.username or "")
        mot_de_passe = unquote(u.password) if u.password is not None else None
        base = unquote(u.path.lstrip("/"))
        params = parse_qsl(u.query, keep_blank_values=True, strict_parsing=bool(u.query))
    except ValueError:
        raise Echec(URL_INVALIDE, "URL illisible (port ou paramètres mal formés).") from None
    if u.scheme not in ("postgres", "postgresql"):
        raise Echec(URL_INVALIDE, "l'URL doit commencer par postgresql:// (coller l'URL seule, sans « psql »).")
    if not hote or "," in hote:
        raise Echec(URL_INVALIDE, "hôte absent ou multiple dans l'URL.")
    if "-pooler" in hote:
        raise Echec(URL_POOLEE, "URL POOLÉE refusée (« -pooler » dans l'hôte). Dans la console Neon, "
                                "désactiver « Connection pooling » et copier l'URL directe.")
    if not utilisateur or not base or "/" in base:
        raise Echec(URL_INVALIDE, "utilisateur ou nom de base absent de l'URL.")
    env = {"PGHOST": hote, "PGPORT": str(port), "PGUSER": utilisateur, "PGDATABASE": base}
    inconnus = []
    for cle, valeur in params:
        if cle in PARAMETRES:
            env[PARAMETRES[cle]] = valeur
        else:
            inconnus.append(cle)
    if inconnus:
        raise Echec(URL_INVALIDE, "paramètre(s) d'URL non pris en charge : " + ", ".join(sorted(set(inconnus))))
    if hote not in HOTES_LOCAUX:
        env.setdefault("PGSSLMODE", "require")  # jamais de connexion distante en clair
    env.setdefault("PGCONNECT_TIMEOUT", "20")
    return env, mot_de_passe


def pgpass_en_memoire(mot_de_passe):
    """Fichier pgpass anonyme en mémoire (memfd), droits 600. Renvoie son descripteur, ou None."""
    if not hasattr(os, "memfd_create"):
        return None
    echappe = mot_de_passe.replace("\\", "\\\\").replace(":", "\\:")
    fd = os.memfd_create("sm-pgpass", 0)  # sans MFD_CLOEXEC : hérité par pg_dump via pass_fds
    os.fchmod(fd, 0o600)
    os.write(fd, f"*:*:*:*:{echappe}\n".encode())
    return fd


def masquer(texte, secrets):
    for s in secrets:
        if s:
            texte = texte.replace(s, "***")
    return texte


def taille_lisible(octets):
    for unite, facteur in (("Gio", 1 << 30), ("Mio", 1 << 20), ("Kio", 1 << 10)):
        if octets >= facteur:
            return f"{octets / facteur:.1f} {unite}"
    return f"{octets} o"


def preparer_dossier(dossier):
    if dossier.is_symlink():
        raise Echec(DESTINATION, f"{dossier} est un lien symbolique : refus.")
    try:
        dossier.mkdir(mode=0o700, parents=True, exist_ok=True)
        if dossier.stat().st_uid != os.getuid():
            raise Echec(DESTINATION, f"{dossier} n'appartient pas à l'utilisateur courant.")
        os.chmod(dossier, 0o700)
    except OSError as e:
        raise Echec(DESTINATION, f"dossier {dossier} : {e.strerror}") from None


def creer_fichier(chemin):
    try:
        os.close(os.open(chemin, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600))
    except FileExistsError:
        raise Echec(DESTINATION, f"{chemin} existe déjà (jamais écrasé) : attendre une minute "
                                 "ou changer d'étiquette.") from None
    except OSError as e:
        raise Echec(DESTINATION, f"création de {chemin} : {e.strerror}") from None


def compter_table_data(chemin):
    r = subprocess.run(["pg_restore", "--list", str(chemin)], stdin=subprocess.DEVNULL,
                       capture_output=True, text=True)
    if r.returncode != 0:
        raise Echec(ECHEC_VERIF, "pg_restore --list ne lit pas le dump : " + r.stderr.strip()[-500:])
    return sum(1 for ligne in r.stdout.splitlines()
               if not ligne.startswith(";") and " TABLE DATA " in ligne)


def copier(url, etiquette, dossier):
    for outil in ("pg_dump", "pg_restore"):
        if shutil.which(outil) is None:
            raise Echec(OUTIL, f"{outil} introuvable (paquet postgresql-client).")
    env_pg, mot_de_passe = connexion(url)

    preparer_dossier(dossier)
    debut = datetime.now(timezone.utc)
    chemin = dossier / f"sm-prod-{etiquette}-{debut:%Y%m%d-%H%M}.dump"
    creer_fichier(chemin)

    fd = None
    reussi = False
    try:
        env = {k: v for k, v in os.environ.items() if not k.startswith("PG")}
        env.update(env_pg)
        if mot_de_passe is not None:
            fd = pgpass_en_memoire(mot_de_passe)
            if fd is not None:
                env["PGPASSFILE"] = f"/dev/fd/{fd}"
            else:  # système sans memfd : environnement du seul sous-processus
                env["PGPASSWORD"] = mot_de_passe
        print("Copie en cours (aucune donnée ne sera affichée)...", file=sys.stderr, flush=True)
        r = subprocess.run(
            ["pg_dump", "--format=custom", "--no-owner", "--no-acl", "--no-password",
             "--lock-wait-timeout=120s", f"--file={chemin}"],
            env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True,
            pass_fds=(fd,) if fd is not None else (),
        )
        if r.returncode != 0:
            erreur = masquer(r.stderr.strip(), [url, mot_de_passe])
            raise Echec(ECHEC_DUMP, f"pg_dump a échoué (code {r.returncode}) :\n" + erreur[-1500:])

        n_table_data = compter_table_data(chemin)
        if n_table_data <= 0:
            raise Echec(ECHEC_VERIF, "le dump ne contient aucune « TABLE DATA » (base vide ou mauvaise base).")
        os.chmod(chemin, 0o600)
        mode = stat.S_IMODE(os.stat(chemin).st_mode)
        if mode != 0o600:
            raise Echec(DESTINATION, f"droits inattendus sur le dump : {mode:o}")
        taille = chemin.stat().st_size
        reussi = True
    finally:
        if fd is not None:
            os.close(fd)
        if not reussi:
            try:
                chemin.unlink()
                print(f"Fichier partiel supprimé : {chemin}", file=sys.stderr)
            except FileNotFoundError:
                pass

    print(f"Dump        : {chemin}")
    print(f"Taille      : {taille_lisible(taille)} ({taille} octets)")
    print(f"TABLE DATA  : {n_table_data}")
    print(f"Début (UTC) : {debut:%Y-%m-%d %H:%M:%S} UTC  <- point de retour dans l'historique Neon")


def main(argv=None):
    os.umask(0o077)
    signal.signal(signal.SIGTERM, _terminer)
    p = argparse.ArgumentParser(
        prog="backup_db.py", add_help=False,
        formatter_class=argparse.RawDescriptionHelpFormatter,
        description="Copie manuelle d'une base PostgreSQL (pg_dump au format custom, vérifiée).\n"
                    "L'URL DIRECTE (non poolée) est demandée en saisie masquée.",
        epilog="Exemples :\n"
               "  python3 scripts/backup_db.py\n"
               "  python3 scripts/backup_db.py --etiquette avant-0.7.2\n\n"
               "Codes de sortie : 0 succès ; 1 erreur inattendue ; 2 mauvaise option ; 3 URL absente ou\n"
               "invalide ; 4 URL poolée ; 5 pg_dump/pg_restore introuvable ; 6 destination ; 7 pg_dump ;\n"
               "8 vérification du dump ; 130 interruption.",
    )
    p.add_argument("-h", "--help", action="help", help="afficher cette aide et quitter")
    p.add_argument("--etiquette", default=ETIQUETTE_DEFAUT,
                   help=f"mot inclus dans le nom du fichier (défaut : {ETIQUETTE_DEFAUT}) ; "
                        "lettres minuscules, chiffres, « . » et « - »")
    p.add_argument("--dossier", type=Path, default=DOSSIER_DEFAUT,
                   help=f"dossier de destination (défaut : {DOSSIER_DEFAUT})")
    p.add_argument("--url-stdin", action="store_true", help=argparse.SUPPRESS)  # tests automatisés
    args = p.parse_args(argv)
    if not re.fullmatch(r"[a-z0-9][a-z0-9.-]{0,40}", args.etiquette):
        p.error("étiquette invalide : lettres minuscules, chiffres, « . » et « - » (41 caractères au plus).")

    try:
        copier(lire_url(args.url_stdin), args.etiquette, args.dossier.expanduser().absolute())
    except Echec as e:
        print(f"ÉCHEC : {e}", file=sys.stderr)
        return e.code
    except KeyboardInterrupt:
        print("\nInterrompu.", file=sys.stderr)
        return INTERRUPTION
    except Exception as e:  # jamais le message : il pourrait contenir un morceau de l'URL
        print(f"ÉCHEC : erreur inattendue ({type(e).__name__}).", file=sys.stderr)
        return ERREUR
    return OK


if __name__ == "__main__":
    sys.exit(main())
