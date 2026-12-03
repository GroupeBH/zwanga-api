# Modules Zwanga et critères de découpage

Référence de conception pour l'équipe technique Zwanga — 1er décembre 2026.

Zwanga conserve un monolithe modulaire, avec des processus API et workers séparés.
Un module porte une responsabilité cohérente et expose un contrat limité. Le but
est de rendre les changements localisables et testables, pas de multiplier les
répertoires ou les services déployés.

La cartographie ci-dessous définit les responsabilités cibles. Un nom dans cette
liste ne signifie pas qu'un module NestJS autonome existe déjà ni que son
extraction est terminée. Les changements de frontières se font progressivement,
sans renommer automatiquement les routes, tables, événements ou variables.

## Critère principal

**Une fonctionnalité mérite un module autonome lorsqu'elle porte une responsabilité
propre, maîtrise ses règles ou ressources, et peut exposer un contrat stable sans
obliger ses consommateurs à connaître son implémentation.**

Il faut distinguer quatre niveaux :

| Niveau | Quand le choisir | Exemple |
| --- | --- | --- |
| Fonction ou politique | Calcul ou décision ciblée, sans cycle de vie autonome | Arrondir un montant, vérifier une condition tarifaire |
| Service ou cas d'usage | Action cohérente appartenant au domaine existant | Lire les réservations, annuler une réservation |
| Sous-module | Ensemble cohérent qui reste fortement lié au domaine parent | Paiement d'une réservation, échéanciers des financements |
| Module autonome | Responsabilité, règles et contrat propres, avec dépendances explicites | Identité, portefeuille, catalogue de financement |

Un sous-module peut avoir son propre `@Module` NestJS pour l'injection et
l'encapsulation. Cela n'en fait pas nécessairement un domaine indépendant.
Un module autonome n'est pas nécessairement un microservice : son déploiement
séparé demanderait une décision supplémentaire sur les transactions, la latence,
l'exploitation et le coût.

## Grille de décision métier

Pour toute nouvelle frontière métier, attribuer entre 0 et 2 points à chacun des
six critères. Chaque note doit être justifiée par un cas d'usage, une règle,
un contrat ou un test concret ; une impression générale ne suffit pas.

| Critère | 0 point | 1 point | 2 points |
| --- | --- | --- | --- |
| C1 Responsabilité | Détail d'implémentation | Sous-fonction d'un domaine | Capacité nommable avec objectif, entrées et résultats propres |
| C2 Règles propres | Aucune règle propre | Quelques validations locales | Invariants ou cycle de vie cohérents qui évoluent ensemble |
| C3 Propriété | Modifie les données d'autres domaines sans contrat | Propriété partagée ou encore ambiguë | Propriétaire explicite de ses états, règles, ressources ou politiques |
| C4 Contrat | Expose ses entités, gestionnaires SQL ou fournisseurs | Interface partielle avec accès internes résiduels | API interne étroite, dépendances explicites et détails cachés |
| C5 Évolution | Change toujours avec son parent | Quelques changements localisables | Évolutions métier significatives possibles sans modifier les consommateurs |
| C6 Testabilité | Nécessite de démarrer toute l'application | Tests partiels avec nombreuses dépendances | Règles et cas d'usage testables via leurs contrats, avec intégration ciblée |

Le score total est sur 12. Les seuils ci-dessous sont une convention d'équipe,
pas une norme NestJS ni une mesure automatique de qualité :

- **0 à 5** : conserver une fonction, politique ou service dans le module propriétaire.
- **6 à 8** : organiser un sous-domaine ; un sous-module est utile s'il réduit
  réellement les dépendances ou clarifie l'injection.
- **9 à 12** : candidat à un module autonome, à condition que C1, C3 et C4
  valent chacun 2 et qu'aucun blocage ci-dessous ne subsiste.
- Un score élevé avec une propriété ou un contrat encore ambigu impose de
  clarifier cette frontière avant l'extraction ; le score n'autorise pas la migration.

