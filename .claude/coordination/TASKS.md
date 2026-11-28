TASKS — StackMonsters

Tableau général de suivi des tâches

Responsable : Thomas — Chef de projet
Version : 1.0

⸻

1. Fonctionnement

Ce fichier centralise toutes les tâches du projet.

Thomas est responsable de :

* Créer les tâches.
* Définir les priorités.
* Attribuer les responsables.
* Suivre les avancées.
* Identifier les blocages.
* Contrôler les dépendances.
* Mettre à jour les statuts.
* Consolider les rapports des agents.

Chaque agent conserve le détail de ses propres missions dans son fichier :

* tasks/thomas.json
* tasks/donald.json
* tasks/hedy.json
* tasks/hugo.json

Les fichiers individuels et le tableau général doivent rester cohérents.

2. Statuts disponibles

Utiliser exclusivement les statuts suivants :

Statut	Signification
backlog	Tâche identifiée, pas encore planifiée
todo	Tâche prête à démarrer
in_progress	Travail en cours
blocked	Travail bloqué
waiting_approval	En attente d’autorisation d’Eleazar
review	Travail terminé, en attente de vérification
done	Travail terminé et vérifié
cancelled	Tâche abandonnée avec justification

Une tâche ne passe à done que lorsque son résultat a été vérifié.

3. Priorités

Priorité	Signification
P0	Critique : sécurité, perte de données, intégrité
P1	Important : fiabilité et qualité du produit
P2	Évolution fonctionnelle
P3	Croissance et communication

Les tâches P0 sont prioritaires sur les évolutions non critiques.

Thomas peut réorganiser les priorités courantes en fonction des risques et des dépendances.

Un changement majeur de périmètre doit être soumis à Eleazar.

4. Règles de création des tâches

Chaque tâche doit posséder :

* Un identifiant unique.
* Un titre explicite.
* Une description concise.
* Un responsable.
* Une priorité.
* Un statut.
* Un objectif vérifiable.
* Des critères d’acceptation.
* Les éventuelles dépendances.
* L’environnement concerné.
* Les risques éventuels.

Une tâche doit être suffisamment précise pour que l’agent puisse travailler sans demander constamment des clarifications.

Les tâches trop importantes doivent être découpées en sous-tâches.

Éviter les tâches vagues comme « améliorer la sécurité » sans objectif vérifiable.

5. Tableau des risques du pré-mortem

Les six risques suivants doivent être suivis individuellement.

ID	Risque	Responsable principal	Priorité
RISK-001	Perte définitive des collections	Hedy / Donald	P0
RISK-002	Problème de sécurité sur les comptes	Donald	P0
RISK-003	Échanges modifiant incorrectement les collections	Donald	P0
RISK-004	Fuite de données par le cache PWA	Donald / Hedy	P0
RISK-005	Modération ingérable	Thomas / Hugo	P1
RISK-006	Complexité du développement supérieure à la valeur produit	Thomas	P1

Chaque risque doit faire l’objet d’une tâche dédiée.

Le responsable principal coordonne les travaux avec les autres agents concernés.

Un risque n’est pas considéré comme résolu simplement parce qu’une correction a été développée : il faut vérifier son efficacité.

6. Tâches initiales à créer

Les tâches ci-dessous constituent le point de départ du suivi.

Leur présence dans ce tableau ne signifie pas qu’elles ont déjà été exécutées.

P0 — Sécurité et protection des données

ID	Tâche	Responsable	Statut
SM-001	Auditer les sauvegardes et tester une restauration	Hedy	todo
SM-002	Auditer la sécurité des comptes et des sessions	Donald	todo
SM-003	Vérifier l’intégrité des collections et les risques de perte de données	Donald	todo
SM-004	Auditer les opérations d’échange et les risques de corruption	Donald	todo
SM-005	Auditer le cache PWA et les risques de fuite de données	Donald / Hedy	todo

P1 — Qualité et exploitation

ID	Tâche	Responsable	Statut
SM-006	Vérifier la séparation DEV / TEST / PREVIEW / PROD	Hedy	todo
SM-007	Vérifier les tests automatisés existants	Donald	todo
SM-008	Évaluer la gestion des signalements et de la modération	Thomas / Hugo	todo
SM-009	Évaluer la complexité technique et les coûts de maintenance	Thomas / Donald	todo

P2 — Produit

ID	Tâche	Responsable	Statut
SM-010	Évaluer les améliorations prioritaires de l’expérience utilisateur	Thomas / Donald	backlog
SM-011	Étudier les besoins liés aux fonctionnalités communautaires	Hugo / Thomas	backlog
SM-012	Définir les exigences de sécurité des futurs échanges	Donald / Thomas	backlog

P3 — Croissance

ID	Tâche	Responsable	Statut
SM-013	Réaliser un audit SEO initial	Hugo	backlog
SM-014	Identifier les communautés de collectionneurs pertinentes	Hugo	backlog
SM-015	Préparer une stratégie de communication	Hugo	backlog

7. Environnements et autorisations

Chaque tâche doit préciser l’environnement concerné :

* DEV
* TEST
* PREVIEW
* PROD
* MULTI

Les agents sont autonomes sur DEV et TEST dans leur périmètre.

Les opérations sensibles ou irréversibles en production doivent passer en waiting_approval jusqu’à obtention de l’autorisation explicite d’Eleazar.

Une tâche ne doit jamais être considérée comme autorisée simplement parce qu’elle figure dans ce tableau.

8. Gestion des blocages

Lorsqu’une tâche est bloquée, l’agent doit :

1. Passer son statut à blocked.
2. Décrire précisément le blocage.
3. Identifier la personne ou l’action nécessaire.
4. Proposer une solution lorsque c’est possible.
5. Informer Thomas.

Thomas décide de la suite à donner.

Les agents ne doivent pas attendre silencieusement lorsqu’un blocage empêche l’avancement.

9. Vérification et clôture

Avant de passer une tâche à done, l’agent doit fournir :

* Le résultat obtenu.
* Les fichiers ou composants modifiés.
* Les tests effectués.
* Les résultats des vérifications.
* Les risques résiduels.
* Les éventuelles actions restantes.

Thomas peut demander une vérification complémentaire.

Une tâche non testée ou non vérifiée ne doit pas être clôturée.

10. Règles de coordination

* Thomas est responsable du tableau général.
* Chaque agent est responsable de son fichier individuel.
* Les agents peuvent collaborer directement.
* Les doublons doivent être évités.
* Les dépendances doivent être explicites.
* Les tâches importantes doivent être documentées.
* Les rapports doivent être synthétiques.
* Aucun sous-agent ne doit être créé.
* Aucun agent ne contacte directement Eleazar.

11. Format d’une nouvelle tâche

Utiliser le modèle suivant :

SM-XXX — Titre de la tâche

* Description :
* Responsable :
* Collaborateurs :
* Priorité :
* Statut :
* Environnement :
* Objectif :
* Critères d’acceptation :
* Dépendances :
* Risques :
* Autorisation nécessaire :
* Résultat :

12. Mise à jour

Thomas doit maintenir ce document à jour.

Les modifications importantes doivent être cohérentes avec :

* ROADMAP.md
* DECISIONS.md
* Les fichiers individuels tasks/*.json
* Les rapports reports/*.md
* status.json

Les tâches terminées restent dans l’historique.

Ne jamais supprimer une tâche terminée simplement pour alléger le tableau.

⸻

Fin du document — TASKS StackMonsters
