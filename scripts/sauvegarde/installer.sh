#!/usr/bin/env bash
# Installation de la sauvegarde quotidienne chiffrée (SM-017). À lancer par ELEAZAR, avec sudo, depuis le dépôt :
#   sudo bash scripts/sauvegarde/installer.sh                 installation complète (questions, secrets, timer)
#   sudo bash scripts/sauvegarde/installer.sh --mettre-a-jour recopie les scripts et les unités, garde les réglages
# Options de test : --sans-systemd (aucun timer), --sans-verification (aucun accès réseau).
#
# Ce que fait le script :
#   - crée l'utilisateur système sm-sauvegarde (sans mot de passe ni shell, dossier /var/lib/sm-sauvegarde en 700) ;
#   - copie les scripts dans /opt/sm-sauvegarde (propriété de root, NON modifiables par les agents) ;
#   - pose les secrets dans /etc/sm-sauvegarde, propriété de sm-sauvegarde, droits 600 : les agents, qui tournent
#     sous l'utilisateur d'Eleazar, ne peuvent pas les lire (voir la réserve « groupe docker » dans la fiche) ;
#   - vérifie la connexion en lecture seule et l'accès au bucket, puis active le timer quotidien.
# Les secrets sont saisis sans écho et ne passent jamais sur une ligne de commande ni dans un journal.
set -Eeuo pipefail
umask 077
DEPOT="$(cd "$(dirname "$(readlink -f "$0")")/../.." && pwd)"
SRC="$DEPOT/scripts/sauvegarde"
OPT=/opt/sm-sauvegarde ETC=/etc/sm-sauvegarde VAR=/var/lib/sm-sauvegarde U=sm-sauvegarde
SYSTEMD=1 VERIFIER=1 MAJ=0
for a in "$@"; do
  case "$a" in
    --sans-systemd) SYSTEMD=0 ;; --sans-verification) VERIFIER=0 ;; --mettre-a-jour) MAJ=1 ;;
    *) echo "Option inconnue : $a" >&2; exit 2 ;;
  esac
done
[ "$(id -u)" = 0 ] || { echo "À lancer avec sudo : sudo bash $0" >&2; exit 2; }
ok() { printf '  [OK] %s\n' "$*"; }
ko() { printf '  [À CORRIGER] %s\n' "$*"; A_CORRIGER=1; }
A_CORRIGER=0

