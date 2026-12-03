# ZWANGA Backend

Backend API pour la plateforme de covoiturage ZWANGA à Kinshasa.

## Architecture modulaire

La [cartographie des modules et grille de décision](docs/architecture/module-boundaries-and-decisions.md)
définit les responsabilités cibles, les critères de création d'un module et la fiche
à joindre à chaque revue d'extraction.

Le backend reste un monolithe modulaire, avec deux points d'entrée : l'API
(`src/main.ts`) et les workers (`src/background-jobs/main.ts`). PostgreSQL reste
partagé pour conserver les garanties transactionnelles des trajets et paiements.

### Repositories métier

La première extraction concerne les lectures de réservations :

```text
BookingsController
  -> BookingsService                     contrat public conservé
     -> BookingReadsService              autorisations et politique de cache
        -> BookingReadRepository         contrat de lecture interne
           -> TypeOrmBookingReadRepository   requêtes et projections SQL
```

Le contrat est dans `src/bookings/repositories/booking-read.repository.ts`.
Son implémentation est injectée dans `BookingsModule` ; elle n'est pas exportée
aux autres domaines. Ce n'est pas un repository CRUD générique : ses méthodes
expriment les lectures métier et n'exposent pas de QueryBuilder.

- Vérifier les droits actuels avant de lire un cache partagé.
- Conserver les curseurs et filtres d'identité lors du chargement des historiques.
- Charger les interruptions en lots, pas avec une requête par réservation.
- Garder les lectures d'activité hors du cache de liste pour éviter les états périmés.
- Conserver les mappers et intercepteurs HTTP : une entité de persistance n'est
  pas directement un contrat public.

L'annulation utilise maintenant `CancelBookingService` et le contrat interne
`BookingCancellationRepository`, implémenté par `TypeOrmBookingCancellationRepository`.
Le cas d'usage conserve les contrôles préalables et les messages d'erreur ; le
repository réutilise la transaction existante `cancelBookingBeforePickup`, qui
revérifie les droits et les déclarations d'embarquement sous verrous trajet puis
réservation. La libération de la subvention est enregistrée dans cette même transaction.

Les remboursements, la remise à jour des places, la fermeture éventuelle d'un trajet
privé, les notifications et l'invalidation des caches restent après le commit,
orchestrés par `BookingsService`. Aucun appel externe n'est ajouté sous verrou.
Les règles pures du montant brut et de libération de subvention sont partagées dans
`booking-fare.policy.ts`, sans accès SQL ni fournisseur de paiement.

L'acceptation, le refus et les autres transitions du point d'entrée `updateStatus`
passent par `ChangeBookingStatusService` et `BookingDecisionRepository`.
Le repository TypeORM verrouille le trajet puis la réservation, comme l'annulation
et les déclarations d'embarquement. Le cas d'usage conserve les contrôles de conducteur,
KYC, places et consentement au prix proposé. L'écriture des places, de la réservation
et de la notification durable utilise un seul contexte de transaction, sans envoyer
de push ni appeler un fournisseur de paiement sous verrou.

`booking-subsidy.policy.ts` partage les règles d'éligibilité et les montants déjà
engagés entre les commandes et les paiements. Les lectures d'historique nécessaires
à une décision sont fournies par son contexte transactionnel. Le plafond existant
de subvention et les anciennes promesses de prix ne changent pas.

La création passe par `CreateBookingService` et `BookingCreationRepository`.
`BookingCreationLocationService` résout les adresses et contrôle le couloir de
récupération **avant** de prendre les verrous. Le repository conserve les verrous
sur les comptes, le verrou de création du trajet, le contrôle des doublons et le
savepoint de récupération en cas de concurrence sur une première subvention.
Une réservation en attente ne déduit toujours aucune place. Le subscriber existant
enregistre son invitation dans la transaction ; aucun push n'est envoyé sous verrou.

