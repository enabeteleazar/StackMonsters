#!/usr/bin/env bash
# Restauration des sauvegardes chiffrées StackMonsters (SM-017). À lancer par ELEAZAR, avec sudo : la clé secrète
# age n'est jamais stockée sur le serveur, le script la demande et ne la garde qu'en mémoire.
#
#   sudo /opt/sm-sauvegarde/restaurer.sh --liste
#       Liste les sauvegardes présentes à destination (aucune clé demandée).
#   sudo /opt/sm-sauvegarde/restaurer.sh --test [--hebdo] [--nom stackmonsters-AAAAMMJJTHHMMZ]
#       TEST MENSUEL : télécharge la dernière sauvegarde, contrôle ses sha256, la déchiffre, la restaure dans une
#       base Postgres TEMPORAIRE et privée (socket Unix dans un dossier 700, aucun port réseau), compare la base
#       restaurée à l'empreinte prise au moment de la sauvegarde, puis efface tout.
#   sudo /opt/sm-sauvegarde/restaurer.sh --vers [--hebdo] [--nom …]
#       INCIDENT, avec l'accord d'Eleazar : restaure dans une base NEUVE et VIDE (nouvelle branche ou nouveau projet
#       Neon) dont l'adresse est demandée de façon masquée. Refuse la base de production et toute base non vide.
#
# Entrées : la clé (AGE-SECRET-KEY-1…) puis, pour --vers, l'adresse postgresql://… et le mot RESTAURER. Saisies
# masquées au terminal ; lues ligne par ligne sur l'entrée standard sinon (tests automatiques).
# Codes : 0 succès ; 2 usage ; 10 configuration ; 31 fichier altéré (sha256) ; 32 déchiffrement impossible (clé
# erronée ou fichier corrompu) ; 33 contenu déchiffré différent ; 34 restauration ; 35 contrôles ; 36 cible refusée.
set -Eeuo pipefail
umask 077
ICI="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
# shellcheck source=commun.sh
. "$ICI/commun.sh"

MODE="" DOSSIER=quotidiennes NOM=""
while [ $# -gt 0 ]; do
  case "$1" in
    --liste|--test|--vers) MODE="${1#--}"; shift ;;
    --hebdo) DOSSIER=hebdomadaires; shift ;;
    --nom) NOM="${2:-}"; shift 2 ;;
    *) echo "Usage : $0 --liste | --test | --vers [--hebdo] [--nom NOM]" >&2; exit 2 ;;
  esac
done
[ -n "$MODE" ] || { echo "Usage : $0 --liste | --test | --vers [--hebdo] [--nom NOM]" >&2; exit 2; }
[ "$(id -u)" = 0 ] || { echo "À lancer avec sudo." >&2; exit 2; }
charger_conf || exit 10
SM_RID="$(cat /proc/sys/kernel/random/uuid 2>/dev/null || true)"

if [ "$MODE" = liste ]; then
  for d in quotidiennes hebdomadaires; do
    echo "== $d"
    groupes_complets "$d" | while read -r g; do
      printf '  %s  %s Mo\n' "$g" "$(rc lsf --format s "$SM_DESTINATION/$d/$g.dump.age" | awk '{printf "%.1f", $1/1048576}')"
    done
  done
  exit 0
fi

