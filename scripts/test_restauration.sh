#!/usr/bin/env bash
# Test de restauration de la base StackMonsters dans des conteneurs Postgres JETABLES (issue #16).
#
#   scripts/test_restauration.sh
#       Mode fictif (par défaut) : base source jetable migrée avec les migrations du dépôt (schéma 22) et remplie
#       de données FICTIVES (scripts/restauration/donnees_fictives.sql), sauvegarde pg_dump, restauration dans un
#       second conteneur, comparaison source / restaurée (scripts/restauration/verifier.sql), démarrage de l'API
#       sur la base restaurée, durées. Aucune base existante n'est contactée.
#
#   scripts/test_restauration.sh --dump FICHIER.dump [--attendu EMPREINTE.tsv]
#       Restaure une sauvegarde existante (format pg_dump -Fc) dans un conteneur jetable et la contrôle. Avec
#       --attendu, compare à l'empreinte de la source (sortie de verifier.sql prise au moment de la sauvegarde).
#       Pour une sauvegarde de production : seulement avec l'autorisation d'Eleazar (docs/sauvegarde-restauration.md).
#
# Variables : SM_PG_IMAGE (postgres:18 par défaut, même version majeure que la source ou plus récente),
# SM_PYTHON (Python qui a les dépendances de l'API ; par défaut .venv/bin/python du dépôt), SM_NB_MEMBRES (200),
# SM_NB_FICHES (3000), SM_SORTIE (dossier des résultats ; temporaire par défaut), SM_SANS_API=1,
# SM_GARDER_SAUVEGARDE=1 (garde la sauvegarde fictive), SM_VERSION_ATTENDUE (dernière migration du dépôt par défaut).
# Les conteneurs (sm-restau-*), leurs mots de passe aléatoires et l'API de contrôle disparaissent en fin de script,
# même en cas d'échec. Les sauvegardes fictives sont effacées ; seuls les rapports restent dans SM_SORTIE.
set -euo pipefail
RACINE="$(cd "$(dirname "$0")/.." && pwd)"
cd "$RACINE"

IMAGE="${SM_PG_IMAGE:-postgres:18}"
PY="${SM_PYTHON:-$RACINE/.venv/bin/python}"
NB_MEMBRES="${SM_NB_MEMBRES:-200}"
NB_FICHES="${SM_NB_FICHES:-3000}"
SORTIE="${SM_SORTIE:-$(mktemp -d "${TMPDIR:-/tmp}/sm-restauration.XXXXXX")}"
mkdir -p "$SORTIE"
DUMP_EXTERNE="" ATTENDU=""
while [ $# -gt 0 ]; do
  case "$1" in
    --dump) DUMP_EXTERNE="$(realpath "$2")"; shift 2 ;;
    --attendu) ATTENDU="$(realpath "$2")"; shift 2 ;;
    *) echo "Option inconnue : $1" >&2; exit 2 ;;
  esac
done

ID="$(date +%Y%m%d%H%M%S)-$$"
SOURCE="sm-restau-source-$ID"
CIBLE="sm-restau-cible-$ID"
API_PID=""
nettoyer() {
  [ -n "$API_PID" ] && kill "$API_PID" 2>/dev/null || true
  docker rm -f "$SOURCE" "$CIBLE" >/dev/null 2>&1 || true
  [ "${SM_GARDER_SAUVEGARDE:-0}" = "1" ] || rm -f "$SORTIE/sauvegarde.dump"
  if docker ps -a --format '{{.Names}}' | grep -q "^sm-restau-.*-$ID$"; then
    echo "ATTENTION : conteneur jetable encore présent ($ID)" >&2
  else
    echo "Nettoyage : conteneurs $SOURCE / $CIBLE supprimés."
  fi
}
trap nettoyer EXIT

ms() { date +%s%3N; }
etape() { printf '\n== %s\n' "$*"; }
port_libre() { python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])'; }

# Conteneur jetable : lié à 127.0.0.1 seulement, mot de passe aléatoire, étiqueté pour être reconnu.
demarrer() {
  local nom="$1" port="$2" mdp="$3"
  docker run -d --rm --name "$nom" --label sm.usage=test-restauration \
    -e POSTGRES_PASSWORD="$mdp" -p "127.0.0.1:$port:5432" "$IMAGE" >/dev/null
  for _ in $(seq 1 60); do
    # pg_isready seul ne suffit pas : l'image redémarre le serveur après l'initialisation.
    if docker exec "$nom" psql -U postgres -d postgres -tAc 'SELECT 1' >/dev/null 2>&1; then
      sleep 1; docker exec "$nom" psql -U postgres -d postgres -tAc 'SELECT 1' >/dev/null 2>&1 && return 0
    fi
    sleep 1
  done
  echo "Postgres ne démarre pas dans $nom" >&2; return 1
}

