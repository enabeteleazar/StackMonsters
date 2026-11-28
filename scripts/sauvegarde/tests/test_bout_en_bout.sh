#!/usr/bin/env bash
# Test de bout en bout de la sauvegarde SM-017, SANS la production et SANS Backblaze (SM-017, issues #16 et #42).
#
#   scripts/sauvegarde/tests/test_bout_en_bout.sh
#
# Environnement entièrement jetable, supprimé en fin de test (même en cas d'échec) :
#   - « prod » fictive : conteneur postgres:18, base neondb migrée en schéma 22 par les migrations du dépôt et
#     remplie de données FICTIVES (scripts/restauration/donnees_fictives.sql), rôle créé avec le SQL EXACT de la
#     fiche (scripts/sauvegarde/neon_role_lecture_seule.sql) ;
#   - « serveur » : conteneur ubuntu:26.04 avec les paquets de la fiche (age, rclone, postgresql-client-18,
#     postgresql-18), installé par installer.sh (--sans-systemd), utilisateur sm-sauvegarde, clé age DE TEST ;
#   - stockage simulé : dossier local derrière un « remote » rclone nommé b2 (même syntaxe que Backblaze) ;
#   - alertes : faux Healthchecks local qui enregistre chaque ping.
# Scénario : 35 jours simulés (rotation 7 + 4), restauration (quotidienne et hebdomadaire) avec la clé de test,
# restauration vers une base neuve, cas d'échec (base injoignable, envoi impossible, fichiers corrompus, mauvaise
# clé, rôle non sûr, base trop grosse, verrou, seuil de transfert), désinstallation.
# Variables : SM_JOURS (35), SM_NB_MEMBRES (50), SM_NB_FICHES (500), SM_PYTHON (.venv du dépôt), SM_GARDER_IMAGE=1.
set -Eeuo pipefail
RACINE="$(cd "$(dirname "$(readlink -f "$0")")/../../.." && pwd)"
cd "$RACINE"
PY="${SM_PYTHON:-$RACINE/.venv/bin/python}"
JOURS="${SM_JOURS:-35}"
IMAGE_SRC="${SM_PG_SOURCE_IMAGE:-postgres:17}"   # Neon : Postgres 17 probable ; 17.12 pose les options pg_attver
ID="$(date +%Y%m%d%H%M%S)-$$"
IMG="sm-sauvegarde-test:$ID" NET="sm-sauv-test-$ID" SRCDB="sm-sauv-source-$ID" SRV="sm-sauv-serveur-$ID"
TMPD="$(mktemp -d "${TMPDIR:-/tmp}/sm-sauv-test.XXXXXX")"
OK=0 KO=0 RESUME=""

nettoyer() {
  docker rm -f "$SRV" "$SRCDB" >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
  [ "${SM_GARDER_IMAGE:-0}" = 1 ] || docker rmi -f "$IMG" >/dev/null 2>&1 || true
  rm -rf "$TMPD"
  local reste; reste="$(docker ps -a --format '{{.Names}}' | grep -c -- "-$ID$" || true)"
  echo "Nettoyage : conteneurs, réseau$([ "${SM_GARDER_IMAGE:-0}" = 1 ] || echo ', image') et fichiers temporaires supprimés (restants : $reste)."
}
trap nettoyer EXIT