Un module de tarification peut obtenir C3 = 2 en possédant ses politiques, même
sans table dédiée. Le nombre de tables, fichiers, lignes de code ou consommateurs
n'est pas un critère suffisant. La réutilisation est un avantage, pas une obligation.

### Conditions bloquantes

Ne pas extraire un module autonome si le découpage envisagé :

- introduit une dépendance circulaire, ou utilise `forwardRef` pour masquer
  une frontière encore mal définie ;
- attribue la même décision métier ou le même solde à deux propriétaires concurrents ;
- casse une transaction atomique, change l'ordre des verrous ou ouvre des
  transactions indépendantes là où un seul commit est nécessaire ;
- expose des opérations internes qui permettent de contourner les droits,
  l'idempotence, le consentement ou l'audit ;
- nécessite une modification des contrats clients sans plan de compatibilité.

Partager une transaction entre domaines n'interdit pas leur séparation dans le
monolithe. L'orchestrateur doit conserver le contexte commun et l'ordre des
verrous ; les adaptateurs participants ne doivent pas ouvrir chacun leur transaction.

### Modules techniques et modules de composition

Ne pas inventer des règles métier pour faire monter leur score. La grille précédente
ne s'applique pas telle quelle à `Storage`, `Cache`, `Observability`, `BackgroundJobs`
ou à un module qui assemble seulement d'autres modules.

Un module technique doit justifier les quatre conditions suivantes :

1. Une capacité technique cohérente avec un contrat explicite.
2. Des ressources, une configuration, un cycle de vie ou une intégration à isoler.
3. Des fournisseurs remplaçables et des tests ciblés de leurs comportements.
4. Aucune appropriation de règles métier et aucune dépendance circulaire.

Un module de composition comme `AppModule`, `WorkerModule` ou `FinancingModule`
assemble des dépendances. Il ne doit pas accumuler de règles, de requêtes SQL ou
de services métier génériques. Un module global reste une exception justifiée,
pas un moyen d'éviter de déclarer les dépendances.

### Exemples de décisions

Ces exemples illustrent la grille ; les notes ne constituent pas un audit complet
des implémentations actuelles. Le vecteur suit l'ordre C1 à C6.

| Candidat | Notes illustratives | Décision et justification |
| --- | --- | --- |
| `Pricing` | 2 + 2 + 2 + 2 + 1 + 2 = 11 | Module candidat si les règles de prix sont centralisées et le contrat d'estimation explicite ; aucune table obligatoire |
| `Fleets` | 2 + 2 + 2 + 2 + 2 + 1 = 11 | Module candidat après clarification de la propriété des affectations avec `Vehicles` et `Partners` |
| `BookingReadsService` | 1 + 1 + 1 + 1 + 1 + 1 = 6 | Cas d'usage ou sous-module de `Bookings`, pas un nouveau domaine de réservation |
| Callback FlexPay seul | 1 + 0 + 0 + 1 + 0 + 1 = 3 | Adaptateur HTTP du domaine paiement ; le protocole ne définit pas un domaine |
| Cron de règlement seul | 0 + 0 + 0 + 1 + 0 + 1 = 2 | Adaptateur d'exécution ; la règle de règlement appartient au domaine financier concerné |
| Redis ou S3 | Grille technique | Isoler la connexion et le fournisseur, pas créer une nouvelle règle métier |

## Cartographie des responsabilités cibles

### Identité et comptes

