#!/usr/bin/env bash
# Sauvegarde quotidienne chiffrée de la base de production, hors Neon (SM-017, option C ; issues #16 et #42).
#
# Lancé par le timer systemd sm-sauvegarde.timer, sous l'utilisateur système sm-sauvegarde, depuis
# /opt/sm-sauvegarde (copie en lecture seule faite par installer.sh). Étapes :
#   1. connexion en LECTURE SEULE (refus si le rôle peut écrire), contrôle des versions et de la taille ;
#   2. pg_dump -Fc sur un instantané exporté, et empreinte (verifier.sql) prise dans le MÊME instantané ;
#   3. vérification de l'archive (sommaire, tables essentielles, version du schéma) ;
#   4. chiffrement age avec la clé PUBLIQUE d'Eleazar, effacement immédiat des fichiers en clair ;
#   5. envoi (rclone, Backblaze B2), contrôle sha1 ou taille de chaque fichier distant ;
#   6. promotion hebdomadaire et rotation : 7 quotidiennes + 4 hebdomadaires ;
#   7. journal (/var/lib/sm-sauvegarde/journal.tsv, journald) et alerte Healthchecks.io.
#
# Codes de sortie : 0 succès ; 10 configuration, outils ou rôle non sûr ; 11 sauvegarde déjà en cours ;
# 20 base injoignable ou pg_dump trop ancien ; 25 base trop grosse pour l'offre Neon Free ; 30 pg_dump ou
# vérification de l'archive ; 40 chiffrement ; 50 envoi ou contrôle distant ; 60 rotation ; 70 sauvegarde
# réussie mais transfert au-dessus du seuil d'alerte (risque de quota Neon).
# Variable de test : SM_MAINTENANT (date simulée, ISO 8601 UTC) pour le nom et la rotation.
set -Eeuo pipefail
umask 077
ICI="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
# shellcheck source=commun.sh
. "$ICI/commun.sh"

T0=$(date +%s)
CODE=0 ETAPE="démarrage" NOM="" TAILLE="" W="" SNAP_PID="" AVERTISSEMENTS=""
SM_RID="$(cat /proc/sys/kernel/random/uuid 2>/dev/null || true)"

echouer() { CODE="$1"; shift; log "ÉCHEC [$ETAPE] $*"; exit "$CODE"; }
avertir() { AVERTISSEMENTS="${AVERTISSEMENTS}${AVERTISSEMENTS:+ ; }$*"; log "AVERTISSEMENT $*"; }

