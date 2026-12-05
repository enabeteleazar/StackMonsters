# Nouveautés de StackMonsters

Toutes les évolutions notables de l'application, de la plus récente à la plus ancienne.

---

## 0.7.4 — 5 décembre 2026

Correctif du lecteur de code-barres : les fiches existantes du Wiki sont de nouveau proposées pour tous les codes, directement sous le nom que tu saisis.

### Lecteur de code-barres
- **Fiches existantes proposées pour tous les codes** : quand tu tapes à la main (« Code illisible ? Saisis-le ») un code inconnu qui commence par 20 (étiquette de magasin), les fiches du Wiki au nom proche sont de nouveau proposées. Toucher l'une d'elles affiche sa carte, sans rien ajouter ni créer de doublon ; ce code ne lui est pas rattaché (SM-039).
- **Propositions collées sous le nom** : pendant la saisie du nom d'une nouvelle fiche, dans le formulaire court, le formulaire complet et « Proposer une canette » du Wiki, les fiches du Wiki correspondantes s'affichent dans une liste juste sous le champ, comme une saisie semi-automatique. Les toucher fait la même chose qu'avant ; dans « Proposer une canette », elles restent une simple information (SM-041).
- **Code inhabituel signalé** : si le code scanné ou saisi ne ressemble à aucun code de Monster déjà connu du Wiki, l'appli t'avertit « Ce code ne ressemble pas à une Monster ». Tu peux quand même continuer (SM-040).

## 0.7.3 — 5 décembre 2026

Le lecteur de code-barres n'ajoute plus rien sans ton accord, et l'application est plus rapide, plus légère et plus sûre.

### Lecteur de code-barres
- **Plus d'ajout automatique au scan** : une carte présente la canette, avec « Ajouter » ou « Ignorer ». Si elle est déjà dans ta collection, un badge l'indique avec le nombre d'exemplaires, et « Ajouter quand même » en compte un de plus. Un double appui ou une connexion lente n'ajoute plus rien en trop (SM-035).
- **Formulaire complet sans écrasement** : ajouter une canette déjà arrivée dans ta collection depuis un autre appareil ne remplace plus sa quantité, son état, ses notes ni sa photo ; l'appli te le dit et te propose d'ouvrir ta canette (SM-036).
- Son d'ouverture de canette plus léger (7 Ko au lieu de 53 Ko), même enregistrement.

### Rapidité
- L'application démarre plus vite : les écrans moins utilisés (Confidentialité, Nouveautés, Échanges) ne se chargent qu'à leur ouverture, et restent disponibles hors ligne.
- Recherches par code-barres et doubles des autres membres trouvés plus vite ; les Réglages et les Échanges interrogent moins souvent le serveur.
- Les grandes collections consomment moins de mémoire sur le téléphone (photos gardées en mémoire limitées).

### Fiabilité et sécurité
- Un compte bloqué puis supprimé ne peut plus se réinscrire avec la même adresse e-mail : seule une empreinte chiffrée de l'adresse est conservée, jamais l'adresse elle-même (politique de confidentialité mise à jour).
- Une fiche du Wiki que tu viens de modifier n'est plus remplacée par le résultat d'une recherche plus ancienne.
- Le mode hors ligne est plus robuste : une page d'erreur ne peut plus prendre la place de l'application en cache.
- Un message ne peut plus être envoyé dans un échange qui vient d'être clôturé.
- Wiki mieux protégé : un code-barres ne peut plus être rattaché à une fiche refusée, et le nombre de codes-barres ajoutés par heure est limité.

### Coulisses (sans effet visible)
- **Administration déplacée** : elle quitte l'application pour le tableau de bord du propriétaire ; dans les Réglages, le propriétaire garde un bouton « Administration » qui l'y conduit.
- **Fusion de fiches du Wiki** : deux fiches en double peuvent être réunies en une seule, sans perte pour les collections (exemplaires additionnés, notes et photos gardées), avec un journal et une annulation possible.
- Hébergement et outillage : dépendances figées, mise en cache longue des fichiers de l'application, scripts d'exploitation plus prudents, tests regroupés.

