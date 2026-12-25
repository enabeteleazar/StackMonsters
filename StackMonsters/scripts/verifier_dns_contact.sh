#!/usr/bin/env bash
# Vérifie, en lecture seule, les DNS nécessaires pour répondre depuis contact@stackmonsters.fr
# (Gmail « Envoyer des e-mails en tant que » + SMTP Resend, ticket #25).
#
#   scripts/verifier_dns_contact.sh
#
# Interroge le DNS public par DNS-over-HTTPS (Cloudflare, puis Google en secours) avec curl.
# Ne modifie rien, n'utilise aucune clé, n'envoie aucun e-mail.
#
# Valeurs attendues par défaut = celles de send.mail.stackmonsters.fr (région Resend eu-west-1).
# Si Resend affiche d'autres valeurs à l'étape 1 de la fiche, ce sont elles qui font foi :
#   ATTENDU_MX_SEND="feedback-smtp.eu-west-1.amazonses.com" \
#   ATTENDU_SPF_SEND="v=spf1 include:amazonses.com ~all" \
#   ATTENDU_DKIM="p=MIGf..."   (facultatif : valeur DKIM complète affichée par Resend)
#   scripts/verifier_dns_contact.sh
#
# Code de sortie : 0 tout est en place, 1 au moins un enregistrement manque ou diffère, 2 DNS injoignable.

set -Euo pipefail

DOMAINE="stackmonsters.fr"
ATTENDU_MX_SEND="${ATTENDU_MX_SEND:-feedback-smtp.eu-west-1.amazonses.com}"
ATTENDU_PRIO_SEND="${ATTENDU_PRIO_SEND:-10}"
ATTENDU_SPF_SEND="${ATTENDU_SPF_SEND:-v=spf1 include:amazonses.com ~all}"
ATTENDU_DKIM="${ATTENDU_DKIM:-}"
MX_RECEPTION="receive-euw1.forge.rmta.net"

command -v curl >/dev/null || { echo "curl est requis." >&2; exit 2; }
command -v python3 >/dev/null || { echo "python3 est requis." >&2; exit 2; }

ECHECS=0
ALERTES=0

# doh NOM TYPE : une ligne par réponse du type demandé (guillemets TXT retirés et morceaux recollés).
doh() {
  local nom="$1" type="$2" url json
  for url in "https://cloudflare-dns.com/dns-query" "https://dns.google/resolve"; do
    if json=$(curl -fsS --max-time 10 -H 'accept: application/dns-json' \
        "${url}?name=${nom}&type=${type}" 2>/dev/null); then
      printf '%s' "$json" | python3 -I -c '
import json, sys
codes = {"MX": 15, "TXT": 16}
d = json.load(sys.stdin)
if d.get("Status") not in (0, 3):
    sys.exit(3)
for r in d.get("Answer", []):
    if r.get("type") != codes[sys.argv[1]]:
        continue
    v = r["data"]
    if sys.argv[1] == "TXT":
        v = "".join(p for p in v.split("\"") [1::2]) if v.startswith("\"") else v
    print(v.rstrip("."))
' "$type" && return 0
    fi
  done
  echo "DNS injoignable pour ${nom} ${type}." >&2
  exit 2
}

ok()        { printf '  [OK]        %s\n' "$*"; }
manquant()  { printf '  [MANQUANT]  %s\n' "$*"; ECHECS=$((ECHECS + 1)); }
different() { printf '  [DIFFÉRENT] %s\n' "$*"; ECHECS=$((ECHECS + 1)); }
alerte()    { printf '  [ATTENTION] %s\n' "$*"; ALERTES=$((ALERTES + 1)); }
info()      { printf '  [INFO]      %s\n' "$*"; }
court()     { local v="$1"; [ "${#v}" -gt 40 ] && printf '%s… (%d caractères)' "${v:0:40}" "${#v}" || printf '%s' "$v"; }

echo "Vérification DNS pour contact@${DOMAINE} — $(date -u '+%Y-%m-%d %H:%M UTC')"

echo
echo "1. Existant à préserver (réception)"
mx_racine=$(doh "$DOMAINE" MX)
if grep -qx "9 ${MX_RECEPTION}" <<<"$mx_racine"; then
  ok "MX @ → 9 ${MX_RECEPTION}"
else
  different "MX @ : attendu « 9 ${MX_RECEPTION} », trouvé « ${mx_racine:-aucun} » (réception des e-mails clients)"
fi
autres_mx=$(grep -vx "9 ${MX_RECEPTION}" <<<"$mx_racine" || true)
[ -n "$autres_mx" ] && alerte "MX @ supplémentaire(s) : ${autres_mx//$'\n'/, }"

mx_mail=$(doh "mail.${DOMAINE}" MX)
[ -n "$mx_mail" ] && ok "MX mail → ${mx_mail//$'\n'/, }" || alerte "MX mail absent (ancienne adresse contact@mail.${DOMAINE})"

