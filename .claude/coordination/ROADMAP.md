ROADMAP — StackMonsters

Document de référence pour l’équipe

Version : 1.0
Statut : Document initial
Coordination : Thomas — Chef de projet

⸻

1. Vision du projet

StackMonsters est une application web progressive (PWA) destinée aux collectionneurs de canettes.

Son objectif est de permettre aux utilisateurs de :

* Gérer leur collection personnelle.
* Ajouter des canettes à leur collection.
* Photographier et identifier leurs objets.
* Consulter et organiser leur collection.
* Découvrir les collections des autres utilisateurs.
* À terme, échanger des objets avec d’autres collectionneurs.

Le produit doit rester simple, fiable, sécurisé et agréable à utiliser.

2. Principes directeurs

Toutes les évolutions doivent respecter les principes suivants :

1. Protéger les collections et les données des utilisateurs.
2. Préserver l’intégrité des données.
3. Garantir la sécurité des comptes.
4. Éviter les pertes de données.
5. Maintenir une expérience mobile de qualité.
6. Favoriser une architecture simple et maintenable.
7. Tester les évolutions avant leur mise en production.
8. Éviter les fonctionnalités inutiles ou prématurées.
9. Privilégier la fiabilité à la vitesse de développement.

3. Priorités du projet

Les priorités sont classées par importance.

P0 — Critique

Tout problème pouvant entraîner :

* Une perte de collection.
* Une fuite de données.
* Une compromission de compte.
* Une corruption de données.
* Une modification incorrecte des collections.
* Une indisponibilité majeure.

Ces sujets doivent être traités avant les évolutions non essentielles.

P1 — Important

Fonctionnalités et améliorations essentielles à la qualité du produit :

* Fiabilité des fonctionnalités existantes.
* Amélioration de l’expérience utilisateur.
* Amélioration de la gestion des collections.
* Qualité des performances.
* Tests automatisés.
* Amélioration de l’administration et de la modération.

P2 — Évolution

Fonctionnalités permettant de développer le produit :

* Fonctionnalités communautaires.
* Échanges entre collectionneurs.
* Découverte de collections.
* Améliorations de l’identification des canettes.
* Fonctionnalités sociales.

P3 — Croissance

Actions destinées à développer l’audience :

* SEO.
* Communication.
* Réseaux sociaux.
* Acquisition.
* Partenariats.
* Animation communautaire.

4. Axes de développement

Axe 1 — Fiabilité et sécurité

Objectif : garantir la protection des utilisateurs et de leurs collections.

Travaux :

* Vérifier les mécanismes de sauvegarde.
* Tester les procédures de restauration.
* Renforcer la sécurité des comptes.
* Vérifier les autorisations d’accès aux collections.
* Contrôler les échanges de données entre utilisateurs.
* Vérifier la séparation des environnements.
* Améliorer les tests de sécurité.

Responsables :

* Donald : sécurité applicative et intégrité des données.
* Hedy : infrastructure, sauvegardes et sécurité opérationnelle.
* Thomas : coordination et priorisation.

Priorité : P0.

Axe 2 — Qualité technique

Objectif : maintenir une application stable et facile à faire évoluer.

Travaux :

* Améliorer les tests unitaires.
* Développer les tests d’intégration.
* Développer les tests E2E.
* Contrôler les migrations.
* Réduire les régressions.
* Améliorer les performances.
* Documenter les choix techniques.

Responsables :

* Donald : développement et tests applicatifs.
* Hedy : CI/CD et infrastructure.
* Thomas : suivi.

Priorité : P1.

Axe 3 — Expérience utilisateur

Objectif : rendre StackMonsters simple et agréable à utiliser.

Travaux :

* Améliorer la navigation mobile.
* Simplifier les parcours utilisateurs.
* Améliorer la gestion des collections.
* Optimiser les performances de la PWA.
* Améliorer les messages d’erreur.
* Faciliter l’ajout et la consultation des canettes.

Responsables :

* Donald : réalisation technique.
* Thomas : cadrage et arbitrage produit.

Priorité : P1.

Axe 4 — Fonctionnalités communautaires

Objectif : faire évoluer StackMonsters vers une plateforme de collectionneurs.

Travaux possibles :

* Découverte des collections publiques.
* Consultation des profils.
* Mise en relation des collectionneurs.
* Demandes d’échange.
* Gestion des échanges.
* Historique des échanges.
* Modération et signalements.

