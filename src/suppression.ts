// Suppression du compte par le membre (#3) : effacement définitif 30 jours après la demande, annulable d'ici là
// en se reconnectant. La date qui fait foi est celle du serveur (suppression_prevue_le).

/** Délai de grâce, identique à DELAI_SUPPRESSION_JOURS dans api/index.py. */
export const DELAI_SUPPRESSION_JOURS = 30

/** Réponse 403 du serveur pour toute autre action d'un compte en attente de suppression. */
export const SUPPRESSION_PROGRAMMEE = 'suppression du compte programmée'

/** Date au format JJ/MM/AAAA, en heure de Paris. */
export function dateCourte(date: Date): string {
  return date.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Paris' })
}

/** Date annoncée avant la demande : aujourd'hui + 30 jours. */
export function dateSuppressionSiDemandee(maintenant: Date = new Date()): string {
  return dateCourte(new Date(maintenant.getTime() + DELAI_SUPPRESSION_JOURS * 86_400_000))
}

/** Date renvoyée par le serveur (ISO 8601), au format JJ/MM/AAAA. */
export function dateSuppression(iso: string): string {
  return dateCourte(new Date(iso))
}