cas() {  # libellé attendu obtenu [détail]
  if [ "$2" = "$3" ]; then OK=$((OK + 1)); printf '  [OK]   %s (%s)%s\n' "$1" "$3" "${4:+ — $4}"
  else KO=$((KO + 1)); printf '  [KO]   %s : attendu %s, obtenu %s%s\n' "$1" "$2" "$3" "${4:+ — $4}"; fi
  RESUME="$RESUME$([ "$2" = "$3" ] && echo OK || echo KO)|$1|$3|${4:-}"$'\n'
}
etape() { printf '\n== %s\n' "$*"; }
dx() { docker exec -i "$SRV" "$@"; }
sql_src() { docker exec -i "$SRCDB" psql -U postgres -d neondb -X -q -tA -v ON_ERROR_STOP=1 "$@"; }
sauv() {  # date [VAR=valeur…] : lance une sauvegarde sous sm-sauvegarde, rend le code de sortie
  local d="$1"; shift
  dx runuser -u sm-sauvegarde -- env SM_MAINTENANT="$d" "$@" /opt/sm-sauvegarde/sauvegarde.sh > "$TMPD/sauv.log" 2>&1 && echo 0 || echo $?
}
restau() {  # entrée options… : lance restaurer.sh en root (comme sudo), rend le code de sortie
  local entree="$1"; shift
  printf '%s\n' "$entree" | dx /opt/sm-sauvegarde/restaurer.sh "$@" > "$TMPD/restau.log" 2>&1 && echo 0 || echo $?
}
nb_distants() { dx sh -c "ls /stockage-simule/stackmonsters/$1 2>/dev/null | wc -l"; }
pings() { dx sh -c "grep -c '^POST $1 ' /hc/pings.log || true"; }
derniere_ligne_journal() { dx tail -1 /var/lib/sm-sauvegarde/journal.tsv | cut -f3,4,5; }