fin() {
  local rc=$?
  [ "$CODE" = 0 ] && CODE=$rc
  [ -n "$SNAP_PID" ] && kill "$SNAP_PID" 2>/dev/null || true
  local corps=""
  if [ -n "$W" ] && [ -d "$W" ]; then
    effacer "$W"/*.dump "$W"/*.tsv
    corps="$(cat "$W/run.log" 2>/dev/null || true)"
    SM_LOG_RUN=""
    rm -rf "$W"
  fi
  local resultat=SUCCES; [ "$CODE" = 0 ] || resultat=ECHEC
  [ "$CODE" = 70 ] && resultat=ALERTE
  printf '%s\t%s\t%s\t%s\t%s\t%s\t%ss\t%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "${NOM:--}" "$resultat" "$CODE" \
    "$ETAPE" "${TAILLE:--}" "$(( $(date +%s) - T0 ))" "${AVERTISSEMENTS:--}" >> "$SM_ETAT/journal.tsv" 2>/dev/null || true
  log "Résultat : $resultat (code $CODE)"
  if [ "$CODE" = 0 ]; then ping_hc "${SM_PING_URL:-}" "" "$corps"; else ping_hc "${SM_PING_URL:-}" "/$CODE" "$corps"; fi
  exit "$CODE"
}
trap fin EXIT

# --- 0. Configuration, verrou, dossier de travail privé --------------------------------------------------------
charger_conf || echouer 10 "configuration"
mkdir -p "$SM_ETAT" || echouer 10 "dossier d'état $SM_ETAT"
exec 9> "$SM_ETAT/verrou"
flock -n 9 || { CODE=11; ETAPE="verrou"; log "Une sauvegarde est déjà en cours ; abandon."; exit 11; }
W="$(mktemp -d "$SM_ETAT/travail.XXXXXX")"; chmod 700 "$W"
export SM_LOG_RUN="$W/run.log"
ping_hc "$SM_PING_URL" "/start"

MAINTENANT="${SM_MAINTENANT:-$(date -u +%Y-%m-%dT%H:%M:%SZ)}"
NOM="stackmonsters-$(date -u -d "$MAINTENANT" +%Y%m%dT%H%MZ)" || echouer 10 "SM_MAINTENANT invalide"
log "Sauvegarde $NOM vers $SM_DESTINATION"

ETAPE="outils"
for t in pg_dump pg_restore psql age rclone sha256sum sha1sum shred curl flock; do
  command -v "$t" >/dev/null || echouer 10 "outil absent : $t"
done
grep -q '^age1[0-9a-z]\{58\}$' "$SM_DESTINATAIRE_AGE" 2>/dev/null || echouer 10 "clé publique age absente ou invalide : $SM_DESTINATAIRE_AGE"
[ -r "$SM_VERIFIER_SQL" ] || echouer 10 "verifier.sql introuvable : $SM_VERIFIER_SQL"

# --- 1. Connexion en lecture seule -----------------------------------------------------------------------------
ETAPE="connexion"
psql_ro() { psql "service=$SM_PG_SERVICE" -X -q -tA -v ON_ERROR_STOP=1 "$@"; }
INFO=""
for i in $(seq 1 "$SM_ESSAIS_CONNEXION"); do
  if INFO="$(psql_ro -F ' ' -c "SELECT current_setting('server_version_num'), pg_database_size(current_database()),
        (SELECT rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls FROM pg_roles WHERE rolname = current_user),
        (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'r' AND has_table_privilege(c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE')),
        (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT has_table_privilege(c.oid, 'SELECT'))" 2> "$W/psql.err")"; then
    break
  fi
  INFO=""
  log "Connexion impossible (essai $i/$SM_ESSAIS_CONNEXION) : $(head -c 300 "$W/psql.err" | tr '\n' ' ')"
  [ "$i" -lt "$SM_ESSAIS_CONNEXION" ] && sleep "$SM_PAUSE_ESSAI"
done
[ -n "$INFO" ] || echouer 20 "base injoignable après $SM_ESSAIS_CONNEXION essais"
read -r VNUM TAILLE_BASE PRIVILEGIE ECRITURE ILLISIBLES <<< "$INFO"
[ "$PRIVILEGIE" = f ] && [ "$ECRITURE" = 0 ] \
  || echouer 10 "le rôle de connexion n'est pas en lecture seule (attributs privilégiés : $PRIVILEGIE, tables modifiables : $ECRITURE) ; refus de sauvegarder avec ce rôle"
[ "$ILLISIBLES" = 0 ] || echouer 30 "$ILLISIBLES table(s) illisible(s) par le rôle de sauvegarde (droits SELECT manquants)"
MAJ_SERVEUR=$(( VNUM / 10000 ))
MAJ_DUMP="$(pg_dump --version | grep -oE '[0-9]+' | head -1)"
[ "$MAJ_DUMP" -ge "$MAJ_SERVEUR" ] || echouer 20 "pg_dump $MAJ_DUMP plus ancien que le serveur Postgres $MAJ_SERVEUR"
NUM_DUMP="$(pg_dump --version | awk '{split($3, v, "."); print v[1] * 10000 + v[2]}')"
[ "$NUM_DUMP" -ge "$VNUM" ] || avertir "pg_dump ($NUM_DUMP) d'une version mineure plus ancienne que le serveur ($VNUM) : mettre à jour postgresql-client-18"
log "Connecté : Postgres $MAJ_SERVEUR, pg_dump $MAJ_DUMP, base $(( TAILLE_BASE / 1048576 )) Mo, rôle en lecture seule."
ETAPE="taille"
[ "$TAILLE_BASE" -le $(( SM_TAILLE_BASE_MAX_MO * 1048576 )) ] \
  || echouer 25 "base de $(( TAILLE_BASE / 1048576 )) Mo, au-dessus du seuil de $SM_TAILLE_BASE_MAX_MO Mo (transfert Neon Free limité à 5 Go/mois) : décision humaine requise"

# --- 2. Instantané exporté, pg_dump, empreinte dans le même instantané -----------------------------------------
ETAPE="pg_dump"
SYNCHRONE=oui SNAPSHOT=""
coproc SNAP { exec psql "service=$SM_PG_SERVICE" -X -q -tA -v ON_ERROR_STOP=1 2> "$W/snap.err"; }
SNAP_PID=$SNAP_PID
printf '%s\n' "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;" "SELECT pg_export_snapshot();" >&"${SNAP[1]}"
read -r -t 120 SNAPSHOT <&"${SNAP[0]}" || SNAPSHOT=""
if ! [[ "$SNAPSHOT" =~ ^[0-9A-F]+-[0-9A-F]+(-[0-9]+)?$ ]]; then
  avertir "instantané non exporté ($(head -c 200 "$W/snap.err" | tr '\n' ' ')) ; empreinte prise après le pg_dump"
  kill "$SNAP_PID" 2>/dev/null || true; SNAP_PID="" SNAPSHOT="" SYNCHRONE=non
fi
T1=$(date +%s)
pg_dump "service=$SM_PG_SERVICE" ${SNAPSHOT:+--snapshot="$SNAPSHOT"} --format=custom --compress=6 \
  --lock-wait-timeout=2min --file="$W/$NOM.dump" 2> "$W/pg_dump.err" \
  || echouer 30 "pg_dump : $(head -c 500 "$W/pg_dump.err" | tr '\n' ' ')"
DUREE_DUMP=$(( $(date +%s) - T1 ))

ETAPE="empreinte"
if [ "$SYNCHRONE" = oui ]; then
  {
    printf '\\o %s\n' "$W/$NOM.empreinte.tsv"
    sed -e '/^BEGIN ISOLATION LEVEL/d' -e '/^COMMIT;$/d' "$SM_VERIFIER_SQL"
    printf '\\o\nCOMMIT;\n\\pset format unaligned\n\\pset tuples_only on\nSELECT %s;\n' "'FIN-EMPREINTE'"
  } >&"${SNAP[1]}"
  FIN_LUE=""; read -r -t 900 FIN_LUE <&"${SNAP[0]}" || true
  [ "$FIN_LUE" = FIN-EMPREINTE ] || echouer 30 "empreinte : $(head -c 300 "$W/snap.err" | tr '\n' ' ')"
  eval "exec ${SNAP[1]}>&-"; wait "$SNAP_PID" 2>/dev/null || true; SNAP_PID=""
else
  psql_ro -f "$SM_VERIFIER_SQL" > "$W/$NOM.empreinte.tsv" 2> "$W/psql.err" \
    || echouer 30 "empreinte : $(head -c 300 "$W/psql.err" | tr '\n' ' ')"
fi

# --- 3. Vérification de l'archive -----------------------------------------------------------------------------
ETAPE="vérification"
pg_restore --list "$W/$NOM.dump" > "$W/sommaire.txt" 2> "$W/pg_restore.err" \
  || echouer 30 "sommaire illisible : $(head -c 300 "$W/pg_restore.err" | tr '\n' ' ')"
for table in users collection wiki schema_migrations; do
  grep -q "TABLE DATA public $table " "$W/sommaire.txt" || echouer 30 "table $table absente de l'archive"
done
VERSION="$(awk -F'\t' '$1=="schema.version"{print $2}' "$W/$NOM.empreinte.tsv")"
[[ "$VERSION" =~ ^[0-9]+$ ]] || echouer 30 "version du schéma illisible dans l'empreinte"
KO="$(awk -F'\t' '$1 ~ /^integrite\./ && $2 != "0" {printf "%s=%s ", $1, $2}' "$W/$NOM.empreinte.tsv")"
[ -z "$KO" ] || avertir "contrôles d'intégrité non nuls dans la PRODUCTION : $KO"
# Volume réellement transféré depuis Neon (données non compressées), mesuré sans réseau.
TRANSFERT="$(pg_restore --file=- "$W/$NOM.dump" 2>/dev/null | wc -c)"
SHA_CLAIR="$(sha256sum "$W/$NOM.dump" | cut -d' ' -f1)"
TAILLE="$(stat -c %s "$W/$NOM.dump")"
log "Archive vérifiée : $(( TAILLE / 1024 )) Kio, schéma $VERSION, $(grep -c 'TABLE DATA' "$W/sommaire.txt") tables, transfert $(( TRANSFERT / 1048576 )) Mo en ${DUREE_DUMP} s, instantané commun : $SYNCHRONE."

# --- 4. Chiffrement (clé publique seulement) ------------------------------------------------------------------
ETAPE="chiffrement"
for f in dump empreinte.tsv; do
  age --encrypt --recipients-file "$SM_DESTINATAIRE_AGE" --output "$W/$NOM.$f.age" "$W/$NOM.$f" 2> "$W/age.err" \
    || echouer 40 "age ($f) : $(head -c 300 "$W/age.err")"
  [ "$(head -c 21 "$W/$NOM.$f.age")" = "age-encryption.org/v1" ] || echouer 40 "fichier chiffré invalide ($f)"
  effacer "$W/$NOM.$f"
done
{
  ( cd "$W" && sha256sum "$NOM.dump.age" "$NOM.empreinte.tsv.age" )
  printf '# nom=%s\n# date=%s\n# dump_sha256_clair=%s\n# dump_octets=%s\n# transfert_octets=%s\n' \
    "$NOM" "$MAINTENANT" "$SHA_CLAIR" "$TAILLE" "$TRANSFERT"
  printf '# schema=%s\n# postgres_serveur=%s\n# postgres_serveur_num=%s\n# pg_dump=%s\n# instantane_commun=%s\n' \
    "$VERSION" "$MAJ_SERVEUR" "$VNUM" "$(pg_dump --version | awk '{print $3}')" "$SYNCHRONE"
} > "$W/$NOM.sha256"

# --- 5. Envoi et contrôle distant (manifeste en dernier : il marque la sauvegarde comme complète) ----------------
ETAPE="envoi"
for f in "$NOM.dump.age" "$NOM.empreinte.tsv.age" "$NOM.sha256"; do
  rc copyto "$W/$f" "$SM_DESTINATION/quotidiennes/$f" 2> "$W/rclone.err" \
    || echouer 50 "envoi de $f : $(tail -c 400 "$W/rclone.err" | tr '\n' ' ')"
  DIST="$(empreinte_distante quotidiennes "$f")"
  case "$DIST" in
    taille:*) [ "${DIST#taille:}" = "$(stat -c %s "$W/$f")" ] || echouer 50 "taille distante différente pour $f" ;;
    *) [ "$DIST" = "$(sha1sum "$W/$f" | cut -d' ' -f1)" ] || echouer 50 "sha1 distant différent pour $f" ;;
  esac
done
log "Envoyée et contrôlée : quotidiennes/$NOM (3 fichiers)."

# --- 6. Promotion hebdomadaire puis rotation -------------------------------------------------------------------
ETAPE="hebdomadaire"
semaine() { date -u -d "$(echo "$1" | sed -E 's/^stackmonsters-([0-9]{4})([0-9]{2})([0-9]{2})T.*/\1-\2-\3/')" +%G-W%V; }
SEMAINE="$(semaine "$NOM")"
DEJA=""
for g in $(groupes_complets hebdomadaires); do [ "$(semaine "$g")" = "$SEMAINE" ] && DEJA="$g"; done
if [ -z "$DEJA" ]; then
  for f in "$NOM.dump.age" "$NOM.empreinte.tsv.age" "$NOM.sha256"; do
    rc copyto "$SM_DESTINATION/quotidiennes/$f" "$SM_DESTINATION/hebdomadaires/$f" 2> "$W/rclone.err" \
      || echouer 50 "copie hebdomadaire de $f : $(tail -c 300 "$W/rclone.err" | tr '\n' ' ')"
  done
  log "Promue hebdomadaire de la semaine $SEMAINE."
fi

ETAPE="rotation"
rotation() {  # dossier nombre_à_garder
  local dossier="$1" garder="$2" tous complets n a_supprimer g f
  complets="$(groupes_complets "$dossier")"
  n="$(printf '%s\n' "$complets" | grep -c . || true)"
  # Jamais de rotation si la sauvegarde du jour n'est pas complète à destination (sécurité).
  [ "$dossier" = hebdomadaires ] || printf '%s\n' "$complets" | grep -qx "$NOM" || echouer 60 "sauvegarde du jour absente avant rotation"
  a_supprimer=""
  [ "$n" -gt "$garder" ] && a_supprimer="$(printf '%s\n' "$complets" | head -n $(( n - garder )))"
  # Restes d'envois interrompus (sans manifeste), sauf la sauvegarde en cours.
  tous="$(rc lsf --files-only "$SM_DESTINATION/$dossier/" | sed -n 's/^\(stackmonsters-[0-9]\{8\}T[0-9]\{4\}Z\)\..*/\1/p' | sort -u)"
  for g in $tous; do
    printf '%s\n' "$complets" | grep -qx "$g" || [ "$g" = "$NOM" ] || a_supprimer="$a_supprimer $g"
  done
  for g in $a_supprimer; do
    # Jamais la sauvegarde du jour, même si l'horloge a reculé et qu'elle paraît la plus ancienne.
    [ "$g" = "$NOM" ] && continue
    for f in "$g.dump.age" "$g.empreinte.tsv.age" "$g.sha256"; do
      rc deletefile "$SM_DESTINATION/$dossier/$f" 2>/dev/null || true
    done
    rc lsf --files-only "$SM_DESTINATION/$dossier/" --include "$g.*" | grep -q . && echouer 60 "suppression impossible : $dossier/$g"
    log "Rotation : $dossier/$g supprimée."
  done
  return 0
}
rotation quotidiennes "$SM_GARDER_QUOTIDIENNES"
rotation hebdomadaires "$SM_GARDER_HEBDOMADAIRES"

# Copie locale chiffrée des dernières sauvegardes (second emplacement, sur ce serveur).
mkdir -p "$SM_ETAT/local"
mv "$W/$NOM.dump.age" "$W/$NOM.empreinte.tsv.age" "$W/$NOM.sha256" "$SM_ETAT/local/"
ls -1 "$SM_ETAT/local" | sed -n 's/\.sha256$//p' | sort | head -n -"$SM_COPIES_LOCALES" | while read -r g; do
  rm -f "$SM_ETAT/local/$g".*
done

ETAPE="terminé"
NB_Q="$(groupes_complets quotidiennes | grep -c . || true)"; NB_H="$(groupes_complets hebdomadaires | grep -c . || true)"
log "Sauvegarde $NOM réussie : $NB_Q quotidienne(s), $NB_H hebdomadaire(s) à destination."
if [ "$TRANSFERT" -gt $(( SM_TRANSFERT_ALERTE_MO * 1048576 )) ]; then
  avertir "transfert de $(( TRANSFERT / 1048576 )) Mo par sauvegarde, au-dessus de $SM_TRANSFERT_ALERTE_MO Mo : quota Neon Free (5 Go/mois) à surveiller"
  CODE=70
fi
exit "$CODE"