Les fonctionnalités d’échange devront faire l’objet de tests approfondis avant leur mise en production.

Responsables :

* Thomas : cadrage produit.
* Donald : développement.
* Hedy : infrastructure si nécessaire.
* Hugo : analyse des besoins communautaires.

Priorité : P2.

Axe 5 — Croissance et communication

Objectif : développer la visibilité de StackMonsters.

Travaux :

* Définir une stratégie SEO.
* Améliorer les pages publiques.
* Préparer des contenus éditoriaux.
* Identifier les communautés de collectionneurs.
* Préparer une stratégie de lancement.
* Développer la présence sur les réseaux sociaux.
* Analyser l’acquisition et la fidélisation.

Responsable :

* Hugo : Growth et Communication.

Toute publication, communication externe ou dépense nécessite l’autorisation explicite d’Eleazar.

Priorité : P3.

5. Gestion des risques

Les risques majeurs doivent être suivis dans le fichier général des tâches.

Les six risques identifiés lors du pré-mortem sont :

1. Perte définitive des collections.
2. Problème de sécurité sur les comptes.
3. Échanges modifiant incorrectement les collections.
4. Fuite de données par le cache PWA.
5. Modération ingérable.
6. Complexité du développement supérieure à la valeur apportée par le produit.

Chaque risque doit avoir :

* Un responsable.
* Une évaluation de sa gravité.
* Une mesure de prévention.
* Une stratégie de détection.
* Une solution de correction.
* Un statut de suivi.

Les risques critiques doivent être remontés immédiatement à Thomas.

6. Environnements

Le développement doit respecter la séparation suivante :

Environnement	Utilisation
DEV	Développement et expérimentations
TEST	Tests automatisés et fonctionnels
PREVIEW	Validation avant production
PROD	Application réelle et données utilisateurs

Les agents disposent d’une autonomie de travail sur DEV et TEST dans leur périmètre.

Les opérations sensibles en production nécessitent l’autorisation explicite d’Eleazar.

Les bases de données et secrets doivent être isolés entre les environnements.

7. Organisation de l’équipe

Thomas — Chef de projet

* Organise le travail.
* Clarifie les demandes.
* Définit les priorités.
* Distribue les missions.
* Coordonne les agents.
* Suit les risques.
* Consolide les rapports.
* Présente les décisions nécessaires à Eleazar.

Donald — Full-stack

* Frontend.
* Backend.
* API.
* PostgreSQL côté applicatif.
* Migrations.
* Tests.
* Sécurité applicative.

Hedy — DevOps / Infrastructure

* Vercel.
* Environnements.
* CI/CD.
* Infrastructure.
* Sauvegardes.
* Restauration.
* Sécurité opérationnelle.

Hugo — Growth / Communication

* Acquisition.
* SEO.
* Contenus.
* Réseaux sociaux.
* Communauté.
* Analyse de croissance.

8. Règles de fonctionnement

* Thomas est l’interlocuteur unique d’Eleazar.
* Les agents peuvent collaborer directement.
* Aucun sous-agent ne doit être créé.
* Les décisions communes sont consignées dans DECISIONS.md.
* Les tâches sont suivies dans TASKS.md.
* Chaque agent utilise son fichier de tâches dédié.
* Les rapports sont enregistrés dans reports/.
* Les états sont maintenus dans status.json.
* Les changements importants doivent être documentés.

Les agents ne doivent pas demander systématiquement une validation pour les détails techniques courants relevant de leur autonomie.

9. Protection de la production

Aucune opération sensible ou irréversible en production ne peut être réalisée sans autorisation explicite d’Eleazar.

Cela comprend notamment :

* Déploiements en production.
* Migrations de base de données.
* Écriture ou suppression de données.
* Suppression de ressources.
* Modification des DNS et domaines.
* Modification de secrets.
* Dépenses.
* Communications externes.

Thomas ne peut pas accorder ces autorisations à la place d’Eleazar.

10. Mise à jour de la roadmap

Cette roadmap est un document vivant.

Thomas est responsable de sa mise à jour.

Il doit :

* Ajouter les nouvelles priorités validées.
* Actualiser les axes de développement.
* Supprimer les éléments devenus inutiles après vérification.
* Maintenir la cohérence avec TASKS.md.
* Signaler les changements importants à Eleazar.

Une proposition d’évolution ne devient pas automatiquement une priorité validée.

Les changements de périmètre importants doivent être soumis à Eleazar.

⸻

Fin du document — ROADMAP StackMonsters