Pour les offres partagées, les callbacks TypeORM historiques restent confinés
au pont `TransactionalBookingSelection` de l'adaptateur. Chaque appel utilise
un adaptateur dédié avec les mêmes repositories et le même pool : il ne modifie
pas le singleton Nest et n'ouvre aucune connexion indépendante. Consentement,
sélection, réservation acceptée, places et notifications sont toujours validés ou
annulés ensemble. Ce pont est interne, jamais alimenté par un DTO HTTP ; les
orchestrateurs `trip-requests` pourront ensuite migrer vers leurs propres ports.

Les confirmations manuelles d'embarquement et d'arrivée passent par
`DeclareRideStageService` et `RideDeclarationRepository`. Les lectures sont
isolées dans `RideDeclarationReadsService`, avec une réponse bornée qui ne renvoie
ni entité brute, ni preuves privées, ni marqueurs de traitement. Le repository
verrouille le trajet puis la réservation ; KYC, déclaration, progression et suivi
durable utilisent le même contexte SQL. L'observation GPS de l'aide à l'arrivée
est lue avant la transaction puis comparée au trajet verrouillé.

`RideEffectsService` reprend les effets après commit via `RideEffectsRepository`.
Le bail de traitement, la relecture après acquisition et le contrôle de version
empêchent un ancien worker d'effacer une nouvelle déclaration ou de libérer le
bail d'un autre worker. Le point d'entrée cron reste dans `RideDeclarationsService` ;
aucun nouveau scheduler ni envoi de paiement/notification sous verrou n'est ajouté.
Les règles de conducteur seul sur demande, le GPS automatique et le consentement
passager à une dépose anticipée proposée par le serveur restent inchangés.

La progression GPS utilise `AutomaticRideProgressService` pour ordonner les
étapes et regrouper les appels concurrents d'un même trajet : une évaluation en
cours et au maximum une relecture en attente, sans réutiliser les anciennes lignes.
`AutomaticRideProgressRepository` conserve la projection SQL groupée, son budget
de requêtes et la file SQL durable versionnée. L'historique GPS requis est chargé
avant la détection ; aucune transaction SQL n'entoure les accès Redis.

`AutomaticDropoffService` porte la détection et la confirmation automatique de
dépose. L'adaptateur TypeORM conserve l'écriture conditionnelle : réservation
acceptée, non déposée et sans contestation. Seule l'écriture gagnante poursuit
la chaîne existante de règlement, notifications et invalidation du cache, hors
verrou SQL. Les seuils GPS et le recours à l'aide à l'arrivée ne changent pas.
Les tests couvrent également la concurrence entre confirmation GPS, déclaration
manuelle, contestation et annulation sur PostgreSQL isolé.

`AutomaticBoardingService` porte l'embarquement GPS : contrôle KYC, historiques,
candidat d'embarquement et récupération tardive d'un passager déclaré absent.
`AutomaticBoardingAbsenceService` porte l'absence et l'embarquement incertain.
Leur `AutomaticBoardingRepository` conserve les écritures conditionnelles et les
preuves privées : une nouvelle position du passager ou une déclaration manuelle
ne doit pas être écrasée par une ancienne évaluation d'absence. Les règles existantes
de conservation des paiements déjà réussis et de libération des subventions sont
reprises sans changement.

`AutomaticTripCompletionService` résout les réservations puis contrôle la fin
globale avec `AutomaticTripCompletionRepository`. Un embarquement encore possible
ou une réservation acceptée non résolue empêche la clôture. Un trajet commandé
continue de passer par le contrôle transactionnel existant des arrivées et des
paiements ; il n'est pas clôturé par le seul GPS. L'identifiant dans les mises à
jour et le cycle de sauvegarde sont conservés pour les subscribers existants.

Les façades publiques restent compatibles, notamment avec le worker GPS et les
mesures de performance. Le contrat interne d'étapes est fourni à chaque évaluation,
sans callback mutable stocké sur le singleton ni gestionnaire SQL exposé.
`RideAwarenessService` porte les signaux de rendez-vous et de proximité (300 m,
80 m, 5 m, 40 m et 1 km inchangés). `RideAwarenessRepository` isole la lecture
PostGIS et les prises conditionnelles des alertes uniques. Un échec ou une course
perdue ne marque pas le snapshot local comme notifié.
`RideProgressNotificationsService` prépare les messages et leurs destinataires ;
son `RideNotificationRepository` est en lecture seule. Les contrats mobiles,
le ciblage conducteur/passager et les comportements en cas d'erreur restent conservés.
`AutomaticRideEffectsService` orchestre les suites de confirmation seulement après
l'écriture gagnante, hors verrou SQL. Les règlements et contacts d'urgence communs
aux parcours manuels restent reliés par un contrat typé fourni à chaque appel ;
leur logique partagée n'est ni dupliquée ni migrée vers BullMQ dans ce lot.