etape "Préparation : image ubuntu:26.04 avec les paquets de la fiche"
cat > "$TMPD/Dockerfile" <<'EOF'
FROM ubuntu:26.04
RUN mkdir -p /etc/postgresql-common/createcluster.d \
 && echo "create_main_cluster = false" > /etc/postgresql-common/createcluster.d/sans-cluster.conf \
 && apt-get update -qq \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
      age rclone postgresql-client-18 postgresql-18 curl ca-certificates python3 systemd systemd-sysv >/dev/null \
 && rm -rf /var/lib/apt/lists/*
EOF
T=$(date +%s)
docker build -q -t "$IMG" "$TMPD" >/dev/null
echo "Image construite en $(( $(date +%s) - T )) s : $(docker run --rm "$IMG" sh -c 'echo age $(age --version), rclone $(rclone version | head -1 | cut -d" " -f2), $(pg_dump --version)')"

etape "« Prod » fictive : $IMAGE_SRC, migrations du dépôt, données fictives, rôle de la fiche"
docker network create "$NET" >/dev/null
MDP_SRC="$(openssl rand -hex 16)" MDP_RO="$(openssl rand -hex 16)"
PORT_SRC="$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')"
docker run -d --name "$SRCDB" --network "$NET" --label sm.usage=test-sauvegarde -e POSTGRES_PASSWORD="$MDP_SRC" \
  -e POSTGRES_DB=neondb -p "127.0.0.1:$PORT_SRC:5432" "$IMAGE_SRC" >/dev/null
for _ in $(seq 1 60); do
  if docker exec "$SRCDB" psql -U postgres -d neondb -tAc 'SELECT 1' >/dev/null 2>&1; then
    sleep 1; docker exec "$SRCDB" psql -U postgres -d neondb -tAc 'SELECT 1' >/dev/null 2>&1 && break
  fi; sleep 1
done
URL_SRC="postgresql://postgres:$MDP_SRC@127.0.0.1:$PORT_SRC/neondb"
env -i PATH=/usr/bin:/bin HOME="$HOME" DATABASE_URL="$URL_SRC" python3 scripts/garde_prod.py
env -i PATH=/usr/bin:/bin HOME="$HOME" DATABASE_URL="$URL_SRC" "$PY" scripts/migrer_schema.py | tail -1
sql_src -v nb_membres="${SM_NB_MEMBRES:-50}" -v nb_fiches="${SM_NB_FICHES:-500}" -f - < scripts/restauration/donnees_fictives.sql
sed "s/MOT_DE_PASSE_A_REMPLACER/$MDP_RO/" scripts/sauvegarde/neon_role_lecture_seule.sql | sql_src -f - > "$TMPD/role.txt"
cas "SQL de la fiche : rôle en lecture seule (rôle|super|createrole|tables modifiables)" "sm_sauvegarde|f|f|0" "$(tail -1 "$TMPD/role.txt")"
echo "Base fictive : schéma $(sql_src -c 'SELECT max(version) FROM schema_migrations'), $(sql_src -c 'SELECT count(*) FROM users') membres, $(sql_src -c 'SELECT count(*) FROM collection') canettes en collection, $(sql_src -c "SELECT pg_size_pretty(pg_database_size('neondb'))")."

etape "« Serveur » : installer.sh, clé age de test, faux Healthchecks"
# Conteneur avec systemd comme PID 1 (--privileged, jetable) : le vrai service durci et le vrai timer sont testés.
docker run -d --name "$SRV" --network "$NET" --label sm.usage=test-sauvegarde --privileged --cgroupns=private \
  --tmpfs /run --tmpfs /run/lock -v "$RACINE:/depot:ro" "$IMG" /lib/systemd/systemd >/dev/null
for _ in $(seq 1 30); do
  case "$(docker exec "$SRV" systemctl is-system-running 2>/dev/null)" in running|degraded) break ;; esac; sleep 1
done
dx sh -c 'mkdir -m 700 /cle-test && age-keygen -o /cle-test/cle.txt 2>/dev/null && mkdir /hc && mkdir -m 777 /stockage-simule && useradd -m agent'
cat > "$TMPD/hc.py" <<'EOF'
import http.server
class H(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        corps = self.rfile.read(int(self.headers.get("Content-Length", 0) or 0))
        chemin = self.path.split("?")[0]
        with open("/hc/pings.log", "a") as f:
            f.write(f"POST {chemin} {len(corps)}\n")
        if chemin.rsplit("/", 1)[-1].isdigit():
            open("/hc/dernier-echec.txt", "wb").write(corps)
        self.send_response(200); self.end_headers(); self.wfile.write(b"OK")
    do_GET = do_POST
    def log_message(self, *a): pass
http.server.ThreadingHTTPServer(("127.0.0.1", 8099), H).serve_forever()
EOF
docker cp -q "$TMPD/hc.py" "$SRV:/hc/hc.py"
docker exec -d "$SRV" python3 /hc/hc.py
AGE_PUB="$(dx age-keygen -y /cle-test/cle.txt)"
CLE="$(dx grep -h '^AGE-SECRET-KEY-1' /cle-test/cle.txt)"
printf '%s\n' "$SRCDB" neondb sm_sauvegarde "$MDP_RO" keyid-fictif cle-fictive simule "$AGE_PUB" \
  "http://127.0.0.1:8099/quotidien" "http://127.0.0.1:8099/mensuel" \
  | docker exec -i -e SM_TEST_STOCKAGE_LOCAL=/stockage-simule/stackmonsters -e SM_PG_SSLMODE=disable "$SRV" \
      bash /depot/scripts/sauvegarde/installer.sh > "$TMPD/install.log" 2>&1 && R=0 || R=$?
sed 's/^/    /' "$TMPD/install.log"
cas "installer.sh (connexion, stockage, alerte vérifiés)" 0 "$R"
cas "secrets : propriétaire et droits" \
  "sm-sauvegarde 600 destinataire.age|sm-sauvegarde 600 pg_service.conf|sm-sauvegarde 600 pgpass|sm-sauvegarde 600 rclone.conf|sm-sauvegarde 600 sauvegarde.conf|" \
  "$(dx sh -c 'cd /etc/sm-sauvegarde && stat -c "%U %a %n" * | tr "\n" "|"')"
cas "dossier /etc/sm-sauvegarde" "root:sm-sauvegarde 750" "$(dx stat -c '%U:%G %a' /etc/sm-sauvegarde)"
cas "un autre utilisateur (agent) ne lit pas les secrets" refus \
  "$(dx runuser -u agent -- cat /etc/sm-sauvegarde/pgpass >/dev/null 2>&1 && echo lu || echo refus)"
cas "un autre utilisateur (agent) ne modifie pas les scripts" refus \
  "$(dx runuser -u agent -- sh -c 'echo x >> /opt/sm-sauvegarde/sauvegarde.sh' >/dev/null 2>&1 && echo modifié || echo refus)"
cas "mot de passe absent des réglages et du journal d'installation" 0 \
  "$(( $(dx grep -c "$MDP_RO" /etc/sm-sauvegarde/sauvegarde.conf || true) + $(grep -c "$MDP_RO" "$TMPD/install.log" || true) ))"

etape "Vrai service systemd (durci) et vrai timer, à la date réelle"
cas "timer activé" enabled "$(dx systemctl is-enabled sm-sauvegarde.timer)"
PROCH="$(dx systemctl show sm-sauvegarde.timer -p NextElapseUSecRealtime --value)"
cas "prochain déclenchement entre 02:00 et 02:30 UTC" oui \
  "$(H=$(TZ=UTC date -d "$PROCH" +%H%M 2>/dev/null || echo 9999); [ "$H" -ge 0200 ] && [ "$H" -le 0230 ] && echo oui || echo "non ($PROCH)")"
# Seule surcharge propre au test : le stockage simulé est un dossier local, que ProtectSystem=strict met en lecture seule
# (avec Backblaze, l'envoi passe par le réseau et aucune écriture locale hors /var/lib/sm-sauvegarde n'est nécessaire).
dx sh -c 'mkdir -p /etc/systemd/system/sm-sauvegarde.service.d && printf "[Service]\nReadWritePaths=/stockage-simule\n" > /etc/systemd/system/sm-sauvegarde.service.d/test-stockage-local.conf && systemctl daemon-reload'
T=$(date +%s); dx systemctl start sm-sauvegarde.service >/dev/null 2>&1 || true
cas "systemctl start sm-sauvegarde.service" "success 0" \
  "$(dx systemctl show sm-sauvegarde.service -p Result --value) $(dx systemctl show sm-sauvegarde.service -p ExecMainStatus --value)" "$(( $(date +%s) - T )) s"
dx journalctl -u sm-sauvegarde.service --no-pager -o cat | grep -E 'Connecté|Archive vérifiée|réussie|ÉCHEC' | sed 's/^/    /'
cas "le service tourne sous sm-sauvegarde" sm-sauvegarde "$(dx systemctl show sm-sauvegarde.service -p User --value)"
echo "    systemd-analyze security : $(dx systemd-analyze security sm-sauvegarde.service --no-pager 2>/dev/null | tail -1)"

etape "Sauvegardes quotidiennes sur $JOURS jours simulés (une annonce ajoutée chaque jour, une migration simulée au jour 17)"
ECHECS_JOURS=0 DUREES=""
for d in $(seq 0 $(( JOURS - 1 ))); do
  JOUR="$(date -u -d "2026-12-01 +$d day" +%Y-%m-%d)"
  sql_src -c "INSERT INTO annonces (texte, cree, notifies, titre) VALUES ('Jour $JOUR', 1764547200 + $d * 86400, 0, 'Jour $d')"
  [ "$d" = 16 ] && sql_src -c "CREATE TABLE migration_simulee (id int PRIMARY KEY, note text); INSERT INTO migration_simulee VALUES (1, 'créée après le rôle')"
  T=$(date +%s%3N); R="$(sauv "${JOUR}T02:17:00Z")"; DUREES="$DUREES $(( $(date +%s%3N) - T ))"
  if [ "$R" != 0 ]; then ECHECS_JOURS=$((ECHECS_JOURS + 1)); echo "  jour $JOUR : code $R"; tail -5 "$TMPD/sauv.log"; fi
done
cas "$JOURS sauvegardes successives réussies" 0 "$ECHECS_JOURS" \
  "durée par sauvegarde : $(echo $DUREES | tr ' ' '\n' | sort -n | awk '{a[NR]=$1} END {printf "min %.1f s, médiane %.1f s, max %.1f s", a[1]/1000, a[int((NR+1)/2)]/1000, a[NR]/1000}')"
grep -E 'Archive vérifiée|réussie' "$TMPD/sauv.log" | sed 's/^/    dernière : /'
Q="$(dx ls /stockage-simule/stackmonsters/quotidiennes | sed -n 's/\.sha256$//p' | tr '\n' ' ')"
H="$(dx ls /stockage-simule/stackmonsters/hebdomadaires | sed -n 's/\.sha256$//p' | tr '\n' ' ')"
ATT_Q="" ; for d in $(seq $(( JOURS - 7 )) $(( JOURS - 1 ))); do ATT_Q="${ATT_Q}stackmonsters-$(date -u -d "2026-12-01 +$d day" +%Y%m%d)T0217Z "; done
ATT_H="$(for d in $(seq 0 $(( JOURS - 1 ))); do date -u -d "2026-12-01 +$d day" '+%G-W%V %Y%m%d'; done | awk '!vu[$1]++ {print $2}' | tail -4 | sed 's/.*/stackmonsters-&T0217Z/' | tr '\n' ' ')"
cas "rotation : les 7 dernières quotidiennes" "$ATT_Q" "$Q"
cas "rotation : 4 hebdomadaires (premier jour de chacune des 4 dernières semaines ISO)" "$ATT_H" "$H"
NBH="$(wc -w <<< "$ATT_H")"
cas "fichiers à destination (3 par sauvegarde : .dump.age, .empreinte.tsv.age, .sha256)" "21+$(( 3 * NBH ))" "$(nb_distants quotidiennes)+$(nb_distants hebdomadaires)"
cas "copies locales chiffrées (2 dernières)" 6 "$(dx sh -c 'ls /var/lib/sm-sauvegarde/local | wc -l')"
cas "journal : une ligne SUCCES par jour (+1 pour le vrai service)" "$(( JOURS + 1 ))" "$(dx grep -c $'\tSUCCES\t' /var/lib/sm-sauvegarde/journal.tsv)"
cas "alertes : pings start / succès reçus (+1 pour le vrai service)" "$(( JOURS + 1 ))/$(( JOURS + 1 ))" "$(pings /quotidien/start)/$(pings /quotidien)"
cas "empreinte prise dans le même instantané que le pg_dump (manifestes à destination)" "$(( 7 + NBH ))/$(( 7 + NBH ))" \
  "$(dx sh -c 'cat /stockage-simule/stackmonsters/*/*.sha256' | grep -c 'instantane_commun=oui')/$(dx sh -c 'ls /stockage-simule/stackmonsters/*/*.sha256 | wc -l')"
