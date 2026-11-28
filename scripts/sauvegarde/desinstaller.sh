#!/usr/bin/env bash
# Annule l'installation de la sauvegarde (SM-017). À lancer par Eleazar, avec sudo :
#   sudo bash scripts/sauvegarde/desinstaller.sh          arrête le timer, retire les unités, les scripts et les
#                                                         secrets (effacés avec shred) ; garde /var/lib/sm-sauvegarde
#   sudo bash scripts/sauvegarde/desinstaller.sh --tout   supprime aussi les copies locales chiffrées, le journal et
#                                                         l'utilisateur sm-sauvegarde
# Ne touche ni à Neon, ni à Backblaze, ni à Healthchecks : ces étapes sont manuelles (voir la fiche).
set -Eeuo pipefail
TOUT=0 SYSTEMD=1
for a in "$@"; do case "$a" in --tout) TOUT=1 ;; --sans-systemd) SYSTEMD=0 ;; *) echo "Option inconnue : $a" >&2; exit 2 ;; esac; done
[ "$(id -u)" = 0 ] || { echo "À lancer avec sudo." >&2; exit 2; }
if [ -t 0 ]; then read -r -p "Désinstaller la sauvegarde StackMonsters$([ $TOUT = 1 ] && echo ' ET ses copies locales') ? Tapez OUI : " r; [ "$r" = OUI ] || exit 1; fi
if [ "$SYSTEMD" = 1 ]; then
  systemctl disable --now sm-sauvegarde.timer 2>/dev/null || true
  systemctl stop sm-sauvegarde.service 2>/dev/null || true
  rm -f /etc/systemd/system/sm-sauvegarde.service /etc/systemd/system/sm-sauvegarde.timer
  systemctl daemon-reload
  echo "Timer et service retirés."
fi
if [ -d /etc/sm-sauvegarde ]; then find /etc/sm-sauvegarde -type f -exec shred -u {} +; rm -rf /etc/sm-sauvegarde; echo "Secrets effacés."; fi
rm -rf /opt/sm-sauvegarde && echo "Scripts retirés."
if [ "$TOUT" = 1 ]; then
  rm -rf /var/lib/sm-sauvegarde
  id sm-sauvegarde >/dev/null 2>&1 && userdel sm-sauvegarde
  getent group sm-sauvegarde >/dev/null && groupdel sm-sauvegarde 2>/dev/null || true
  echo "Copies locales, journal et utilisateur sm-sauvegarde supprimés."
fi
echo "Désinstallation terminée."