### Cron, webhooks et workers

Les points d'entrée restent distincts des traitements métier :

| Point d'entrée | Adaptateur | Traitement partagé |
| --- | --- | --- |
| Cron SMS de secours (10 s) | `SmsDeliveryScheduler` | `SmsDeliveryService.tick()` |
| Cron pièces KYC de secours (1 min) | `KycEvidenceScheduler` | `KycEvidenceService.tick()` |
| Cron revue des noms de secours (1 min) | `ProfileNameReviewScheduler` | `ProfileNameReviewService.tick()` |
| Cron annonces de mise à jour de secours (30 s) | `AppUpdateScheduler` | `AppUpdateJobsService.tick()` |
| Files BullMQ existantes | `BackgroundJobHandlers` | Les mêmes quatre `tick()` |
| Réconciliation financière (5 min) | `BookingSettlementScheduler` | Réparation existante avec bail SQL |
| Callback FlexPay réservation | `BookingPaymentWebhookController` | Vérification et règlement existants |
| Webhook Didit KYC | `DiditKycWebhookController` | Signature, synchronisation et archivage existants |

Les quatre cron de secours ne tournent que si `BULLMQ_ENABLED` est désactivé.
Le processus BullMQ ne charge que les modules de services, sans contrôleurs ni
méthodes décorées `@Cron`. `jobs.catalog.ts` conserve les noms et périodes des
files ; `jobs.runtime.ts` reste indépendant des services métier. Redis ne reçoit
toujours que le réveil versionné, pas les données SMS/KYC ; SQL garde les états,
baux et reprises durables. Le worker GPS et les traitements financiers ne sont
pas déplacés vers BullMQ. Aucune nouvelle variable ni migration n'est nécessaire.

Les URL, limites de requêtes et réponses des webhooks sont conservées. Les
adaptateurs HTTP ne mettent pas les callbacks en file avant leur vérification
et ne renvoient pas un succès en cas d'échec du traitement existant.

Les autres commandes restent à extraire progressivement. Pour chaque extraction,
partager le même contexte de transaction ; ne pas ouvrir une connexion indépendante
dans chaque repository.

#### Paiement électronique : frontière transactionnelle

`BookingPaymentsService` porte l'initialisation, le callback et le statut du paiement
de réservation. `BookingPaymentRepository` expose un contexte limité à la réservation
relue sous verrou ; l'adaptateur TypeORM conserve les savepoints de subvention et
les contrôles de concurrence. Les appels fournisseurs, invalidations de cache et
suites de règlement restent hors transaction. La façade garde ses signatures publiques.
Le règlement commun aux autres moyens de paiement reste à extraire ; le callback
financier n'est pas encore déporté dans BullMQ.

#### Extension BullMQ : état réel et suite de la migration

Le worker comprend actuellement quatre files : `sms-marketing-v1`, `kyc-evidence-v1`,
`profile-name-review-v1` et `app-updates-v1`. La dernière prépare les annonces pour
les comptes et les installations anonymes, par lots SQL bornés. L'envoi push reste
assuré par l'outbox de notifications existante, pas par cette nouvelle file.
Les clés uniques SQL empêchent les doubles préparations pendant le chevauchement
des anciens crons et des nouveaux workers. Une erreur de préparation marque le job
en échec sans divulguer sa cause interne ; le prochain passage reprend le travail.
`attempts: 1` reste intentionnel : les reprises métier sont pilotées par SQL et le
balayage suivant, sans seconde politique de relance susceptible de doubler un débit.

Inventaire statique reproductible, sans charger `.env` ni démarrer l'application :

```sh
node scripts/architecture/background-work-inventory.cjs
```