cas "aucun fichier en clair sur le serveur ni à destination" 0 \
  "$(dx sh -c 'find /var/lib/sm-sauvegarde /stockage-simule \( -name "*.dump" -o -name "*.empreinte.tsv" -o -name "travail.*" \) | wc -l')"
cas "fichiers .age tous au format age (en-tête age-encryption.org/v1)" "$(( 2 * (7 + NBH) ))" \
  "$(dx sh -c 'for f in /stockage-simule/stackmonsters/*/*.age; do head -c 21 "$f"; echo; done' | grep -c '^age-encryption.org/v1$')"
cas "aucune donnée fictive lisible à destination (recherche de « exemple.test »)" 0 \
  "$(dx sh -c 'grep -rl "exemple.test" /stockage-simule /var/lib/sm-sauvegarde | wc -l')"
PREM="$(echo "$H" | awk '{print $1}')" DERN="$(echo "$Q" | awk '{print $NF}')"
A1="$(dx sh -c "age -d -i /cle-test/cle.txt /stockage-simule/stackmonsters/hebdomadaires/$PREM.empreinte.tsv.age" | awk -F'\t' '$1=="lignes.annonces"{print $2}')"
A2="$(dx sh -c "age -d -i /cle-test/cle.txt /stockage-simule/stackmonsters/quotidiennes/$DERN.empreinte.tsv.age" | awk -F'\t' '$1=="lignes.annonces"{print $2}')"
cas "chaque sauvegarde reflète l'état du jour (annonces : hebdo la plus ancienne → dernière)" "$(( A1 + JOURS - 1 - ($(date -u -d "${PREM:14:8}" +%s) - $(date -u -d 20261201 +%s)) / 86400 ))" "$A2" "$PREM : $A1, $DERN : $A2"