| Module ou domaine | Responsabilité | Frontière à préserver |
| --- | --- | --- |
| `Auth` | Connexion, sessions, JWT, renouvellement et révocation | Ne possède pas les dossiers KYC ni les profils métier |
| `Users` | Profil, coordonnées et préférences | Ne centralise pas tous les traitements concernant un utilisateur |
| `AccountLifecycle` | Suppression volontaire, suspension administrative, réutilisation du numéro | Préserve les règles de sanction et l'historique financier |
| `Kyc` | Dossiers, décisions, fournisseurs Didit/AWS et saisie manuelle | Domaine à isoler davantage de `Users` ; le fournisseur ne décide pas seul des droits Zwanga |
| `KycEvidence` | Collecte, stockage privé, accès et conservation des pièces | N'accorde pas la validation KYC à partir d'un simple téléversement |
| `Otp` | Émission, expiration, vérification et consommation des preuves | Adaptateurs fournisseurs séparés ; usages financiers conservant leurs contrôles |
| `ProfileNameReview` | Contrôle des noms et rappels de correction | Sous-domaine des profils ; l'exécution BullMQ ne crée pas un domaine supplémentaire |

### Mobilité

| Module ou domaine | Responsabilité | Frontière à préserver |
| --- | --- | --- |
| `TripRequests` | Demande passager, préférences, expiration, changement de conducteur | Possède la demande, pas le paiement fournisseur |
| `Dispatch` | Recherche, groupes d'offres, délais, réponses et attribution | Module à isoler explicitement ; attribution atomique et non doublée |
| `Trips` | Trajet publié ou commandé, planification, départ, capacité et clôture | Ne confond pas clôture du trajet et réception d'un paiement |
| `Bookings` | Réservation, acceptation, annulation et conditions passager | Un propriétaire de l'état de réservation, avec contrats pour les transitions |
| `RideProgress` | Embarquement, dépose, progression automatique et assistance à l'arrivée | À formaliser autour des services extraits ; respecte l'origine du trajet et les autorisations de confirmation |
| `Tracking` | Positions, fraîcheur GPS, historique et diffusion temps réel | Constate la position ; ne décide pas seul de facturer ou clôturer |
| `Pricing` | Estimations par véhicule, distance, trafic et politiques tarifaires | À formaliser ; une règle de prix partagée par les estimations et commandes |
| `Vehicles` | Véhicules, caractéristiques, documents et disponibilité | Ne possède pas à lui seul les droits d'une organisation de flotte |
| `Fleets` | Parc non affecté, affectations, candidatures et gestionnaires | Frontière à définir avec `Vehicles` et `Partners`, sans dupliquer le véhicule |
| `Zones` | Couverture, attribution géographique et alertes hors-zone | Une observation hors-zone ne déclenche pas arbitrairement une sanction |
| `Routing` | Itinéraires, distance et ETA | Contrat à formaliser devant Google/Yandex ; les fournisseurs restent des adaptateurs |
| `Weather` et `FavoritePlaces` | Informations météo et lieux favoris | Capacités complémentaires ; n'absorbent ni tarification ni réservation |

`Tracking` produit une observation. `RideProgress` évalue une transition.
Les contrats de `Bookings` et `Trips` contrôlent l'écriture des états concernés.
Cette séparation ne doit pas ajouter un délai BullMQ à chaque position GPS.

### Finance

| Module ou domaine | Responsabilité | Frontière à préserver |
| --- | --- | --- |
| `Payments` | Transactions fournisseurs, vérification des callbacks et rapprochement | Un paiement vérifié n'est pas, à lui seul, une preuve de fin de trajet |
| `Wallet` | Soldes, mouvements, jetons, réservations de fonds et transferts | Écritures financières atomiques et traçables |
| `DriverSettlements` | Gains, commissions et versements conducteurs | Ni double gain sur callback rejoué, ni mélange avec le profil conducteur |
| `DriverFinance` | Obligations, restrictions et régularisations du conducteur | Coordination avec le cycle de vie du compte, sans le contourner |
| `Referrals` | Attribution, éligibilité et récompenses de parrainage | Les effets financiers passent par les contrats financiers concernés |
| `Subscriptions` | Abonnements, renouvellements et droits associés | Sépare statut fournisseur et droits métier |
| `Financing` | Demandes de crédit, contrats, échéanciers, remboursements et recouvrement | Conserver les sous-modules et journaux existants, pas un service financier unique |
| `FinancialStatements` | États financiers et rapprochements de lecture | Ne modifie pas les soldes pour produire un rapport |