echo "== 1. Outils"
MANQUE=""
for t in age age-keygen rclone pg_dump pg_restore psql curl shred flock; do command -v "$t" >/dev/null || MANQUE="$MANQUE $t"; done
ls /usr/lib/postgresql/*/bin/initdb >/dev/null 2>&1 || MANQUE="$MANQUE initdb(postgresql-18)"
if [ -n "$MANQUE" ]; then
  echo "Outils absents :$MANQUE"
  echo "Installez-les puis relancez : sudo apt install age rclone postgresql-client-18 postgresql-18 curl"
  exit 1
fi
ok "age $(age --version), rclone $(rclone version 2>/dev/null | head -1 | awk '{print $2}'), pg_dump $(pg_dump --version | awk '{print $3}')"

echo "== 2. Utilisateur système $U"
if id "$U" >/dev/null 2>&1; then ok "existe déjà"; else
  useradd --system --user-group --home-dir "$VAR" --create-home --shell /usr/sbin/nologin "$U"; ok "créé"
fi
install -d -m 700 -o "$U" -g "$U" "$VAR"

echo "== 3. Scripts dans $OPT (propriété de root)"
install -d -m 755 -o root -g root "$OPT"
install -m 755 -o root -g root "$SRC/sauvegarde.sh" "$SRC/restaurer.sh" "$OPT/"
install -m 644 -o root -g root "$SRC/commun.sh" "$OPT/"
install -m 644 -o root -g root "$DEPOT/scripts/restauration/verifier.sql" "$OPT/verifier.sql"
ok "$(cd "$DEPOT" && git -c safe.directory="$DEPOT" rev-parse --short HEAD 2>/dev/null || echo 'version inconnue') installée"

if [ "$MAJ" = 0 ] || [ ! -f "$ETC/sauvegarde.conf" ]; then
  if [ -f "$ETC/sauvegarde.conf" ]; then
    echo "Une configuration existe déjà dans $ETC. Pour la remplacer : sudo bash $SRC/desinstaller.sh, puis relancez." >&2
    echo "Pour seulement mettre à jour les scripts : sudo bash $0 --mettre-a-jour" >&2
    exit 1
  fi
  echo "== 4. Réglages (les saisies marquées « masquée » ne s'affichent pas)"
  demander() {  # variable invite [défaut] [masque]
    local v=""
    if [ -t 0 ]; then
      if [ "${4:-}" = masque ]; then read -r -s -p "  $2 (saisie masquée) : " v; echo; else read -r -p "  $2${3:+ [$3]} : " v; fi
    else read -r v || true; fi
    printf -v "$1" '%s' "${v:-${3:-}}"
  }
  demander HOTE "Hôte Neon de la production, SANS « -pooler » (ep-….neon.tech)"
  demander BASE "Nom de la base" neondb
  demander ROLE "Rôle en lecture seule" sm_sauvegarde
  demander MDP "Mot de passe de ce rôle" "" masque
  demander B2_ID "Backblaze : keyID de la clé d'application"
  demander B2_CLE "Backblaze : applicationKey" "" masque
  demander BUCKET "Backblaze : nom du bucket"
  demander AGE_PUB "Votre clé PUBLIQUE age (commence par age1)"
  demander PING "Healthchecks : URL de ping « sauvegarde quotidienne » (https://hc-ping.com/…)"
  demander PING_TEST "Healthchecks : URL de ping « test mensuel » (facultatif)"

  ERR=""
  [[ "$HOTE" =~ ^[A-Za-z0-9.-]+$ ]] || ERR="$ERR hôte illisible ;"
  [[ "$HOTE" != *-pooler* ]] || ERR="$ERR l'hôte contient « -pooler » : prenez l'hôte direct ;"
  [[ "$BASE" =~ ^[A-Za-z0-9_-]+$ ]] || ERR="$ERR nom de base illisible ;"
  [[ "$ROLE" =~ ^[a-z0-9_]+$ ]] || ERR="$ERR rôle illisible ;"
  [ "${#MDP}" -ge 16 ] || ERR="$ERR mot de passe trop court (16 caractères au moins) ;"
  [[ "$AGE_PUB" =~ ^age1[0-9a-z]{58}$ ]] || ERR="$ERR clé publique age invalide (ce n'est pas la clé SECRÈTE qu'il faut ici) ;"
  [[ "${SM_TEST_STOCKAGE_LOCAL:-}" != "" || "$BUCKET" =~ ^[A-Za-z0-9-]{6,50}$ ]] || ERR="$ERR nom de bucket illisible ;"
  [ -z "$PING" ] || [[ "$PING" =~ ^https?://[A-Za-z0-9.:/_-]+$ ]] || ERR="$ERR URL de ping illisible ;"
  [ -z "$PING_TEST" ] || [[ "$PING_TEST" =~ ^https?://[A-Za-z0-9.:/_-]+$ ]] || ERR="$ERR URL du test mensuel illisible ;"
  [ -z "$ERR" ] || { echo "Saisie refusée :$ERR rien n'a été écrit dans $ETC." >&2; exit 1; }

  echo "== 5. Secrets dans $ETC (propriété de $U, droits 600)"
  install -d -m 750 -o root -g "$U" "$ETC"
  ecrire() { install -m 600 -o "$U" -g "$U" /dev/null "$1"; cat > "$1"; }
  printf '[stackmonsters-prod-lecture]\nhost=%s\nport=%s\ndbname=%s\nuser=%s\nsslmode=%s\n%s' "$HOTE" "${SM_PG_PORT:-5432}" "$BASE" "$ROLE" \
    "${SM_PG_SSLMODE:-verify-full}" "$([ "${SM_PG_SSLMODE:-verify-full}" = verify-full ] && printf 'sslrootcert=system\nchannel_binding=require\n')" \
    | ecrire "$ETC/pg_service.conf"
  printf '%s:%s:%s:%s:%s\n' "$HOTE" "${SM_PG_PORT:-5432}" "$BASE" "$ROLE" "$(sed 's/[\\:]/\\&/g' <<< "$MDP")" | ecrire "$ETC/pgpass"
  if [ -n "${SM_TEST_STOCKAGE_LOCAL:-}" ]; then
    printf '[b2]\ntype = local\n' | ecrire "$ETC/rclone.conf"; DEST="b2:$SM_TEST_STOCKAGE_LOCAL"
  else
    printf '[b2]\ntype = b2\naccount = %s\nkey = %s\nhard_delete = false\n' "$B2_ID" "$B2_CLE" | ecrire "$ETC/rclone.conf"
    DEST="b2:$BUCKET/stackmonsters"
  fi
  printf '%s\n' "$AGE_PUB" | ecrire "$ETC/destinataire.age"
  {
    echo "# Réglages de la sauvegarde StackMonsters (installer.sh, $(date -u +%F)). Les secrets sont dans pgpass et rclone.conf."
    printf 'SM_PG_SERVICE=%q\nSM_DESTINATION=%q\nSM_PING_URL=%q\nSM_PING_URL_TEST=%q\n' stackmonsters-prod-lecture "$DEST" "$PING" "$PING_TEST"
  } | ecrire "$ETC/sauvegarde.conf"
  unset MDP B2_CLE
  ok "$(ls "$ETC" | tr '\n' ' ')"
  [ -n "$PING" ] || ko "aucune URL Healthchecks : un échec ne déclenchera AUCUNE alerte"
fi

if [ "$VERIFIER" = 1 ]; then
  echo "== 6. Vérifications (sous l'utilisateur $U)"
  comme() { runuser -u "$U" -- env PGSERVICEFILE="$ETC/pg_service.conf" PGPASSFILE="$ETC/pgpass" RCLONE_CONFIG="$ETC/rclone.conf" PGCONNECT_TIMEOUT=30 "$@"; }
  if R="$(comme psql "service=stackmonsters-prod-lecture" -X -q -tA -c "SELECT current_user || ' / Postgres ' || current_setting('server_version') || ' / ' || pg_size_pretty(pg_database_size(current_database()))" 2>&1)"; then
    ok "connexion : $R"
  else ko "connexion à la base impossible : $(head -c 300 <<< "$R")"; fi
  . "$ETC/sauvegarde.conf"
  if R="$(comme rclone lsf --max-depth 1 "$SM_DESTINATION/" 2>&1)" || R="$(comme rclone mkdir "$SM_DESTINATION" 2>&1)"; then ok "accès au stockage $SM_DESTINATION"
  else ko "accès au stockage impossible : $(head -c 300 <<< "$R")"; fi
  if [ -n "${SM_PING_URL:-}" ] && curl -fsS -m 15 -o /dev/null "$SM_PING_URL/log" --data-raw "installation"; then ok "Healthchecks joignable"
  elif [ -n "${SM_PING_URL:-}" ]; then ko "Healthchecks injoignable"; fi
fi

if [ "$SYSTEMD" = 1 ]; then
  echo "== 7. Timer quotidien"
  install -m 644 -o root -g root "$SRC/sm-sauvegarde.service" "$SRC/sm-sauvegarde.timer" /etc/systemd/system/
  systemctl daemon-reload
  systemctl enable --now sm-sauvegarde.timer >/dev/null
  ok "prochaine sauvegarde : $(systemctl list-timers sm-sauvegarde.timer --no-pager | sed -n 2p | awk '{print $1, $2, $3, $4}')"
fi
echo
if [ "$A_CORRIGER" = 0 ]; then echo "Installation terminée."; else echo "Installation terminée, avec des points À CORRIGER ci-dessus."; fi
exit "$A_CORRIGER"