etape "Restauration avec la clé de test (test mensuel, en root comme avec sudo)"
T=$(date +%s%3N); R="$(restau "$CLE" --test)"; D=$(( $(date +%s%3N) - T ))
sed 's/^/    /' "$TMPD/restau.log" | grep -vE '^\s*$'
cas "test mensuel sur la dernière quotidienne ($DERN)" 0 "$R" "$(awk -v d="$D" 'BEGIN {printf "%.1f s", d / 1000}')"
cas "ping « test mensuel » reçu" 1 "$(pings /mensuel)"
R="$(restau "$CLE" --test --hebdo --nom "$PREM")"
cas "restauration de la plus ancienne hebdomadaire ($PREM)" 0 "$R" "$(grep -o 'identique à la source : [0-9]* contrôles' "$TMPD/restau.log")"
R="$(restau "" --liste)"; cas "liste des sauvegardes" "0 $(( 7 + NBH ))" "$R $(grep -c '^  stackmonsters-' "$TMPD/restau.log")"

etape "Restauration vers une base neuve (mode incident --vers)"
sql_src -c "CREATE DATABASE sm_nouvelle"
URL_NEUVE="postgresql://postgres:$MDP_SRC@$SRCDB:5432/sm_nouvelle?sslmode=disable"
R="$(restau "$CLE"$'\n'"$URL_NEUVE"$'\n'RESTAURER --vers)"
cas "restauration dans une base neuve et vide" 0 "$R" "$(grep -o 'Restaurée dans sm_nouvelle en [0-9]* s' "$TMPD/restau.log")"
cas "mot de passe de la cible absent de la sortie du script" 0 "$(grep -c "$MDP_SRC" "$TMPD/restau.log" || true)"
R="$(restau "$CLE"$'\n'"$URL_NEUVE"$'\n'RESTAURER --vers)"; cas "refus : base cible non vide" 36 "$R" "$(grep -o 'la base contient déjà [0-9]* table(s)' "$TMPD/restau.log")"
R="$(restau "$CLE"$'\n'"postgresql://postgres:$MDP_SRC@$SRCDB:5432/neondb?sslmode=disable"$'\n'RESTAURER --vers)"
cas "refus : cible = base de production" 36 "$R"
sql_src -c "CREATE DATABASE sm_autre"
R="$(restau "$CLE"$'\n'"postgresql://postgres:$MDP_SRC@$SRCDB:5432/sm_autre?sslmode=disable"$'\n'non --vers)"
cas "refus : confirmation absente" 36 "$R"