# Python sans l'environnement de l'appelant : aucune variable NEON_PROD*, DATABASE_URL ou secret hérité.
py_isole() { env -i PATH="/usr/bin:/bin" HOME="$HOME" "$@"; }

empreinte() {  # conteneur base fichier
  docker exec -i "$1" psql -U postgres -d "$2" -X -q -f - < scripts/restauration/verifier.sql > "$3"
}

# Version attendue : la dernière migration du dépôt (22 au 28/11/2026), sauf SM_VERSION_ATTENDUE.
ATTENDUE="${SM_VERSION_ATTENDUE:-$(cd "$RACINE" && py_isole "$PY" -c 'import sys; sys.path.insert(0, "."); from api.index import MIGRATIONS; print(MIGRATIONS[-1][0])')}"
T0=$(ms)
MDP_CIBLE="$(openssl rand -hex 16)"
PORT_CIBLE="$(port_libre)"

if [ -z "$DUMP_EXTERNE" ]; then
  etape "Source jetable ($IMAGE) : migrations du dépôt puis données fictives"
  MDP_SOURCE="$(openssl rand -hex 16)"
  PORT_SOURCE="$(port_libre)"
  demarrer "$SOURCE" "$PORT_SOURCE" "$MDP_SOURCE"
  docker exec "$SOURCE" createdb -U postgres sm_source
  URL_SOURCE="postgresql://postgres:$MDP_SOURCE@127.0.0.1:$PORT_SOURCE/sm_source"
  # Garde-fou du dépôt, sans SM_PROD_DB_HOST : seule une base locale est acceptée.
  py_isole DATABASE_URL="$URL_SOURCE" python3 scripts/garde_prod.py
  py_isole DATABASE_URL="$URL_SOURCE" "$PY" scripts/migrer_schema.py
  docker exec -i "$SOURCE" psql -U postgres -d sm_source -X -q -v ON_ERROR_STOP=1 \
    -v nb_membres="$NB_MEMBRES" -v nb_fiches="$NB_FICHES" -f - < scripts/restauration/donnees_fictives.sql
  empreinte "$SOURCE" sm_source "$SORTIE/empreinte-source.tsv"
  ATTENDU="$SORTIE/empreinte-source.tsv"
  TAILLE_BASE="$(docker exec "$SOURCE" psql -U postgres -d sm_source -tAc "SELECT pg_size_pretty(pg_database_size('sm_source'))")"

  etape "Sauvegarde (pg_dump -Fc, version du serveur source)"
  T1=$(ms)
  docker exec "$SOURCE" pg_dump -U postgres -d sm_source -Fc -Z 6 -f /tmp/sauvegarde.dump
  docker cp -q "$SOURCE:/tmp/sauvegarde.dump" "$SORTIE/sauvegarde.dump"
  T2=$(ms)
  DUMP="$SORTIE/sauvegarde.dump"
else
  etape "Sauvegarde fournie : $DUMP_EXTERNE"
  DUMP="$DUMP_EXTERNE"
  TAILLE_BASE="inconnue"
  T1=$(ms); T2=$T1
fi

SHA_AVANT="$(sha256sum "$DUMP" | cut -d' ' -f1)"
TAILLE_DUMP="$(du -h "$DUMP" | cut -f1)"
echo "Sauvegarde : $TAILLE_DUMP, sha256 $SHA_AVANT"

etape "Restauration dans un second conteneur jetable"
demarrer "$CIBLE" "$PORT_CIBLE" "$MDP_CIBLE"
T3=$(ms)
docker cp -q "$DUMP" "$CIBLE:/tmp/sauvegarde.dump"
SHA_APRES="$(docker exec "$CIBLE" sha256sum /tmp/sauvegarde.dump | cut -d' ' -f1)"
[ "$SHA_AVANT" = "$SHA_APRES" ] || { echo "Empreinte sha256 différente après copie" >&2; exit 1; }
# Lecture du sommaire : une archive tronquée ou corrompue échoue ici, avant toute restauration.
NB_OBJETS="$(docker exec "$CIBLE" pg_restore -l /tmp/sauvegarde.dump | grep -vc '^;')"
docker exec "$CIBLE" createdb -U postgres sm_restaure
docker exec "$CIBLE" pg_restore -U postgres -d sm_restaure --no-owner --no-acl --exit-on-error -j 2 /tmp/sauvegarde.dump
T4=$(ms)
echo "Restauration terminée : $NB_OBJETS objets dans le sommaire de l'archive."

etape "Contrôles de la base restaurée"
empreinte "$CIBLE" sm_restaure "$SORTIE/empreinte-restauree.tsv"
T5=$(ms)
ECHEC=0
VERSION="$(awk -F'\t' '$1=="schema.version"{print $2}' "$SORTIE/empreinte-restauree.tsv")"
echo "Version du schéma restauré : $VERSION (attendue $ATTENDUE)"
awk -F'\t' '$1 ~ /^integrite\./ && $2 != "0" {print "  intégrité KO : " $1 " = " $2; k=1} END {exit k}' \
  "$SORTIE/empreinte-restauree.tsv" || ECHEC=1
