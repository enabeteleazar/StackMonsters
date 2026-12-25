import { useState, type KeyboardEvent } from 'react'
import type { FicheWiki } from '../types'

/**
 * Fiches du Wiki proposées pendant la saisie du nom d'une nouvelle fiche (SM-041) : une liste collée sous le champ,
 * sans titre ni texte, comme une autocomplétion. Motif ARIA « combobox » : le champ garde le focus, les flèches
 * parcourent les propositions, Entrée choisit la proposition active, Échap referme la liste jusqu'à la prochaine
 * frappe. Toucher une proposition la choisit.
 */
export function useSuggestionsNom(
  id: string,
  valeur: string,
  suggestions: FicheWiki[],
  surChoisir: (fiche: FicheWiki) => void,
  choisissable: (fiche: FicheWiki) => boolean = () => true,
) {
  const [actif, setActif] = useState({ cle: '', index: -1 })
  // Échap : la liste reste fermée tant que la saisie n'a pas changé.
  const [fermeePour, setFermeePour] = useState<string | null>(null)
  const [champActif, setChampActif] = useState(false)
  // La liste n'est visible que tant que le champ de saisie est actif.
  const ouverte = champActif && suggestions.length > 0 && fermeePour !== valeur
  // Proposition active oubliée dès que la liste change (nouvelle frappe).
  const cle = `${valeur}|${suggestions.map((f) => f.ean).join('|')}`
  const index = actif.cle === cle ? actif.index : -1

  const champ = {
    role: 'combobox' as const,
    'aria-autocomplete': 'list' as const,
    'aria-expanded': ouverte,
    'aria-controls': id,
    onFocus: () => setChampActif(true),
    onBlur: () => setChampActif(false),
    'aria-activedescendant': ouverte && index >= 0 ? `${id}-${index}` : undefined,
    onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => {
      if (!ouverte) return
      const n = suggestions.length
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const pas = e.key === 'ArrowDown' ? 1 : -1
        setActif({ cle, index: index < 0 ? (pas > 0 ? 0 : n - 1) : (index + pas + n) % n })
      } else if (e.key === 'Enter' && index >= 0) {
        // Entrée sur une proposition active la choisit au lieu d'envoyer le formulaire.
        e.preventDefault()
        const fiche = suggestions[index]
        if (choisissable(fiche)) surChoisir(fiche)
      } else if (e.key === 'Escape') {
        e.preventDefault()
        setFermeePour(valeur)
      }
    },
  }

  return { champ, liste: { id, ouverte, index, suggestions, surChoisir, choisissable } }
}

export function SuggestionsNom({
  liste,
  detail,
  informative = false,
}: {
  liste: ReturnType<typeof useSuggestionsNom>['liste']
  /** Précision affichée sous le nom (volume, « sans code-barres », « déjà ajoutée »…). */
  detail: (fiche: FicheWiki) => string
  /** Propositions données pour information (« Proposer une canette ») : pas d'effet de survol ni de curseur main. */
  informative?: boolean
}) {
  const { id, ouverte, index, suggestions, surChoisir, choisissable } = liste
  if (!ouverte) return null
  return (
    <ul id={id} className={informative ? 'suggestions-nom informative' : 'suggestions-nom'} role="listbox" aria-label="Fiches du Wiki correspondantes">
      {suggestions.map((fiche, i) => {
        const possible = choisissable(fiche)
        const precision = detail(fiche)
        return (
          <li
            key={fiche.ean}
            id={`${id}-${i}`}
            role="option"
            aria-selected={i === index}
            aria-disabled={!possible || undefined}
            className={i === index ? 'active' : undefined}
            // Le champ garde le focus (clavier mobile ouvert) : seul le clic choisit.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => possible && surChoisir(fiche)}
          >
            <b>{fiche.nom}</b>
            {precision && <small>{precision}</small>}
          </li>
        )
      })}
    </ul>
  )
}