etape "Cas d'échec de la sauvegarde"
J="$(date -u -d "2026-12-01 +$JOURS day" +%Y-%m-%d)"
AVANT="$(nb_distants quotidiennes)"
docker pause "$SRCDB" >/dev/null
T=$(date +%s); R="$(sauv "${J}T02:17:00Z" SM_ESSAIS_CONNEXION=2 SM_PAUSE_ESSAI=1 PGCONNECT_TIMEOUT=3)"
docker unpause "$SRCDB" >/dev/null
cas "base injoignable : code 20" 20 "$R" "$(( $(date +%s) - T )) s, journal : $(derniere_ligne_journal | tr '\t' ' ')"
cas "base injoignable : alerte /20 envoyée avec le journal" "1 oui" "$(pings /quotidien/20) $(dx grep -q 'base injoignable' /hc/dernier-echec.txt && echo oui || echo non)"
cas "base injoignable : aucune sauvegarde supprimée" "$AVANT" "$(nb_distants quotidiennes)"

DROITS="$(dx stat -c %a /stockage-simule/stackmonsters/quotidiennes)"
dx chmod 555 /stockage-simule/stackmonsters/quotidiennes
R="$(sauv "${J}T02:17:00Z")"
dx chmod "$DROITS" /stockage-simule/stackmonsters/quotidiennes
cas "envoi impossible : code 50" 50 "$R" "journal : $(derniere_ligne_journal | tr '\t' ' ')"
cas "envoi impossible : alerte /50 envoyée" 1 "$(pings /quotidien/50)"
cas "envoi impossible : aucune sauvegarde supprimée, aucun fichier en clair laissé" "$AVANT 0" \
  "$(nb_distants quotidiennes) $(dx sh -c 'find /var/lib/sm-sauvegarde \( -name "*.dump" -o -name "travail.*" \) | wc -l')"