## 0.7.2 — 30 novembre 2026

Cette version regroupe tout le travail de la 0.7.1 (jamais publiée séparément) et les améliorations du lecteur de code-barres.

### Lecteur de code-barres
- **Lampe** : un bouton allume le flash du téléphone pour scanner dans un endroit sombre (#47).
- **Zoom** ×1 / ×2 et **mise au point automatique continue**, pour lire les petits codes et les canettes courbes (#47).
- **Son d'ouverture de canette** à chaque lecture réussie, à la place de l'ancien bip. Il respecte le mode silencieux de l'iPhone et ne coupe pas la musique en cours (#50).
- **Animation de validation « Badge »** : après un court anneau d'attente, l'écran indique clairement le résultat (#51) :
  - coche verte : **nouvelle canette** ajoutée à la collection ;
  - coche orange « ×N » : **double** ajouté ;
  - « ? » gris : **canette inconnue**, à ajouter au Wiki.
- Une vibration est envoyée à la lecture sur les téléphones Android qui l'acceptent. L'iPhone ne permet pas aux sites de vibrer.

### Compte et accueil
- **Page « Nouveautés »** dans les Réglages : l'historique des évolutions de l'application.
- **Message d'accueil** affiché automatiquement aux nouveaux membres après la création de leur compte (#34).
- **Suppression de compte avec un délai de grâce de 30 jours** : le compte peut être réactivé pendant ce délai, puis il est supprimé automatiquement (#3).

### Wiki des canettes
- **Proposer une nouvelle référence** au Wiki : la fiche passe « en vérification » avant d'être publiée (#9).
- La photo d'une fiche refusée n'est plus visible que par la personne qui l'a proposée (#32).

### Fiabilité et sécurité
- **Données privées mieux protégées sur les appareils partagés** : le cache hors ligne est séparé pour chaque compte et vidé à la déconnexion (#38).
- **Échanges plus fiables** : la validation d'un échange met à jour les deux collections en une seule opération, sans risque de demi-échange (#39).
- Limitation plus fine des tentatives de vérification de code de connexion.
- Corrections issues de la recette (textes, affichages, parcours iPhone).

### Compatibilité
- L'application nécessite désormais **iOS 16.4 ou plus récent** sur iPhone, ou un navigateur à jour sur Android et ordinateur. Les appareils trop anciens affichent un message clair au lieu d'une page blanche.

### Coulisses (sans effet visible)
- Outils de construction mis à jour (Vite 8, Vitest 5, Node.js 24, pnpm 12) : construction plus rapide et application un peu plus légère.
- Réponse aux messages de contact depuis l'adresse contact@stackmonsters.fr (#25).
- Notification de test réservée à l'administration (#31).

---

## 0.7.1 — non publiée

Son contenu est entièrement inclus dans la **0.7.2** ci-dessus (compte, accueil, Wiki, fiabilité et sécurité).

---

## 0.7.0 — 23 novembre 2026

### Échanges entre collectionneurs
- Liste de ses **doubles** et des canettes **recherchées**.
- **Mise en relation** automatique quand quelqu'un possède en double une canette que vous cherchez.
- **Messagerie** entre membres pour organiser l'échange.
- **Validation à deux** de l'échange : la canette passe automatiquement de l'un à l'autre (−1 / +1).
- Signalement d'un membre ou d'un message.

### Collection
- Collection allégée et nouvel onglet **Recherchées**.
- **Double compté automatiquement** quand on scanne une canette déjà possédée.
- Badge « Possédée » dans le Wiki.

### Notifications et contact
- **Notifications** sur le téléphone (Web Push) et fenêtres d'information dans l'application.
- Adresse de contact **contact@stackmonsters.fr**.

### Administration
- Gestion des comptes, des fiches du Wiki, des membres et message à tous les membres.

### Corrections
- Barre de navigation du bas corrigée sur iPhone.
