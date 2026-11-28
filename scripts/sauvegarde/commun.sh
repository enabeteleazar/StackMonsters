# Fonctions communes à sauvegarde.sh et restaurer.sh (SM-017, issues #16 et #42). Fichier sourcé, pas exécuté.
#
# Emplacements (installés par installer.sh, modifiables par l'environnement pour les tests) :
#   /etc/sm-sauvegarde/sauvegarde.conf   réglages propres à l'installation (service, destination, URL d'alerte)
#   /etc/sm-sauvegarde/pg_service.conf   connexion en lecture seule (sans mot de passe)
#   /etc/sm-sauvegarde/pgpass            mot de passe du rôle en lecture seule
#   /etc/sm-sauvegarde/rclone.conf       clé d'application Backblaze B2 (« remote » nommé b2)
#   /etc/sm-sauvegarde/destinataire.age  clé PUBLIQUE age d'Eleazar (la clé secrète n'est jamais sur le serveur)
# Les fichiers secrets appartiennent à l'utilisateur système sm-sauvegarde, droits 600.

SM_CONF="${SM_CONF:-/etc/sm-sauvegarde/sauvegarde.conf}"
SM_ETC="$(dirname "$SM_CONF")"
SM_ETAT="${SM_ETAT:-/var/lib/sm-sauvegarde}"
SM_UTILISATEUR="${SM_UTILISATEUR:-sm-sauvegarde}"

log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; [ -n "${SM_LOG_RUN:-}" ] && printf '%s %s\n' "$(date -u +%H:%M:%S)" "$*" >> "$SM_LOG_RUN"; return 0; }

charger_conf() {
  if [ ! -r "$SM_CONF" ]; then log "ERREUR configuration illisible : $SM_CONF"; return 1; fi
  # shellcheck source=/dev/null
  . "$SM_CONF"
  # Valeurs de l'installation (sauvegarde.conf) ; les réglages ci-dessous ont des défauts surchargeables.
  : "${SM_PG_SERVICE:=stackmonsters-prod-lecture}"
  : "${SM_DESTINATION:?SM_DESTINATION absente de $SM_CONF}"
  : "${SM_DESTINATAIRE_AGE:=$SM_ETC/destinataire.age}"
  : "${SM_PING_URL:=}"
  : "${SM_PING_URL_TEST:=}"
  : "${SM_GARDER_QUOTIDIENNES:=7}"
  : "${SM_GARDER_HEBDOMADAIRES:=4}"
  : "${SM_COPIES_LOCALES:=2}"
  # Neon Free : 1 Go de stockage et 5 Go de transfert sortant par mois et par projet, application comprise.
  # Au-delà, Neon SUSPEND la base jusqu'au mois suivant : la sauvegarde ne doit jamais le provoquer.
  : "${SM_TAILLE_BASE_MAX_MO:=100}"        # refus avant le pg_dump si la base dépasse cette taille (30 × 100 Mo = 3 Go/mois)
  : "${SM_TRANSFERT_ALERTE_MO:=60}"        # alerte (code 70) au-delà : 30 × 60 Mo = 1,8 Go/mois, plus de 1/3 du quota
  : "${SM_ESSAIS_CONNEXION:=3}"            # la base Neon met quelques secondes à se réveiller
  : "${SM_PAUSE_ESSAI:=20}"
  export PGSERVICEFILE="${PGSERVICEFILE:-$SM_ETC/pg_service.conf}"
  export PGPASSFILE="${PGPASSFILE:-$SM_ETC/pgpass}"
  export RCLONE_CONFIG="${RCLONE_CONFIG:-$SM_ETC/rclone.conf}"
  export PGCONNECT_TIMEOUT="${PGCONNECT_TIMEOUT:-30}"
  export PGAPPNAME="sm-sauvegarde"
  SM_VERIFIER_SQL="${SM_VERIFIER_SQL:-$(dirname "${BASH_SOURCE[0]}")/verifier.sql}"
}

# Alerte : Healthchecks.io (« dead man's switch »). Sans ping de succès dans le délai, Healthchecks envoie un
# e-mail, y compris si le serveur est éteint. Un ping impossible ne fait jamais échouer la sauvegarde.
ping_hc() {  # url suffixe corps
  local url="$1" suffixe="$2" corps="${3:-}"
  [ -n "$url" ] || return 0
  printf '%s' "$corps" | tail -c 90000 | curl -fsS -m 15 --retry 3 -o /dev/null --data-binary @- \
    "$url$suffixe${SM_RID:+?rid=$SM_RID}" 2>/dev/null || log "AVERTISSEMENT alerte injoignable ($suffixe)"
}

rc() { rclone --retries 3 --low-level-retries 10 --stats 0 -q "$@"; }

# Groupes complets d'un dossier distant : une sauvegarde n'est complète que si son manifeste (.sha256), envoyé en
# dernier, est présent.
groupes_complets() {  # dossier
  rc lsf --files-only "$SM_DESTINATION/$1/" 2>/dev/null \
    | sed -n 's/^\(stackmonsters-[0-9]\{8\}T[0-9]\{4\}Z\)\.sha256$/\1/p' | sort
}

# sha1 distant d'un fichier, ou sa taille préfixée de « taille: » si le stockage ne donne pas de sha1.
empreinte_distante() {  # dossier fichier
  local ligne h="" s="" p=""
  ligne="$(rc lsf --files-only --format hsp --hash SHA1 --separator ';' "$SM_DESTINATION/$1/" --include "$2" 2>/dev/null | head -1)"
  IFS=';' read -r h s p <<< "$ligne" || true
  if [ "${#h}" = 40 ]; then echo "$h"; else echo "taille:${s:-?}"; fi
}

# Écrit les fichiers de travail en clair seulement dans un dossier 700 et les efface aussitôt.
effacer() { local f; for f in "$@"; do [ -e "$f" ] && { shred -u "$f" 2>/dev/null || rm -f "$f"; }; done; return 0; }