dx sh -c 'mkdir -m 700 /var/lib/sm-sauvegarde/admin && printf "[stackmonsters-prod-lecture]\nhost=%s\ndbname=neondb\nuser=postgres\nsslmode=disable\n" "$1" > /var/lib/sm-sauvegarde/admin/svc && printf "%s:5432:neondb:postgres:%s\n" "$1" "$2" > /var/lib/sm-sauvegarde/admin/pass && chmod 600 /var/lib/sm-sauvegarde/admin/* && chown -R sm-sauvegarde: /var/lib/sm-sauvegarde/admin' _ "$SRCDB" "$MDP_SRC"
R="$(sauv "${J}T02:17:00Z" PGSERVICEFILE=/var/lib/sm-sauvegarde/admin/svc PGPASSFILE=/var/lib/sm-sauvegarde/admin/pass)"
dx rm -rf /var/lib/sm-sauvegarde/admin
cas "rôle non sûr (propriétaire, droits d'écriture) refusé : code 10" 10 "$R" "$(grep -o "n'est pas en lecture seule" "$TMPD/sauv.log" | head -1)"
R="$(sauv "${J}T02:17:00Z" SM_TAILLE_BASE_MAX_MO=0)"; cas "base au-dessus du seuil de taille (Neon Free) : code 25" 25 "$R"
docker exec -d "$SRV" runuser -u sm-sauvegarde -- flock /var/lib/sm-sauvegarde/verrou sleep 6; sleep 1
R="$(sauv "${J}T02:17:00Z")"; cas "sauvegarde déjà en cours (verrou) : code 11" 11 "$R"
sleep 6
R="$(sauv "${J}T02:17:00Z" SM_TRANSFERT_ALERTE_MO=0)"
cas "seuil de transfert dépassé : sauvegarde faite mais alerte (code 70)" "70 1" "$R $(pings /quotidien/70)"
R="$(sauv "$(date -u -d "$J +1 day" +%Y-%m-%d)T02:17:00Z")"
cas "reprise normale après les échecs, rotation maintenue" "0 21" "$R $(nb_distants quotidiennes)"

