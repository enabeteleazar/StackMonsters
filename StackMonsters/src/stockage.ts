// Accès au stockage du navigateur sans exception : localStorage et sessionStorage peuvent lever une erreur
// (navigation privée de Safari, stockage bloqué ou plein). Chaque appelant décide de la valeur de repli.

type Zone = 'local' | 'session'

const zone = (z: Zone): Storage => (z === 'session' ? sessionStorage : localStorage)

/** Valeur enregistrée, ou null si elle est absente ou si le stockage est indisponible. */
export function lire(cle: string, z: Zone = 'local'): string | null {
  try {
    return zone(z).getItem(cle)
  } catch {
    return null
  }
}

/** Enregistre la valeur ; false si le stockage est indisponible (elle vaut alors pour cette page seulement). */
export function ecrire(cle: string, valeur: string, z: Zone = 'local'): boolean {
  try {
    zone(z).setItem(cle, valeur)
    return true
  } catch {
    return false
  }
}

/** Efface la clé ; sans effet si le stockage est indisponible. */
export function effacer(cle: string, z: Zone = 'local'): void {
  try {
    zone(z).removeItem(cle)
  } catch {
    /* rien à effacer */
  }
}
