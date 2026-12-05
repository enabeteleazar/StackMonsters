# Nouveautés de StackMonsters

Toutes les évolutions notables de l'application, de la plus récente à la plus ancienne.

---

## 0.7.3 — en cours

Optimisation et nettoyage du code (en préparation).

### Fiabilité et sécurité
- Un compte bloqué puis supprimé ne peut plus se réinscrire avec la même adresse e-mail : seule une empreinte chiffrée de l'adresse est conservée, jamais l'adresse elle-même (politique de confidentialité mise à jour).

### Lecteur de code-barres
- Son d'ouverture de canette plus léger (7 Ko au lieu de 53 Ko), même enregistrement.
- **Plus d'ajout automatique au scan** : une carte présente la canette, avec « Ajouter » ou « Ignorer ». Si elle est déjà dans ta collection, un badge l'indique avec le nombre d'exemplaires, et « Ajouter quand même » en compte un de plus. Un double appui ou une connexion lente n'ajoute plus rien en trop (SM-035).
- **Formulaire complet sans écrasement** : ajouter une canette déjà arrivée dans ta collection depuis un autre appareil ne remplace plus sa quantité, son état, ses notes ni sa photo ; l'appli te le dit et te propose d'ouvrir ta canette (SM-036).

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