CODE=0 W="" PGBIN="" CLUSTER=""
echouer() { CODE="$1"; shift; log "ÉCHEC : $*"; exit "$CODE"; }
fin() {
  local rc=$?; [ "$CODE" = 0 ] && CODE=$rc
  unset CLE
  if [ -n "$CLUSTER" ]; then runuser -u "$SM_UTILISATEUR" -- "$PGBIN/pg_ctl" -D "$W/pg" -m immediate stop >/dev/null 2>&1 || true; fi
  if [ -n "$W" ] && [ -d "$W" ]; then effacer "$W"/*.dump "$W"/*.tsv; rm -rf "$W"; fi
  printf '%s\t%s\t%s/%s\t%s\t%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$MODE" "$DOSSIER" "${NOM:--}" \
    "$([ "$CODE" = 0 ] && echo SUCCES || echo ECHEC)" "$CODE" >> "$SM_ETAT/journal-restauration.tsv" 2>/dev/null || true
  if [ "$MODE" = test ]; then
    if [ "$CODE" = 0 ]; then ping_hc "$SM_PING_URL_TEST" "" "test de restauration réussi : $DOSSIER/$NOM"
    else ping_hc "$SM_PING_URL_TEST" "/$CODE" "test de restauration en échec : $DOSSIER/${NOM:--} (code $CODE)"; fi
  fi
  if [ "$CODE" = 0 ]; then echo; echo "RÉSULTAT : SUCCÈS ($MODE, $DOSSIER/$NOM)"; else echo; echo "RÉSULTAT : ÉCHEC (code $CODE)"; fi
  exit "$CODE"
}
trap fin EXIT

lire_secret() {  # invite variable
  if [ -t 0 ]; then read -r -s -p "$1 " "$2"; echo; else read -r "$2"; fi
}

# --- Choix et téléchargement de la sauvegarde -----------------------------------------------------------------
[ -n "$NOM" ] || NOM="$(groupes_complets "$DOSSIER" | tail -1)"
[[ "$NOM" =~ ^stackmonsters-[0-9]{8}T[0-9]{4}Z$ ]] || echouer 10 "aucune sauvegarde trouvée dans $DOSSIER"
log "Sauvegarde choisie : $DOSSIER/$NOM"
W="$(mktemp -d "$SM_ETAT/restauration.XXXXXX")"; chown "$SM_UTILISATEUR:" "$W"; chmod 700 "$W"
for f in "$NOM.dump.age" "$NOM.empreinte.tsv.age" "$NOM.sha256"; do
  rc copyto "$SM_DESTINATION/$DOSSIER/$f" "$W/$f" || echouer 10 "téléchargement de $f impossible"
done
( cd "$W" && grep -v '^#' "$NOM.sha256" | sha256sum --check --quiet --strict ) \
  || echouer 31 "fichier altéré : sha256 différent du manifeste"
SHA_CLAIR="$(sed -n 's/^# dump_sha256_clair=//p' "$W/$NOM.sha256")"
log "Fichiers chiffrés intacts (sha256 conformes au manifeste)."
sed -n 's/^# //p' "$W/$NOM.sha256" | grep -E '^(date|schema|postgres_serveur|pg_dump|dump_octets|instantane_commun)='

# --- Déchiffrement avec la clé d'Eleazar (en mémoire seulement) -------------------------------------------------
CLE=""
lire_secret "Collez votre clé secrète age (elle commence par AGE-SECRET-KEY-1), puis Entrée :" CLE
[[ "$CLE" =~ ^AGE-SECRET-KEY-1[0-9A-Z]+$ ]] || echouer 32 "ce n'est pas une clé secrète age"
for f in dump empreinte.tsv; do
  age --decrypt --identity <(printf '%s\n' "$CLE") --output "$W/$NOM.$f" "$W/$NOM.$f.age" 2> "$W/age.err" \
    || echouer 32 "déchiffrement impossible ($f) : mauvaise clé ou fichier corrompu ($(head -c 200 "$W/age.err"))"
done
unset CLE
[ "$(sha256sum "$W/$NOM.dump" | cut -d' ' -f1)" = "$SHA_CLAIR" ] || echouer 33 "contenu déchiffré différent de l'original"
chown "$SM_UTILISATEUR:" "$W"/*
log "Déchiffrement réussi, contenu identique à l'original (sha256)."

comparer() {  # attendue obtenue : 0 si identiques (séquences en avance tolérées)
  awk -F'\t' 'NR==FNR {a[$1]=$2; next} {o[$1]=$2}
    END {
      ko=0
      for (k in a) {
        if (!(k in o)) { print "  manquant : " k; ko=1 }
        else if (a[k] != o[k]) {
          if (k ~ /^sequence\./ && o[k]+0 >= a[k]+0) print "  toléré (séquence en avance) : " k
          else { print "  écart : " k " attendu " a[k] ", obtenu " o[k]; ko=1 }
        }
      }
      for (k in o) if (!(k in a)) { print "  en trop : " k; ko=1 }
      exit ko
    }' "$1" "$2"
}
controler() {  # empreinte obtenue
  local ko n
  ko="$(awk -F'\t' '$1 ~ /^integrite\./ && $2 != "0" {printf "%s=%s ", $1, $2}' "$1")"
  [ -z "$ko" ] || log "AVERTISSEMENT intégrité non nulle (déjà dans la source ?) : $ko"
  if comparer "$W/$NOM.empreinte.tsv" "$1"; then
    n="$(wc -l < "$1")"
    log "Base restaurée identique à la source : $n contrôles (lignes, contenu MD5 de chaque table, objets, séquences, intégrité)."
    printf '  schéma %s ; ' "$(awk -F'\t' '$1=="schema.version"{print $2}' "$1")"
    awk -F'\t' '$1 ~ /^lignes\.(users|collection|wiki|echanges|messages)$/ {sub(/^lignes\./,"",$1); printf "%s %s ; ", $1, $2}' "$1"; echo
  else
    echouer 35 "la base restaurée diffère de l'empreinte de la sauvegarde"
  fi
}

if [ "$MODE" = test ]; then
  # --- Base temporaire privée : socket Unix dans le dossier 700 de sm-sauvegarde, aucun port réseau ------------
  PGBIN="${SM_PG_BIN:-$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)}"
  [ -x "$PGBIN/initdb" ] || echouer 10 "serveur Postgres absent (paquet postgresql-18)"
  comme() { runuser -u "$SM_UTILISATEUR" -- "$@"; }
  mkdir "$W/sock"; chown "$SM_UTILISATEUR:" "$W/sock"
  comme "$PGBIN/initdb" -D "$W/pg" --auth=trust -E UTF8 --locale=C.UTF-8 >/dev/null || echouer 34 "initdb"
  CLUSTER=1
  comme "$PGBIN/pg_ctl" -D "$W/pg" -l "$W/pg.log" -w -o "-c listen_addresses='' -k $W/sock" start >/dev/null \
    || echouer 34 "démarrage de la base temporaire"
  comme "$PGBIN/createdb" -h "$W/sock" sm_restaure
  # Les dernières versions mineures de Postgres 17 et 18 (17.12 et 18.7 au 28/11/2026, images officielles) posent sur
  # chaque colonne une option « pg_attver » que les versions plus anciennes refusent (18.6 d'Ubuntu, par exemple).
  # Dans ce cas SEULEMENT, la base temporaire est recréée et ces options sont ignorées. Elles ne changent pas les
  # données, et la comparaison complète ci-dessous reste exigée. Une restauration réelle (--vers) ne retire jamais rien.
  T1=$(date +%s)
  if ! comme "$PGBIN/pg_restore" -h "$W/sock" -d sm_restaure --no-owner --no-acl --exit-on-error -j 2 "$W/$NOM.dump" 2> "$W/restau.err"; then
    if grep -q 'unrecognized parameter "pg_attver"' "$W/restau.err"; then
      log "Base temporaire ($("$PGBIN/postgres" --version | awk '{print $3}')) plus ancienne que la production (Postgres $(sed -n 's/^# postgres_serveur_num=//p' "$W/$NOM.sha256")) : mode compatibilité, options de colonne pg_attver ignorées. Pour l'éviter : sudo apt upgrade postgresql-18."
      comme "$PGBIN/dropdb" -h "$W/sock" sm_restaure && comme "$PGBIN/createdb" -h "$W/sock" sm_restaure
      comme "$PGBIN/pg_restore" --no-owner --no-acl -f - "$W/$NOM.dump" \
        | sed -E '/^ALTER TABLE ONLY .+ ALTER COLUMN .+ SET \(pg_attver=[0-9]+\);$/d' \
        | comme "$PGBIN/psql" -h "$W/sock" -d sm_restaure -X -q -v ON_ERROR_STOP=1 --single-transaction > /dev/null 2> "$W/restau.err" \
        || echouer 34 "restauration (mode compatibilité) : $(head -c 400 "$W/restau.err")"
    else
      head -c 2000 "$W/restau.err" >&2; echouer 34 "pg_restore a échoué"
    fi
  fi
  log "Restaurée dans une base temporaire en $(( $(date +%s) - T1 )) s."
  comme "$PGBIN/psql" -h "$W/sock" -d sm_restaure -X -q -f "$SM_VERIFIER_SQL" > "$W/restauree.tsv" || echouer 35 "verifier.sql"
  controler "$W/restauree.tsv"
  exit 0
fi

# --- MODE --vers : restauration dans une base neuve (incident) -------------------------------------------------
URL=""
lire_secret "Adresse de la base NEUVE (postgresql://utilisateur:motdepasse@hôte/base) :" URL
re='^postgres(ql)?://([^:@/]+):([^@/]+)@([^:/?]+)(:([0-9]+))?/([^?]+)(\?(.*))?$'
[[ "$URL" =~ $re ]] || echouer 36 "adresse illisible (forme attendue : postgresql://utilisateur:motdepasse@hôte/base)"
C_USER="${BASH_REMATCH[2]}" C_MDP="${BASH_REMATCH[3]}" C_HOTE="${BASH_REMATCH[4]}" C_PORT="${BASH_REMATCH[6]:-5432}"
C_BASE="${BASH_REMATCH[7]}" C_PARAMS="${BASH_REMATCH[9]:-}"
unset URL
endpoint() { local h="${1%%.*}"; echo "${h%-pooler}"; }
P_HOTE="$(awk -F= '$1=="host"{print $2}' "$PGSERVICEFILE" | head -1)"
P_BASE="$(awk -F= '$1=="dbname"{print $2}' "$PGSERVICEFILE" | head -1)"
if [[ "$C_HOTE" == *.neon.tech ]]; then
  [ "$(endpoint "$C_HOTE")" != "$(endpoint "$P_HOTE")" ] || echouer 36 "cible refusée : c'est le serveur de PRODUCTION"
else
  [ "$C_HOTE/$C_BASE" != "$P_HOTE/$P_BASE" ] || echouer 36 "cible refusée : c'est la base de PRODUCTION"
fi
# Connexion sans secret sur la ligne de commande : service et mot de passe dans le dossier privé.
SSL="$(sed -n 's/.*sslmode=\([a-z-]*\).*/\1/p' <<< "$C_PARAMS")"
printf '[cible]\nhost=%s\nport=%s\ndbname=%s\nuser=%s\nsslmode=%s\n' "$C_HOTE" "$C_PORT" "$C_BASE" "$C_USER" "${SSL:-require}" > "$W/cible.conf"
printf '%s:%s:%s:%s:%s\n' "$C_HOTE" "$C_PORT" "$C_BASE" "$C_USER" "$(sed 's/[\\:]/\\&/g' <<< "$C_MDP")" > "$W/cible.pgpass"
unset C_MDP
export PGSERVICEFILE="$W/cible.conf" PGPASSFILE="$W/cible.pgpass"
NB="$(psql "service=cible" -X -q -tA -c "SELECT count(*) FROM pg_tables WHERE schemaname = 'public'")" \
  || echouer 36 "connexion à la base neuve impossible"
[ "$NB" = 0 ] || echouer 36 "cible refusée : la base contient déjà $NB table(s) ; seule une base VIDE est acceptée"
CONF=""
lire_secret "Restaurer $DOSSIER/$NOM dans $C_BASE sur $C_HOTE ? Tapez RESTAURER pour confirmer :" CONF
[ "$CONF" = RESTAURER ] || echouer 36 "confirmation absente"
T1=$(date +%s)
pg_restore -d "service=cible" --no-owner --no-acl --exit-on-error "$W/$NOM.dump" || echouer 34 "pg_restore a échoué"
log "Restaurée dans $C_BASE en $(( $(date +%s) - T1 )) s."
psql "service=cible" -X -q -f "$SM_VERIFIER_SQL" > "$W/restauree.tsv" || echouer 35 "verifier.sql"
controler "$W/restauree.tsv"
echo "Étapes suivantes (docs/sauvegarde-restauration.md § 5.3) : contrôle, bascule de DATABASE_URL, redéploiement."
exit 0