Au 1er décembre 2026, cet inventaire trouve 53 méthodes planifiées, dont les quatre
adaptateurs de repli ci-dessus, et 13 routes POST candidates portant `webhook` ou
`callback`. Deux de ces routes sont des commandes de renvoi, pas des webhooks entrants.
Ce comptage décrit le code décoré, pas l'activité constatée en production.

| Lot restant | Traitements | Conditions avant bascule |
| --- | --- | --- |
| Notifications et maintenance | Outboxes push, reçus, campagnes mobiles, rappels, entretien | Services sans cron, relecture du consentement et des destinataires, déduplication, quotas et lots bornés |
| Finance | Rapprochement paiements, retraits, subventions, crédits, parrainages | Repositories dédiés, baux SQL, écritures comptables atomiques et tests de callback concurrent/rejoué |
| Webhooks | Suites différables Didit/FlexPay/PawaPay | Vérification HTTP inchangée, réception durable et dédupliquée avant acquittement, relance avec relecture SQL ; aucun payload sensible dans Redis |
| Temps réel | Dispatch, expiration des offres, progression GPS | Étude séparée des délais, priorité et reprise ; ne pas ajouter de latence aux transactions d'acceptation ou au tracking |

Les transactions atomiques et les réponses interactives ne deviennent pas des jobs
simplement parce qu'elles sont appelées depuis un cron ou un webhook. Les prochaines
migrations doivent préserver l'idempotence métier, même si BullMQ relivre un travail.
Voir les références BullMQ sur les [Job Schedulers](https://docs.bullmq.io/guide/job-schedulers)
et les [jobs idempotents](https://docs.bullmq.io/patterns/idempotent-jobs).

Avant déploiement de ce lot :

1. Vérifier les tests ciblés PostgreSQL/Redis et les tests d'architecture.
2. Revoir le plan Terraform : ajout des alarmes de la quatrième file et transmission
   du réglage existant `APP_UPDATES_ENABLED`, sans augmentation automatique de capacité.
3. Déployer le worker de la même image immuable avant l'API, comme le prévoit la CI.
   La CI reprend seulement le réglage des annonces de l'API dans le worker ; elle
   ne copie ni les JWT ni tous les secrets API. En l'absence de réglage, les annonces
   restent désactivées. L'ajout de la file n'autorise pas l'envoi d'annonces nouvelles.
4. Vérifier le heartbeat, les quatre files et leurs alarmes avant la bascule API.
   Ne pas déployer la nouvelle API avec un ancien worker ne connaissant que trois files.
5. Pour revenir aux crons, désactiver la bascule API et arrêter les workers concernés
   de façon coordonnée ; ne pas vider Redis ni les outboxes SQL. Ne pas retirer des
   fonctionnalités métier pour contourner un échec de contrôle.

Ces modifications ne déploient rien et ne constituent pas une validation AWS,
mobile native, ni d'un paiement réel de bout en bout.

### Configuration par rôle

`ConfigModule.forRoot('api')` et `ConfigModule.forRoot('worker')` valident les
paramètres de démarrage et exposent une configuration typée sous `runtime`.
Les clés d'environnement existantes restent disponibles, sans nouvelle variable.

- API : port, limitation des requêtes, paramètres PostgreSQL et Redis ; les secrets
  JWT et la connexion au cache sont obligatoires en production.
- Worker : pas de secret JWT requis ni de configuration HTTP de l'API ; pool SQL
  limité à trois connexions, synchronisation du schéma désactivée, BullMQ activé.
- Les contrôles spécialisés BullMQ (TLS, Redis séparé), fournisseurs et politiques
  métier restent dans leurs modules propriétaires.
- Le fichier `.env`, lorsqu'il est utilisé, est celui de la racine du projet,
  indépendamment du dossier de lancement. Le repli vers le dossier parent est
  supprimé. En test, aucun `.env` n'est chargé. Les variables du processus restent
  prioritaires ; ECS continue de les injecter et les lancements PM2 restent compatibles.
- Les erreurs de validation indiquent les noms des variables, jamais leurs valeurs.

### Contrôles des frontières

```bash
npm run test:architecture
```

Ce contrôle analyse les imports NestJS sans démarrer l'application. Il refuse les
cycles directs entre modules, les contournements `forwardRef`, le chargement de
contrôleurs HTTP ou du scheduler historique par les workers, et les dépendances
TypeORM dans les cas d'usage extraits (lectures, création, annulation, décisions et
déclarations d'embarquement/arrivée).
Il vérifie aussi que les repositories de commande n'importent pas de services
de paiement ou de notification externe. Il est exécuté avant les déploiements
ECS et staging. Il ne remplace pas les tests d'autorisation, de concurrence SQL
ou les essais complets mobile et admin.

La suite du découpage concerne les commandes de réservation, les trajets et les
demandes de trajet, puis les fournisseurs globaux de `CommonModule`. Les adresses
des ressources Terraform restent inchangées dans ce lot.

## 🚀 Technologies

- **NestJS** - Framework Node.js
- **TypeORM** - ORM pour PostgreSQL
- **PostgreSQL** - Base de données relationnelle
- **Redis** - Cache et sessions
- **JWT** - Authentification
- **Firebase Cloud Messaging** - Notifications push
- **WebSockets** - Communication en temps réel
- **Docker** - Conteneurisation
- **Swagger** - Documentation API

## 📋 Prérequis

- Node.js 24.22.1 (version fixée dans `.nvmrc` et utilisée en CI)
- Docker et Docker Compose
- PostgreSQL 15+
- Extension PostGIS (v3+) activée sur la base (`CREATE EXTENSION postgis;`)
- Redis 7+

## 🛠️ Installation

1. Cloner le repository
```bash
git clone <repository-url>
cd zwanga-backend
```

2. Installer les dépendances
```bash
npm install
```

**Note:** Si vous rencontrez des erreurs de dépendances peer, le fichier `.npmrc` est configuré pour utiliser `--legacy-peer-deps` automatiquement.

3. Configurer les variables d'environnement
```bash
cp .env.example .env
# Éditer .env avec vos configurations
```
> ☁️ **Base de données managée (Neon, Supabase, etc.)** : définissez simplement `DATABASE_URL=postgres://...` (avec `sslmode=require`). Cette variable remplace `DATABASE_HOST`, `DATABASE_USER`, etc.
> ☁️ **Redis managé (Upstash, etc.)** : utilisez `REDIS_URL=rediss://...`. Dans ce cas `REDIS_HOST/PORT/PASSWORD` sont ignorés.

4. Démarrer les services avec Docker Compose
```bash
docker-compose up -d postgres redis
```

5. Lancer l'application
```bash
# Développement
npm run start:dev

# Production
npm run build
npm run start:prod
```

## 📚 Documentation API

Une fois l'application démarrée, accédez à la documentation Swagger :
```
http://localhost:3000/api/v1/docs
```

## ☁️ Stockage des fichiers (Amazon S3)

L'application supporte le stockage des fichiers multimédias sur Amazon S3 avec modération de contenu automatique via AWS Rekognition.

### Configuration

1. **Stockage S3** : Configurez les variables d'environnement AWS (voir `AWS_S3_SETUP.md`)
2. **Modération de contenu** : Activez AWS Rekognition pour détecter automatiquement le contenu inapproprié

### Fonctionnalités

- ✅ Upload automatique vers S3 (ou stockage local en fallback)
- ✅ Modération de contenu avec AWS Rekognition
- ✅ Détection de contenu explicite, violence, drogues, symboles de haine, etc.
- ✅ URLs présignées pour l'accès sécurisé aux fichiers privés
- ✅ Support des fichiers publics ou privés

Voir `AWS_S3_SETUP.md` pour la configuration détaillée.

## 🗺️ Gestion des localisations (PostGIS)

- Les trajets stockent désormais les points de départ / destination avec des colonnes `geography(Point, 4326)` afin de permettre des recherches géospatiales précises (radius, distances, etc.).
- Assurez-vous que l'extension PostGIS est installée et activée dans votre base :
  ```sql
  CREATE EXTENSION IF NOT EXISTS postgis;
  ```
- Les DTOs `CreateTripDto`, `SearchTripsDto` et `UpdateTripDto` utilisent désormais des champs `[longitude, latitude]` (`departureCoordinates`, `arrivalCoordinates`) pour représenter les points.
- Après mise à jour, exécutez une migration ou, en développement, laissez TypeORM synchroniser le schéma pour ajouter les colonnes `departurePoint` et `arrivalPoint`.
- Les filtres de recherche peuvent inclure des coordonnées + un rayon personnalisé (en km) pour exploiter les requêtes `ST_DWithin`.

## 🏗️ Architecture

### Modules principaux

- **AuthModule** - Authentification JWT, inscription, connexion
- **UserModule** - Gestion des profils utilisateurs et KYC
- **VehicleModule** - Gestion des véhicules
- **TripModule** - Publication et recherche de trajets
- **BookingModule** - Réservations de trajets
- **ChatModule** - Messagerie en temps réel (WebSocket)
- **RatingModule** - Système de notation
- **SubscriptionModule** - Gestion des abonnements
- **NotificationModule** - Notifications push (FCM)
- **AdminModule** - Backoffice admin

## 🔐 Authentification

L'API utilise JWT pour l'authentification. Inclure le token dans les requêtes :

```
Authorization: Bearer <token>
```

## 📝 Variables d'environnement

Voir `.env.example` pour la liste complète des variables.

## 🐳 Docker

Pour démarrer tous les services :
```bash
docker-compose up -d
```

Pour arrêter :
```bash
docker-compose down
```

## 🧪 Tests

```bash
# Tests unitaires
npm run test

# Tests e2e
npm run test:e2e

# Couverture
npm run test:cov
```

## 🚀 PM2 - Gestion des processus

L'application utilise PM2 pour la gestion des processus en production.

### Commandes PM2

```bash
# Démarrer avec PM2
npm run pm2:start

# Arrêter
npm run pm2:stop

# Redémarrer
npm run pm2:restart

# Voir les logs
npm run pm2:logs

# Monitoring
npm run pm2:monit
```

Voir `PM2_GUIDE.md` pour plus de détails.

## 💾 Cache Redis

Le système de cache Redis est configuré pour améliorer les performances :

- **Trips** : Cache de 5 minutes pour les listes et détails
- **Vehicles** : Cache de 10 minutes pour les véhicules
- **Bookings** : Cache de 3 minutes pour les réservations
- **Notifications** : Cache pour les notifications utilisateur

Le cache est automatiquement invalidé lors des opérations de modification (create, update, delete).

## 🔐 Sécurité et Logging

L'application implémente plusieurs mesures de sécurité :

- ✅ **Authentification JWT** : Toutes les routes sont protégées par défaut
- ✅ **Contrôle d'accès basé sur les rôles (RBAC)** : Restrictions par rôle (Admin, Driver, Passenger)
- ✅ **Rate Limiting** : Protection contre les abus et attaques DDoS
- ✅ **Logging complet** : Toutes les requêtes et opérations sont loggées
- ✅ **Validation des entrées** : Validation automatique des DTOs
- ✅ **Modération de contenu** : Détection automatique de contenu inapproprié

Voir `SECURITY.md` pour plus de détails sur la sécurité et le logging.

## Documentation financière

Toute évolution liée aux paiements, aux prix, aux points, aux commissions,
aux remboursements, aux retraits ou au parrainage est documentée dans
[`docs/finance/README.md`](docs/finance/README.md).

## 📄 Licence

UNLICENSED

## Admin : filtres et statistiques serveur

Ces routes utilisent le préfixe API existant (`/api/v1`) et nécessitent le rôle
admin ou super-admin. Elles ne chargent pas d'échantillon de 500/1000 lignes :
les agrégations sont faites dans PostgreSQL.

- `GET /admin/trips?search=&status=&from=&to=&sort=departureDate:asc&page=1&limit=25`
  renvoie toujours `{ trips, total, page, limit }`. Recherche sur l'identifiant,
  le départ, l'arrivée, le nom et le téléphone du conducteur, avant pagination.
- `from`, `to` et `sort=champ:asc|desc` sont aussi pris en charge sur
  `/admin/payments`, `/admin/bookings`, `/admin/trip-requests`, `/admin/kyc`,
  `/safety/admin/reports` et `/support/admin/tickets`. Les champs de tri sont
  limités aux colonnes métier autorisées ; un tri invalide retourne 400.
- `GET /admin/analytics/overview?from=2026-10-01&to=2026-10-31&compare=previous`
  retourne `total`, `byStatus`, `daily`, `completionRate`, `cancellationRate`,
  `popularRoutes`, `drivers`, `previous` et les définitions. `previous` contient
  les mêmes indicateurs sur la période immédiatement précédente, de même durée.
- `GET /safety/admin/reports/stats?from=&to=` retourne `total`, `byReason`,
  `byStatus`. Les listes KYC et signalements gardent leur `total` même si la page
  demandée ne contient aucun élément.
- `GET /admin/payments/stats?from=&to=&groupBy=day|provider|operator` retourne
  les comptes, `successRate`, les `volumes` par devise, `groups`,
  `failuresByOperator` et `pendingPayouts` (âge depuis la création, pas depuis
  la dernière vérification). Opérateur non enregistré : `unknown`.
- `GET /admin/ratings/stats` (alias `/admin/evaluations/stats`) retourne la
  moyenne réelle, la distribution 1–5 et les statistiques/classements des trajets.
  Une absence de note donne `null`, jamais une estimation.
- `GET /admin/promotions/stats` retourne les conducteurs, l'activité et les
  récompenses de parrainage/fidélité enregistrées. Les codes promotionnels de
  démonstration présents dans l'interface ne constituent pas un programme réel.
- `GET /admin/search?q=` retourne `users`, `trips`, `payments`, `tickets`, chacun
  avec `{ items, total }` (maximum 10 résultats par type). Requête de 2 à 160
  caractères ; recherche téléphonique à partir de 3 chiffres. Aucun secret ou
  payload brut de prestataire n'est exposé.
- `POST /admin/bookings/bulk-status` : `{ "ids": ["uuid"], "status": "cancelled" }`.
  Statuts autorisés : `accepted`, `rejected`, `cancelled` ; `reason` facultatif.
- `POST /safety/admin/reports/bulk-status` : `{ "ids": ["uuid"], "status": "resolved" }`.
  Statuts : `under_review`, `resolved`, `dismissed` ; `adminNotes` facultatif.
  Ces deux opérations acceptent 1 à 50 UUID uniques, appliquent les règles métier
  existantes et retournent `{ results, total, succeeded, failed }`. Chaque ligne
  est indépendante : ne pas réexécuter tout le lot en cas de réussite partielle.
- `GET /admin/stores/syncs?limit=100` reste accepté ; 101 est refusé.

Dates : `from` est inclusif. `to=YYYY-MM-DD` inclut toute cette journée UTC ;
un `to` ISO avec fuseau est exclusif. Les listes sans dates gardent tout
l'historique. Les statistiques portent par défaut sur les 30 derniers jours
UTC, jour courant inclus, avec un maximum de 366 jours. La série des trajets
regroupe leur **date de création** et leur **statut actuel** ; ce n'est pas un
journal des événements d'annulation. Les ratios sans population sont `null`.
Les montants de devises différentes ne sont jamais additionnés.

Migration additive et réversible : `AdminAnalyticsIndexes1780000114000`.
Elle ajoute des index de lecture, sans changer les données. Sur de très grosses
tables, préparer les mêmes index avec `CREATE INDEX CONCURRENTLY` hors transaction
avant la migration ; les délais de verrouillage sont bornés. Aucune migration
de production n'est exécutée par les tests.

Les nouvelles routes sont documentées dans Swagger. Leur branchement dans les
pages du dépôt `zwanga-admin` est distinct : les anciennes réponses restent
compatibles, mais le frontend doit appeler ces routes pour abandonner ses calculs
sur échantillon. Les styles de l'admin ne sont pas modifiés.

## Zones opérationnelles et géofencing (observation)

Appliquer `OperationalZones1780000131000` et `ZoneRuntimeSettings1780000132000`
via le processus habituel, puis activer la surveillance dans la page Zones
avec un compte super admin. Aucune variable d'environnement ni redémarrage
n'est nécessaire pour changer ce réglage. Désactivé par défaut, le worker lit
uniquement l'état du module sans traiter de trajet. Les tests ne touchent
ni AWS ni la base applicative. Les nouveaux index sur `trips` et `trip_requests`
sont créés sous transaction avec délai limité : prévoir une fenêtre adaptée
sur les grosses bases. Cette fonctionnalité ne bloque jamais les demandes.

Routes (authentification obligatoire) :

- `GET /admin/zones/status` : activation et présence du schéma.
- `PUT /admin/zones/settings` : `{enabled,version}` (super admin). Réglage partagé
  entre les instances, changement audité et conflit 409 si la version a changé.
  Effet au prochain cycle (5 s environ), sans cache local. Les zones et leur
  historique restent accessibles pendant la pause. Un traitement déjà commencé
  termine avant la désactivation ; aucune nouvelle observation après sa validation.
  L'ancienne variable `GEOFENCING_ENABLED` est ignorée et peut être supprimée.
- `GET /admin/zones`, `/admin/zones/assignments`, `/admin/zones/events` :
  `{items,total,page,limit}`, 20 par défaut, maximum 100.
- `POST /admin/zones` : `name`, `description`, `active`, `priority`, `geometry`.
- `PUT /admin/zones/:id` : mêmes champs et `version` lue, sinon conflit 409.
- `GET /admin/zones/:id/audit` : auteur, version et date ; les snapshots complets
  des contours sont conservés en base. Désactivation plutôt que suppression.

Lecture administrateur, écriture super administrateur. GeoJSON `Polygon` ou
`MultiPolygon` WGS84 `[longitude,latitude]`, au plus 5 000 points et 100 anneaux.
Contours fermés, non vides et valides ; intersections incorrectes refusées.
Zones polaires et traversée de l'antiméridien non prises en charge. Dans
`zwanga-admin`, `/zones` utilise ces données réelles et non des communes fictives
ou un échantillon de 500 trajets. Import GeoJSON (Feature unique acceptée) et
aperçu des contours sans fond cartographique. Importer des limites vérifiées.

Observateur asynchrone toutes les 5 secondes, verrou PostgreSQL entre instances,
lots de 200 trajets et 200 demandes maximum, rotation par dernier contrôle.
Objets actifs ou modifiés dans les dernières 24 h seulement : aucun import
rétroactif de tout l'historique. Consulter `checkedAt` pour la fraîcheur.
Départ et arrivée attribués séparément, frontières incluses. Chevauchements :
priorité décroissante, surface croissante puis UUID. Hors couverture : zone
nulle et trajet toujours autorisé. Les attributions des objets encore suivis
sont recalculées après modification des zones ; les archives restent inchangées.

Les alertes concernent la sortie de **toutes les zones actives**, pas le passage
entre deux zones couvertes. Pour un trajet en cours, elles exigent trois GPS
conducteur distincts sur au moins 20 s, avec précision <= 35 m, âge <= 45 s et
intervalle <= 30 s. Tolérance de frontière : 50 m + précision GPS. Le retour
demande la même confirmation. Aucun GPS antérieur à une modification de zone
n'est reclassé sous les nouvelles limites. État persistant et événements
dédupliqués après redémarrage. Sans GPS fiable, sans zone active ou en panne
Redis, aucune sortie n'est déduite : absence d'alerte ne signifie pas couverture.

Alertes affichées dans l'admin, actualisées toutes les 15 s ; aucun push
automatique. Dispatch, paiement, embarquement et dépose automatiques inchangés.
Le module ne remplace pas la localisation mobile en veille. La capacité pour
1 000 trajets reste à mesurer en staging (retard d'observation, CPU et SQL).

Tests PostGIS sur un cluster temporaire loopback, sans chargement du `.env` :

```powershell
$env:ZONES_TEST_POSTGRES_BIN='C:\Program Files\PostgreSQL\18\bin'
node node_modules/jest/bin/jest.js --runInBand src/zones
```

Sans cette variable, les tests PostGIS sont explicitement ignorés, contrairement
aux tests unitaires. Le cluster temporaire est supprimé après la suite.