if [ -n "$ATTENDU" ]; then
  if diff -u "$ATTENDU" "$SORTIE/empreinte-restauree.tsv" > "$SORTIE/ecarts.diff"; then
    echo "Source et base restaurée identiques : $(wc -l < "$ATTENDU") contrôles (lignes, contenu MD5, objets, séquences, intégrité)."
  else
    echo "ÉCARTS entre la source et la base restaurée (voir $SORTIE/ecarts.diff) :"; head -40 "$SORTIE/ecarts.diff"; ECHEC=1
  fi
fi
printf '%-28s %10s\n' "table" "lignes"
awk -F'\t' '$1 ~ /^lignes\./ {sub(/^lignes\./, "", $1); printf "%-28s %10s\n", $1, $2}' "$SORTIE/empreinte-restauree.tsv"

API_RES="non testée"
if [ -z "$DUMP_EXTERNE" ] && [ "${SM_SANS_API:-0}" != "1" ]; then
  etape "Démarrage de l'API sur la base restaurée"
  PORT_API="$(port_libre)"
  URL_CIBLE="postgresql://postgres:$MDP_CIBLE@127.0.0.1:$PORT_CIBLE/sm_restaure"
  py_isole DATABASE_URL="$URL_CIBLE" python3 scripts/garde_prod.py
  T6=$(ms)
  env -i PATH="/usr/bin:/bin" HOME="$HOME" DATABASE_URL="$URL_CIBLE" SESSION_SECRET="test-restauration-fictif" \
    "$PY" -m uvicorn api.index:app --host 127.0.0.1 --port "$PORT_API" --log-level warning > "$SORTIE/api.log" 2>&1 &
  API_PID=$!
  JETON="jeton-fictif-test-restauration"
  for _ in $(seq 1 30); do
    curl -sf -o /dev/null "http://127.0.0.1:$PORT_API/api/health" -H "Authorization: Bearer $JETON" && break; sleep 0.5
  done
  SANTE="$(curl -s -w ' HTTP %{http_code}' "http://127.0.0.1:$PORT_API/api/health" -H "Authorization: Bearer $JETON")"
  NB_API="$(curl -s "http://127.0.0.1:$PORT_API/api/cans" -H "Authorization: Bearer $JETON" | python3 -c 'import json,sys; print(len(json.load(sys.stdin)))')"
  ANONYME="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT_API/api/cans")"
  T7=$(ms)
  ATTENDU_API="$(docker exec "$SOURCE" psql -U postgres -d sm_source -tAc 'SELECT count(*) FROM collection WHERE user_id = 1')"
  echo "GET /api/health : $SANTE"
  echo "GET /api/cans (membre 1) : $NB_API canettes, attendu $ATTENDU_API (source) ; sans jeton : HTTP $ANONYME"
  if [[ "$SANTE" == *'"status":"ok"'*'HTTP 200' ]] && [ "$NB_API" = "$ATTENDU_API" ] && [ "$ANONYME" = "401" ]; then
    API_RES="OK en $(( T7 - T6 )) ms"
  else
    API_RES="ÉCHEC (voir $SORTIE/api.log)"; ECHEC=1
  fi
  kill "$API_PID" 2>/dev/null || true; API_PID=""
fi

TFIN=$(ms)
etape "Bilan"
{
  echo "date: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "image: $IMAGE ($(docker exec "$CIBLE" postgres --version))"
  echo "mode: $([ -z "$DUMP_EXTERNE" ] && echo "fictif ($NB_MEMBRES membres, $NB_FICHES fiches)" || echo "sauvegarde fournie")"
  echo "taille_base_source: $TAILLE_BASE"
  echo "taille_sauvegarde: $TAILLE_DUMP"
  echo "sha256: $SHA_AVANT"
  echo "schema_version_restauree: $VERSION (attendue $ATTENDUE)"
  echo "duree_sauvegarde_ms: $(( T2 - T1 ))"
  echo "duree_restauration_ms: $(( T4 - T3 ))"
  echo "duree_controles_ms: $(( T5 - T4 ))"
  echo "api: $API_RES"
  echo "duree_totale_ms: $(( TFIN - T0 ))"
  echo "resultat: $([ "$ECHEC" = 0 ] && [ "$VERSION" = "$ATTENDUE" ] && echo SUCCES || echo ECHEC)"
} | tee "$SORTIE/bilan.txt"
echo "Rapports : $SORTIE"
[ "$ECHEC" = 0 ] && [ "$VERSION" = "$ATTENDUE" ]