Le paiement d'une réservation reste un cas d'usage du domaine réservation,
utilisant `Payments` puis les services de règlement. Les détails de l'organisation
des crédits restent dans [l'architecture des financements](../financing-architecture.md).

### Communication et opérations

| Module ou domaine | Responsabilité | Frontière à préserver |
| --- | --- | --- |
| `Notifications` | Envoi transactionnel, préférences, reçus, reprises et déduplication | Le domaine émetteur détermine les destinataires autorisés |
| `SmsMarketing` | Campagnes promotionnelles, consentement, désinscription et quotas | Ne mélange pas promotion et messages opérationnels obligatoires |
| `MobileOperations` | Campagnes et politiques opérationnelles mobiles | Ne duplique pas le moteur d'envoi ni les règles de trajet |
| `AppUpdates` | Versions disponibles, installations et annonces | Préparation d'annonce distincte de son envoi effectif |
| `Chat` et `Messaging` | Conversations et transport des messages | Clarifier leur frontière existante avant de conserver ou fusionner des responsabilités |
| `Safety` | SOS, incidents, contacts d'urgence et interventions | Priorité et suivi explicites ; pas une simple notification promotionnelle |
| `Support`, `Faq`, `Chatbot` | Assistance, contenu d'aide et interface conversationnelle | Ne prennent pas de décisions financières ou de sécurité sans contrat métier |
| `Ratings` | Évaluations et règles de publication | Vérifie l'éligibilité à évaluer via le domaine trajet |
| `Activity` | Historique et projections d'activité | Une projection ne devient pas propriétaire des états qu'elle affiche |

### Services professionnels

| Module ou domaine | Responsabilité | Frontière à préserver |
| --- | --- | --- |
| `Partners` | Organisations, membres, rôles et périmètres | Les droits d'organisation ne remplacent pas les validations métier |
| `StoreManagement` | Boutiques, stocks, ventes et opérations | Ne réimplémente pas le journal de crédit |
| `ProServices` | Dossiers et prestations professionnelles | Garder les workflows spécialisés identifiables |
| `AssetCredit` | Parcours historique de crédit matériel | Reste distinct de `Financing` tant que leurs modèles ne sont pas explicitement rapprochés ; pas de fusion implicite des dettes |

### Infrastructure et composition

| Module technique cible | Responsabilité | Limite |
| --- | --- | --- |
| `Configuration` | Configuration validée par rôle API/worker | Ne rend pas tous les secrets disponibles à tous les processus |
| `Database` | Connexions, migrations et infrastructure transactionnelle | Les requêtes métier restent dans les repositories des domaines |
| `Cache` | Cache et invalidations | Redis de cache distinct du Redis des files de travail |
| `Storage` | S3, téléversements et liens temporaires | Le domaine propriétaire contrôle autorisation et conservation |
| `Observability` | Logs, métriques, traces et santé | Pas de secrets ni de pièces KYC dans les journaux |
| `BackgroundJobs` | Connexions BullMQ, planification, exécution et supervision | Ne possède ni dette, ni réservation, ni décision KYC |
| `Admin` | Entrées administratives et vues de gestion | Délègue aux domaines, avec contrôle d'accès serveur |
| `AppModule` et `WorkerModule` | Assemblage des processus | Pas de logique métier ; le worker n'importe pas toute l'API |

Ces capacités techniques existent en partie sous d'autres noms ou dans `CommonModule`.
Les isoler progressivement ; ne pas créer un module technique par classe utilitaire.
`Common` ne doit pas devenir le propriétaire par défaut du KYC, du tracking ou des finances.

## Structure interne et repositories

Pour un domaine complexe, utiliser les répertoires qui apportent une séparation utile :

```text
bookings/
  commands/       Actions métier
  queries/        Lectures et projections
  policies/       Règles pures
  repositories/   Contrats internes et adaptateurs de persistance
  controllers/    Entrées HTTP
  webhooks/       Entrées fournisseurs
  jobs/           Adaptateurs de planification et handlers
```

Ne pas créer tous ces répertoires vides pour un petit module. Un dossier `queries`
ou `jobs` n'a pas besoin d'un `@Module` distinct par principe.

- Les services exportés expriment des opérations métier ; les repositories
  concrets et QueryBuilders ne deviennent pas une API inter-domaines.
- Les repositories utilisent des méthodes spécifiques au besoin, pas un CRUD
  universel permettant de contourner les invariants.
- Un repository transactionnel participe au contexte existant. L'encapsulation
  ne doit pas multiplier les connexions ni les commits.
- Les DTO et projections publiques ne sont pas des entités brutes de persistance.
- Les appels fournisseurs et notifications externes se font après commit, avec
  mécanisme durable de reprise lorsque leur livraison doit être garantie.

## BullMQ et webhooks

Un cron, un worker ou un webhook est un point d'entrée, pas un domaine métier.
Le choix de BullMQ est une décision d'exécution séparée de la décision de module.

Un traitement différé doit préciser : propriétaire métier, état durable,
idempotence, concurrence maximale, délai admissible, politique de reprise,
arrêt propre, supervision et stratégie de retour arrière. Les reprises techniques
ne doivent pas doubler des reprises métier déjà gérées en SQL.

Pour un webhook, conserver la vérification HTTP et n'acquitter qu'après la prise
en charge durable conforme au contrat du fournisseur. Ne pas répondre avec succès
après un simple ajout en mémoire. Les suites différables peuvent ensuite passer
par BullMQ, sans copier de payload sensible dans Redis.

Les quatre files actuellement raccordées et les lots restant à migrer sont décrits
dans le [README](../../README.md#extension-bullmq--état-réel-et-suite-de-la-migration).
Ce document n'active aucun nouveau job ni ne déploie de ressource.

## Fiche obligatoire de décision

Pour créer ou extraire un module métier, joindre à la revue une fiche renseignée :

```text
Nom proposé et type : métier / sous-module / technique / composition
Domaine parent éventuel :
Responsabilité en une phrase :
Ce qui est explicitement hors périmètre :
Cas d'usage et invariants :
Propriétaire des données, politiques ou ressources :
Contrats exportés et consommateurs :
Dépendances entrantes et sortantes :
Transaction et ordre des verrous à préserver :
Autorisations, données sensibles et audit :
Exécution : synchrone / différée / planifiée et justification
C1 à C6, preuve de chaque note et total /12 :
Ou, pour un module technique, justification des quatre conditions :
Blocages identifiés et résolution :
Tests unitaires, contrats, intégration et concurrence :
Compatibilité et étapes de migration :
Retour arrière :
Décision : service / sous-module / module / différer
Relecteur et date :
```

La revue humaine valide le score et la propriété métier. Les contrôles existants
complètent cette revue :

```sh
node scripts/architecture/module-boundaries.cjs
node --test test/architecture/*.test.cjs
node scripts/architecture/background-work-inventory.cjs
```

Le premier contrôle les métadonnées de modules prises en charge, les cycles et
l'isolation du worker. Les tests verrouillent certaines frontières déjà extraites.
L'inventaire recense les points d'entrée décorés sans charger l'application.
Ils ne calculent pas la cohésion métier et ne certifient pas l'ensemble des accès SQL.

## Ordre de travail

1. Formaliser les frontières `Dispatch`, `RideProgress`, `Pricing` et `Kyc`.
2. Clarifier les responsabilités financières et les suites de règlement.
3. Séparer davantage préparation, stockage durable et transport des notifications.
4. Migrer les traitements BullMQ par domaine avec tests de reprise et de concurrence.
5. Alléger les façades `Bookings`, `Trips`, `Users`, `Admin` et le socle `Common`
   sans casser les contrats existants.

La cartographie oriente ces extractions ; chaque nouveau module doit néanmoins
passer sa propre fiche de décision plutôt qu'être créé uniquement parce qu'il
figure dans la liste.