etape "Cas d'échec de la restauration (fichiers corrompus, mauvaise clé)"
DERN="$(dx ls /stockage-simule/stackmonsters/quotidiennes | sed -n 's/\.sha256$//p' | tail -1)"
F="/stockage-simule/stackmonsters/quotidiennes/$DERN"
dx sh -c "mkdir -p /orig && cp $F.* /orig/"
dx sh -c "printf '\377\377\377\377' | dd of=$F.dump.age bs=1 seek=2000 conv=notrunc 2>/dev/null"
R="$(restau "$CLE" --test)"; cas "octets altérés après l'envoi : refus avant déchiffrement (sha256), code 31" 31 "$R"
dx sh -c "cd $(dirname "$F") && sed -i \"s/^[0-9a-f]\{64\}  $DERN.dump.age\$/\$(sha256sum $DERN.dump.age)/\" $DERN.sha256"
R="$(restau "$CLE" --test)"; cas "fichier chiffré corrompu, manifeste recalculé : l'authentification age échoue, code 32" 32 "$R"
dx sh -c "cp /orig/* $(dirname "$F")/"
dx sh -c "age -d -i /cle-test/cle.txt $F.dump.age | head -c 100000 > /tmp/tronque.dump && age -r $AGE_PUB -o $F.dump.age /tmp/tronque.dump && rm /tmp/tronque.dump && cd $(dirname "$F") && sed -i \"s/^[0-9a-f]\{64\}  $DERN.dump.age\$/\$(sha256sum $DERN.dump.age)/\" $DERN.sha256"
R="$(restau "$CLE" --test)"; cas "sauvegarde tronquée puis rechiffrée : contenu différent de l'original, code 33" 33 "$R"
dx sh -c "cp /orig/* $(dirname "$F")/"
AUTRE="$(dx sh -c 'age-keygen 2>/dev/null | grep ^AGE-SECRET')"
R="$(restau "$AUTRE" --test)"; cas "mauvaise clé : code 32" 32 "$R"
R="$(restau "age1nimportequoi" --test)"; cas "clé publique collée à la place de la clé secrète : code 32" 32 "$R"
R="$(restau "$CLE" --test)"; cas "fichiers d'origine remis : restauration de nouveau réussie" 0 "$R"
cas "échecs de restauration signalés au ping « test mensuel »" 5 "$(dx sh -c "grep -cE '^POST /mensuel/[0-9]+ ' /hc/pings.log")"
cas "aucun fichier en clair ni base temporaire laissés" 0 "$(dx sh -c 'find /var/lib/sm-sauvegarde -name "restauration.*" | wc -l')"

etape "Désinstallation"
dx bash /depot/scripts/sauvegarde/desinstaller.sh --tout > "$TMPD/desinst.log" 2>&1 && R=0 || R=$?
cas "desinstaller.sh --tout (timer, scripts, secrets, copies, utilisateur)" "0 absent absent absent absent absent" \
  "$R $(dx sh -c 'systemctl cat sm-sauvegarde.timer >/dev/null 2>&1 && echo présent || echo absent; for p in /opt/sm-sauvegarde /etc/sm-sauvegarde /var/lib/sm-sauvegarde; do [ -e $p ] && echo présent || echo absent; done; id sm-sauvegarde >/dev/null 2>&1 && echo présent || echo absent' | tr '\n' ' ' | sed 's/ $//')"

etape "Unités systemd (sur l'hôte, sans les installer)"
mkdir -p "$TMPD/unites"; cp scripts/sauvegarde/sm-sauvegarde.service scripts/sauvegarde/sm-sauvegarde.timer "$TMPD/unites/"
sed -i "s#/opt/sm-sauvegarde/sauvegarde.sh#$RACINE/scripts/sauvegarde/sauvegarde.sh#; s/^User=.*/User=$(id -un)/; s/^Group=.*/Group=$(id -gn)/" "$TMPD/unites/sm-sauvegarde.service"
V="$(systemd-analyze verify "$TMPD/unites/sm-sauvegarde.service" "$TMPD/unites/sm-sauvegarde.timer" 2>&1 | grep -F "$TMPD/unites" || true)"
cas "systemd-analyze verify (service et timer)" "" "$V"
cas "calendrier du timer" "*-*-* 02:00:00 UTC" "$(systemd-analyze calendar '*-*-* 02:00:00 UTC' | sed -n 's/.*Normalized form: //p')"

etape "Bilan : $OK contrôles OK, $KO KO"
printf '%s' "$RESUME" > "${SM_BILAN:-/dev/null}"
[ "$KO" = 0 ]