echo
echo "2. Signature DKIM (resend._domainkey)"
dkim=$(doh "resend._domainkey.${DOMAINE}" TXT)
nb_dkim=$(grep -c . <<<"$dkim" || true)
if [ "$nb_dkim" -eq 0 ]; then
  manquant "TXT resend._domainkey"
elif [ "$nb_dkim" -gt 1 ]; then
  different "TXT resend._domainkey : ${nb_dkim} valeurs, une seule attendue"
elif [ -n "$ATTENDU_DKIM" ] && [ "$dkim" != "$ATTENDU_DKIM" ]; then
  different "TXT resend._domainkey ne correspond pas à la valeur fournie (trouvé : $(court "$dkim"))"
elif [[ "$dkim" == p=* ]]; then
  ok "TXT resend._domainkey présent : $(court "$dkim")"
  [ -z "$ATTENDU_DKIM" ] && info "comparer avec la valeur DKIM affichée par Resend (ATTENDU_DKIM=…)"
else
  different "TXT resend._domainkey inattendu : $(court "$dkim")"
fi

echo
echo "3. Envoi : sous-domaine send (à ajouter)"
mx_send=$(doh "send.${DOMAINE}" MX)
if [ -z "$mx_send" ]; then
  manquant "MX send → ${ATTENDU_PRIO_SEND} ${ATTENDU_MX_SEND}"
elif grep -qx "${ATTENDU_PRIO_SEND} ${ATTENDU_MX_SEND}" <<<"$mx_send" && [ "$(grep -c . <<<"$mx_send")" -eq 1 ]; then
  ok "MX send → ${mx_send}"
else
  different "MX send : attendu « ${ATTENDU_PRIO_SEND} ${ATTENDU_MX_SEND} », trouvé « ${mx_send//$'\n'/, } »"
fi

spf_send=$(doh "send.${DOMAINE}" TXT | grep -i '^v=spf1' || true)
nb_spf_send=$(grep -c . <<<"$spf_send" || true)
if [ "$nb_spf_send" -eq 0 ]; then
  manquant "TXT send → ${ATTENDU_SPF_SEND}"
elif [ "$nb_spf_send" -gt 1 ]; then
  different "TXT send : ${nb_spf_send} SPF, un seul autorisé (sinon spf=permerror)"
elif [ "$spf_send" = "$ATTENDU_SPF_SEND" ]; then
  ok "TXT send → ${spf_send}"
else
  different "TXT send : attendu « ${ATTENDU_SPF_SEND} », trouvé « ${spf_send} »"
fi

echo
echo "4. DMARC (_dmarc, à ajouter)"
dmarc=$(doh "_dmarc.${DOMAINE}" TXT | grep -i '^v=DMARC1' || true)
nb_dmarc=$(grep -c . <<<"$dmarc" || true)
if [ "$nb_dmarc" -eq 0 ]; then
  manquant "TXT _dmarc → v=DMARC1; p=none"
elif [ "$nb_dmarc" -gt 1 ]; then
  different "TXT _dmarc : ${nb_dmarc} enregistrements DMARC, un seul autorisé"
elif grep -Eqi '(^|;)[[:space:]]*p=none[[:space:]]*(;|$)' <<<"$dmarc"; then
  ok "TXT _dmarc → ${dmarc}"
else
  alerte "TXT _dmarc présent mais pas en p=none : ${dmarc} (plus strict que prévu, à confirmer)"
fi

echo
echo "5. SPF de la racine (@) : rien à ajouter, au plus un seul"
spf_racine=$(doh "$DOMAINE" TXT | grep -i '^v=spf1' || true)
nb_spf_racine=$(grep -c . <<<"$spf_racine" || true)
if [ "$nb_spf_racine" -eq 0 ]; then
  ok "aucun SPF sur @ (normal : Resend utilise send.${DOMAINE})"
elif [ "$nb_spf_racine" -eq 1 ]; then
  ok "un seul SPF sur @ : ${spf_racine}"
else
  different "${nb_spf_racine} SPF sur @ : il ne doit y en avoir qu'un (fusionner en un seul enregistrement)"
fi

echo
echo "Comparaison : mail.${DOMAINE} (envoi déjà actif)"
info "MX send.mail → $(doh "send.mail.${DOMAINE}" MX | paste -sd ',' -)"
info "TXT send.mail → $(doh "send.mail.${DOMAINE}" TXT | paste -sd ',' -)"
info "TXT resend._domainkey.mail → $(court "$(doh "resend._domainkey.mail.${DOMAINE}" TXT)")"

echo
if [ "$ECHECS" -eq 0 ]; then
  echo "Résultat : DNS prêts pour l'envoi depuis contact@${DOMAINE} (${ALERTES} point(s) d'attention)."
  echo "Reste à valider par un e-mail de test : spf=pass, dkim=pass, dmarc=pass."
  exit 0
fi
echo "Résultat : ${ECHECS} enregistrement(s) manquant(s) ou différent(s), ${ALERTES} point(s) d'attention."
echo "Après un ajout chez IONOS, compter jusqu'à 1 h (parfois plus) avant de relancer."
exit 1
