# Audit du backend Zwanga avant déploiement — 23 décembre 2026

## Suivi des correctifs locaux

Les contrôles locaux ont été repris après l’audit. Les observations AWS et
les erreurs décrites dans le rapport initial ci-dessous correspondent au
candidat avant correction. Aucun changement de production n’a été appliqué.

| Point | État du candidat corrigé |
| --- | --- |
| 01 | Verrouillage npm corrigé, Axios 1.23.0, protobufjs 7.6.6 et versions corrigées de semver, y compris sous PM2. Installation propre isolée et installation locale sans scripts. Les deux audits npm, production et complet, indiquent zéro alerte au moment du contrôle. |
| 02 et 03 | `GuestRideEventsModule` partagé par les réservations et le suivi. L’export de Réservations reste limité à son service. Les six suites en échec passent avec les contrôles de tarif, places, notification, cache et confirmation invité. Précision sur le point 03, le chemin historique utilise un troisième argument indéfini et le drapeau invité. Les contrôles de transaction supplémentaires concernent le chemin séquentiel. |
| 04 | Verrou de session sur le lanceur de production, délais et reprise par migration. `1780000181000` isole la reprise des réservations et la validation de la contrainte. `1780000182000` construit quatre index en concurrence. Le test PostgreSQL 18 insère une notification depuis une seconde connexion avant le commit du support avec un délai de verrou de 250 ms. Il recrée un index invalide, bloque le deuxième lanceur et vérifie huit migrations puis zéro à la relance. |
| 05 | Hors activation explicite de `GUEST_RIDES_ENABLED`, la création d’une demande ou réservation avec un nouveau contact invité retourne 503. Le flux personnel est conservé. En cas d’activation, vérifier l’origine HTTPS `ZWANGA_PUBLIC_WEB_URL` (par défaut `https://zwanga-app.com`), la page `/invite`, les canaux SMS et WhatsApp et le code à usage unique. L’indicatif doit figurer dans `OTP_PUBLIC_COUNTRY_CODES`, par défaut +243, à la création et à l’envoi. |
| 05, conservation | Le nettoyage horaire fonctionne même quand les invitations sont désactivées. Les coordonnées des invités des réservations et demandes terminées sont supprimées après 30 jours d’inactivité, par lots de 500 par table. L’identifiant invité et l’horodatage du consentement sont conservés. Une demande liée à une réservation active ou récemment terminée est protégée. Cette durée reprend celle du téléphone d’accès et doit être confirmée avant mise en production. |
| 06 et 10 | Coordonnées de découverte sur une grille de 0,005 degré. La sélection PostGIS et le suivi après affectation conservent leur précision. Les lectures simultanées d’une même demande par un même propriétaire sont partagées sur une instance, sans cache des résultats achevés. Le plafond de 12 lectures reste en place. |
| 07 et 08 | Bascule BullMQ et synchronisation des stores inchangées. Aucun changement de taille ni de redondance. Répéter une restauration hors production et mesurer la capacité avant de décider du passage multi-zone ou d’un deuxième worker. |
| 09 et 11 | Les tests de staging et production n’ont plus OIDC. Les actions des quatre workflows modifiés sont épinglées. Cloud Run et Lightsail nécessitent chacun une activation manuelle explicite. Swagger est limité aux environnements development et test. |

### Compatibilité des transports et vérifications après correction

La mise à jour d’Axios a révélé une incompatibilité lors des tests du proxy.
Dans la version 1.23.0, l’option `proxy: false` remplace l’agent HTTPS doté
de `proxyEnv` par un agent direct. Le proxy de test ne recevait plus de
CONNECT. Les transports OTP et marketing laissent maintenant l’agent natif
gérer le tunnel lorsque le proxy est configuré. Ils refusent une résolution
DNS directe du prestataire dans ce mode. Les processus enfants des simulations
de traçage n’acceptent désormais que des connexions en boucle locale.

| Vérification locale | Résultat |
| --- | --- |
| Compilation et politiques | Node 24.22.1, TypeScript et compilation NestJS réussis. Les points d’entrée de l’API, du worker et des migrations sont présents. Les 17 contrôles de dépendances, 35 d’architecture, 122 tests unitaires des scénarios de charge et 87 contrôles CI et infrastructure passent. Le contrôle Linux des fins de ligne a été exécuté sous WSL. Le journal d’infrastructure est conforme. |
| Régressions du candidat et HTTP | 478 tests ciblés réussis. La suite générale ultérieure a détecté quatre suites en échec, trois sur le proxy et une sur les assertions de précision de la carte. Après correction, les quatre suites et celle du service OTP passent ensemble, soit 58 tests. |
| Migrations et courses | 229 tests réussis dans six suites dont PostgreSQL et PostGIS. Nouvelle vérification des quatre tests des migrations et des invités avec un index invalide réel et des coordonnées actives, récentes puis échues. |
| Attribution et files | 8 tests BullMQ réussis sur Redis jetable. Sur les 207 tests d’attribution, 203 réussis au premier passage, puis 3 scénarios mobiles réussis avec le dépôt client, un serveur HTTP local et une simulation FCM. Le test de charge reste désactivé. |
| Temps réel | La déclaration d’embarquement d’un invité et la passerelle Nest partagent les événements. Le test vérifie la salle de la réservation et l’absence de notification d’invité pour un trajet personnel. |
| Reprise finale | Les 13 suites du dernier lot ont réussi ensemble, soit 171 tests. Elles incluent aussi la politique du transport marketing après adaptation de l’assertion du proxy, les migrations pawaPay sur PostgreSQL jetable et les contrôles d’accès. Les derniers résultats conservés par Jest ne signalaient plus d’échec pour les 486 fichiers de la sélection générale de la copie temporaire. Le test des fichiers suivis par Git a été exécuté séparément dans le dépôt. |

Les lots se recoupent. Ces résultats incluent des reprises ciblées et ne
constituent pas une exécution unique de la CI de livraison. Les tests de
transport ne prouvent pas la délivrance d’un message en production.

### Avant la livraison

1. Inclure les modifications locales et les nouveaux fichiers dans le candidat de fusion, dont les migrations, le lanceur et les modules partagés. Confirmer la révocation des secrets exposés, y compris la clé Apple.
2. Comparer les 18 migrations supplémentaires du code par rapport à `be4ba0b` à l’historique réel. Répéter sur une base restaurée et représentative. Vérifier la cohérence des rôles et les index invalides avant et après. Les requêtes suivantes ne renvoient aucune donnée utilisateur.

   ```sql
   SELECT "timestamp", name FROM typeorm_migrations ORDER BY "timestamp" DESC LIMIT 20;
   SELECT count(*) AS incoherences FROM users
     WHERE "isDriver" IS DISTINCT FROM (role::text = 'driver');
   SELECT indexrelid::regclass FROM pg_index WHERE NOT indisvalid;
   ```

3. Contrôler le résultat CI sur Ubuntu ARM64, la configuration ECS et les dépendances avant le déploiement. Garder la bascule BullMQ et l’ouverture des invitations séparées de la livraison. Se référer au [journal de livraison](../../infra-aws/docs/CHANGELOG.md) pour le retour arrière.
4. Après stabilisation, comparer les bilans `HTTP_CLIENT_ERRORS` sur des fenêtres de trafic similaires. Ils regroupent les 4xx par méthode, modèle de route et statut avec 128 groupes par minute et par instance, plus le surplus. Les routes inconnues sont regroupées sous `unmatched`. Les compteurs en mémoire peuvent perdre la dernière minute lors d’un arrêt.
5. Pour la carte, observer `REQUEST_MAP` en préproduction avec le niveau de journalisation approprié. Les durées incluent les lectures du service. Le volume mesure le JSON des véhicules proposés à l’émission. Vérifier séparément le temps d’attente du pool SQL, le trafic réseau et la latence sous charge.

---

## Rapport initial avant correction

**Décision • Suspendre la livraison de ce candidat.** Les services en place sont sains au moment du contrôle. La livraison s’arrêterait avant les migrations. Le contrôle d’architecture et l’audit npm échouent déjà sur des fichiers de `9561144`. La recette du candidat complet reproduit aussi 27 échecs Jest dans six suites. Aucune panne généralisée de production ne ressort de ces échecs locaux.

## Versions et périmètre

| Version | Preuve et portée |
| --- | --- |
| [Branche release](https://github.com/GroupeBH/zwanga-api/commit/be4ba0bf6c5df466aa969795da800ca38f566d50) | GitHub indique une livraison ECS et un contrôle de secrets réussis pour `be4ba0b`. La liste des migrations finit à `1780000164000`. La table de suivi de RDS n’a pas été consultée. |
| [Dernier commit du candidat](https://github.com/GroupeBH/zwanga-api/commit/9561144927d4a5794cfbbbbc84c03547caa0d115) | Branche `LAB-8-Mettre-en-place-le-parrainage-dans-la-plateforme`. Contrôle de secrets réussi sur le push. GitHub signale une divergence de six commits côté candidat et quatre côté release. La comparaison de la base commune `6520221` avec release ne liste aucun fichier différent. |
| Candidat audité | Commit `9561144` et 73 fichiers indexés, 2 156 lignes ajoutées et 215 retirées. Les 12 premières migrations supplémentaires sont dans le commit. Les 4 suivantes, jusqu’à `1780000180000`, sont indexées. Tester le résultat final de fusion avant de livrer. |

Le contrôle couvre NestJS, PostgreSQL, Redis/BullMQ, les scripts de livraison, Terraform et les métriques AWS. Aucun déploiement, changement de configuration distante, test d’intrusion, test de charge en production, envoi métier ou paiement réel. Aucun test sur appareil physique ni appel aux prestataires métier réels. Les numéros de ligne désignent le candidat analysé.

## Blocages de livraison

### 01 — Élevée • Dépendance de production et contrôle npm

La version verrouillée d’`axios` (1.20.0) (`package-lock.json:9194`) entre dans la plage signalée par [GHSA-6746-99mh-37fc](https://github.com/advisories/GHSA-6746-99mh-37fc). Les audits npm avec et sans dépendances de développement renvoient le code 1 au seuil élevé. Le workflow s’arrête à cette étape si les contrôles antérieurs passent (`.github/workflows/deploy.yml:89`). Le constat concerne la dépendance installable. L’exposition du chemin d’exécution en production n’a pas été démontrée.

**Action** • Actualiser Axios vers une version compatible corrigée, au minimum 1.21.0 pour cet avis, régénérer le verrouillage, refaire une installation propre et rejouer les intégrations HTTP. Trois entrées modérées accompagnent l’alerte élevée. Elles concernent `protobufjs` 7.6.5, `semver` et son parent `pm2` 7.1.1 (`package-lock.json:15475,15325,15216`). Vérifier les versions transitives avec [l’avis protobufjs](https://github.com/advisories/GHSA-vr58-973w-rrxh) et [l’avis semver](https://github.com/advisories/GHSA-rfgr-cjwv-66j6). Examiner la compatibilité de PM2 avant tout changement majeur.

### 02 — Bloquant CI • Contrat public du module Réservations

`src/bookings/bookings.module.ts:163` exporte `BookingsService` et `GuestRideEvents`. Le test `test/architecture/module-boundaries.test.cjs:156-162` attend uniquement le premier. Les deux lignes contradictoires sont déjà présentes dans `9561144`. L’assertion sur les cycles précède celle sur les exports et réussit. La panne du test ne démontre aucun cycle.

**Action** • Décider explicitement du contrat de diffusion entre réservations et suivi. Le consommateur existe dans `src/tracking/tracking.gateway.ts:61`. Préférer un module d’événements partagé si l’export unique est intentionnel. Sinon, documenter l’export autorisé et tester le branchement réel du suivi. Conserver les assertions d’architecture. La CI exécute ce contrôle à `.github/workflows/deploy.yml:81`.

### 03 — Bloquant CI • Tests métier du candidat indexé

Les assertions suivantes nécessitent une correction ou une confirmation sur le parcours réel.

- **Interruption conducteur** — `src/trips/trips.service.spec.ts:1097-1112` attend quatre arguments. `src/trips/trips.service.ts:1914` transmet aussi les deux arguments optionnels. Couvrir les cas avec et sans invité.
- **Notifications et invitation** — `src/notifications/driver-action-notifications.spec.ts:387-421` attend deux paramètres SQL alors que le contrôle de l’offre en utilise trois (`src/notifications/notifications.service.ts:1238-1239`). Le double de service ne fournit pas non plus le cache utilisé après une acceptation (`src/bookings/bookings.service.ts:488-493`). Vérifier le rejeu sans deuxième notification et le refus d’une offre périmée.
- **Arrêt anticipé et places** — le gestionnaire simulé dans `src/bookings/passenger-interruption-fare.spec.ts:11-35` ne fournit pas `update`. La libération des places appelle cette opération après la dépose (`src/bookings/bookings.service.ts:763`, `src/bookings/release-dropoff-seats.ts:11-25`). Tester le tarif, les places et la conservation du paiement dans une seule transaction. Ce résultat ne prouve pas une erreur de prix en production.
- **Prix de la demande acceptée** — `src/trip-requests/trip-request-price.spec.ts:142-149` attend un appel à deux arguments. La création de la réservation transmet aussi les contrôles transactionnels et le statut invité (`src/trip-requests/trip-requests.service.ts:1800-1823,2059-2083`). Conserver la vérification des prix, y compris les courses gratuites.
- **Négociation et réponse au passager** — `src/bookings/booking-price-proposal.spec.ts:53-70` et `src/bookings/booking-response-outbox.spec.ts:17-27` omettent aussi le service de cache. Vérifier la déduction de la subvention une seule fois, le recalcul du tarif et l’unicité de la réponse dans la transaction.

Sur les 27 échecs, 15 concernent le gestionnaire simulé de la dépose, 6 le cache et 6 le nombre d’arguments ou de paramètres SQL. Vérifier les effets en base et le contrat attendu avant de modifier les assertions. Rejouer ces six suites et le job CI complet (`.github/workflows/deploy.yml:97-98`).

## Fiabilité et performance avant bascule

### 04 — Élevée pour la disponibilité • Migrations sur les tables actives

Le mode TypeORM est `each`. Les délais ordinaires de l’API ne s’appliquent pas à la CLI de migration (`src/database/typeorm-options.ts:113-134,196`). Les migrations `1780000175000` à `1780000180000` ne fixent pas elles-mêmes de délai local de verrouillage. Les index ordinaires sur `trip_requests`, `bookings` et `notifications` et la reprise de données sur `bookings` peuvent faire attendre les écritures. Voir `src/database/migrations/1780000175000-GuestTripRequests.ts:5-9`, `1780000176000-GuestBookings.ts:5-12`, `1780000177000-GuestRideAccess.ts:24` et `1780000179000-RescueSupport.ts:9-14`.

**Reproduction locale** • Deux connexions PostgreSQL 18 sur une base jetable. La première a exécuté `RescueSupport1780000179000.up` et gardé sa transaction ouverte pour observer le verrou. La seconde a tenté une écriture dans `notifications` avec une attente maximale de 250 ms. Le verrou `ShareLock` a été observé, l’écriture a expiré après 266 ms (SQLSTATE `55P03`) et la même écriture a réussi après validation de la transaction. Cette expérience vérifie le conflit de verrous. Sa durée est imposée par le test et ne prédit pas la durée réelle du déploiement.

**Action** • Mesurer une répétition sur un volume représentatif, borner les attentes, séparer les index coûteux si nécessaire, vérifier les index invalides après interruption et empêcher les exécutions concurrentes. Le projet fournit un modèle en `1780000174000-MarketingDateIndexes.ts:12-40`. Voir [les contraintes PostgreSQL des index concurrents](https://www.postgresql.org/docs/18/sql-createindex.html). Contrôler aussi les rôles existants avant la validation de la contrainte utilisateur (`1780000172000-MarketingManager.ts:63-69`). En cas d’échec, certaines migrations financières sont irréversibles par conception. Prévoir un retour à l’image compatible et une correction en avant.

### 05 — Élevée si le parcours invité est annoncé • Activation incomplète

Le modèle ECS API préparé ne référence ni `GUEST_RIDES_ENABLED` ni `ZWANGA_PUBLIC_WEB_URL`. La livraison et le code d’accès dépendent du premier. L’URL publique utilise un domaine par défaut (`src/guest-rides/guest-delivery.ts:37-45`, `src/guest-rides/guest-access.ts:35-39`). La création d’une demande ou réservation peut déjà enregistrer un invité (`src/trip-requests/trip-requests.service.ts:295,372`, `src/bookings/commands/create-booking.service.ts:54-55,210`).

**Action** • Garder le parcours masqué ou bloqué à la création tant que le lien web `/invite`, les deux canaux de livraison, le code et l’expiration n’ont pas été validés ensemble. Vérifier la rétention séparément. La purge horaire s’interrompt aussi si la fonctionnalité est désactivée (`src/guest-rides/guest-delivery.ts:74-81`). Le nettoyage à 30 jours vise le téléphone de `guest_ride_access`. Aucune purge équivalente du nom et du téléphone d’origine dans les champs JSON `guestPassenger` de `bookings` et `trip_requests` n’a été identifiée dans les chemins examinés. Définir la durée de conservation des données invité et tester la purge même si les envois sont coupés.

### 06 — Moyenne • Capacité du suivi et attribution des erreurs HTTP

La carte d’une demande active programme une relecture toutes les dix secondes avec un plafond local de 12 lectures simultanées et une surveillance de 75 secondes. Chaque mise à jour active lit la demande puis les candidats. Un maximum de 500 véhicules est envoyé. Les signatures évitent une partie des émissions, mais la lecture précède la comparaison (`src/trip-requests/request-map.gateway.ts:37-93`, `src/trip-requests/request-search-map.ts:19-47`). Par exemple, 100 abonnements continus représenteraient environ 10 actualisations par seconde et de l’ordre de 20 lectures SQL par seconde si les deux requêtes sont exécutées à chaque fois. C’est une projection, sans mesure de saturation.

**Action** • Mesurer le temps de requête, les attentes du pool, les actualisations reportées et le volume par socket en préproduction. Ajouter un compteur par modèle de route et code HTTP, avec cardinalité bornée, sans identifiant ni corps de requête. Le filtre actuel privilégie les erreurs serveur (`src/common/filters/api-exception.filter.ts:54-63`). Ne pas assimiler chaque 4xx à une panne utilisateur.


### 07 — Moyenne • La bascule BullMQ et les envois métier sont distincts

Le worker est démarré. Il programme les sept files et appelle leurs gestionnaires indépendamment des drapeaux de l’API (`src/background-jobs/jobs.catalog.ts:2-10`, `jobs.runtime.ts:99-121,177-189`, `jobs.handlers.ts:22-35`). Sur l’API, `BULLMQ_ENABLED=false` conserve les crons de repli concernés. Les imports Stores ont une commande dédiée. La planification des imports dépend en plus de `STORE_SYNC_ENABLED` (`src/store-management/store.config.ts:7-27`, `store.scheduler.ts:15-20`).

**Impact** • Une tâche manuelle du store peut être prise par l’API ou par le worker lorsque les deux tournent et que les autres conditions métier sont remplies. Les baux SQL et `SKIP LOCKED` protègent la prise d’une ligne (`src/store-management/store.repository.ts:72-107`). Une erreur de plateforme interceptée par `StoreWorker.tick` peut cependant laisser un réveil BullMQ techniquement réussi (`src/store-management/store.worker.ts:82-114`). Un compteur de files à zéro ne valide donc ni un import ni une livraison SMS.

**Action** • Contrôler les traitements SQL en attente avant mise à jour, les exécuteurs et les résultats métier après. Pour une transition progressive, réserver un essai à un import manuel de lecture en préproduction. Basculer d’abord le repli Stores seul, vérifier l’unicité, puis évaluer la bascule globale séparément. La bascule globale entraîne aussi les Stores, même si leur option séparée est à faux. Ne pas coupler la livraison à l’activation de la synchronisation automatique ou de Didit. Les invitations de passagers restent gérées par des crons NestJS (`src/guest-rides/guest-delivery.ts:39,74`).

### 08 — Moyenne • Continuité de service et restauration

L’API dispose de deux tâches. Le worker n’a qu’une tâche et la base RDS est mono-zone. Une interruption du worker peut retarder le travail exclusif aux files. Un incident sur la base affecte l’API et les traitements de fond. RDS est privée, chiffrée, protégée contre la suppression, avec sept jours de sauvegardes. Dernier point restaurable observé le 23 décembre à 06 h 58 min 51 s à Kinshasa. Les deux groupes Valkey sont disponibles, chiffrés, avec deux nœuds chacun et bascule multi-zone.

**Action** • Répéter une restauration hors production et chronométrer la remise en service. Évaluer RDS multi-zone et un deuxième worker si le délai métier le justifie, avec test de dédoublonnage et du budget de connexions. Aucun essai de bascule ni de restauration réelle dans cet audit.

## Sécurité et confidentialité

### 09 — Moyenne • Séparation des droits de livraison

Le workflow de production donne `id-token: write` au job unique qui installe les dépendances, lance les tests et publie l’image. La configuration des identifiants AWS arrive plus tard, mais la permission de demander un jeton existe dès le début du job. Plusieurs actions sont référencées par étiquette (`.github/workflows/deploy.yml:9-11,28-37,127-144`). Deux autres chemins de livraison restent dans le dépôt, Cloud Run sur push vers `master` et Lightsail sur invocation manuelle (`.github/workflows/gcloud.yml:1-7`, `.github/workflows/main.yml:1-6`). Leur utilisation effective n’a pas été établie.

**Action** • Séparer les tests du job protégé de livraison, limiter la permission OIDC à ce dernier et fixer les actions externes par SHA complet après revue. Recenser les utilisateurs des anciens workflows puis retirer ceux qui sont obsolètes. Voir les [recommandations de GitHub Actions](https://docs.github.com/en/actions/reference/security/secure-use).

### 10 — À valider avant ouverture • Confidentialité de la carte

La carte est réservée au propriétaire de la demande, vérifie l’éligibilité, écarte les refus et limite par défaut la fraîcheur des positions à 60 secondes. Les marqueurs sont propres à la demande. Les coordonnées transmises sont cependant précises avant l’affectation du conducteur, jusqu’à 500 véhicules. Le serveur lit directement latitude et longitude et les transmet dans `vehicles`. L’arrondi des anciens groupes ne protège pas ce tableau (`src/trip-requests/request-search-map.ts:19-47,59-87`, `request-map.gateway.ts:67-86`).

**Action** • Confirmer que l’accord du conducteur couvre ce niveau de précision avant acceptation. Sinon, généraliser les positions côté serveur jusqu’à l’affectation. Tester la fin d’accès en cas de refus, expiration, changement d’affectation ou déconnexion. Ce point relève de la minimisation des données. Aucun accès hors de la demande autorisée n’a été démontré.

### 11 — Faible • Documentation de l’API

Swagger est monté sans condition d’environnement dans `src/main.ts:240-274`. L’accessibilité publique réelle dépend aussi des règles en amont et n’a pas été testée. Restreindre l’interface et le schéma aux destinataires prévus.

### Contrôles à conserver

- Préfiltrage, JWT, limitation de débit et rôles en gardes globales (`src/app.module.ts:137-153`), validation stricte des champs, proxy de confiance explicite et configuration CORS (`src/main.ts:174-199,219`).
- `X-Powered-By` supprimé, `nosniff`, réponses authentifiées et parcours sensibles marqués `private, no-store` (`src/common/http-security.ts:9-26`). Processus final de l’image sous l’utilisateur `node` (`Dockerfile:41`).
- Worker séparé avec liste de paramètres autorisés (`infra-aws/background-jobs.tf:43-65`), contrôle de non-éviction Redis, messages techniques versionnés, traitement métier durable en SQL. Le test de bout en bout vérifie aussi l’absence de données personnelles dans les tâches des files inspectées.
- Les contrôles de secrets portent sur les fichiers et l’historique accessibles. Ils ne prouvent pas la révocation des clés déjà exposées hors Git. Confirmer la rotation de la clé privée Apple mentionnée dans `infra-aws/docs/CHANGELOG.md:1312,1350` et de tout secret encore actif divulgué dans un terminal ou une conversation. Voir les [consignes de GitHub sur la révocation des secrets exposés](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository).

## Production observée en lecture seule

Instantané du 23 décembre, région `eu-central-1`. Les révisions enregistrées servent de modèles pour le prochain déploiement. Les références SSM contrôlées et leurs valeurs actuelles ne garantissent pas les valeurs chargées au démarrage d’une tâche ancienne.

| Élément | Observation |
| --- | --- |
| API ECS | 2 tâches sur 2 en révision 52. Deux cibles ALB saines. Sonde `/health/live`, code attendu 200. La révision active n’injecte pas `TRUSTED_PROXY_CIDRS`. La révision 53 l’injecte directement avec les plages des sous-réseaux de l’ALB. |
| Worker ECS | 1 tâche sur 1 en révision 7. Modèle disponible en révision 8. `BULLMQ_ENABLED=true` dans les deux définitions du worker. |
| API et Stores | Paramètre API `BULLMQ_ENABLED=false`. `STORE_IMPORTS_BULLMQ_ENABLED` absent de la révision 52 et à `false` dans la 53. `STORE_MANAGEMENT_ENABLED=true`, `STORE_SYNC_ENABLED=false`. Les sept files sont surveillées. |
| Canaux | `SMS_MARKETING_ENABLED=true`. `DIDIT_ADMIN_REVIEW_ENABLED=false` et `DIDIT_KYC_ARCHIVE_ENABLED=false`. L’absence d’activité SQL métier n’a pas été vérifiée. |
| Invitations | `GUEST_RIDES_ENABLED` et `ZWANGA_PUBLIC_WEB_URL` absents. Domaine par défaut `https://zwanga-app.com`. Le modèle référence des paramètres Keccel et Infobip. La validité des identifiants, les autorisations et la livraison au téléphone restent à contrôler. |
| Paiements | Les trois options pawaPay d’encaissement, retrait et remboursement sont désactivées. Conserver FlexPay principal et pawaPay en bac à sable. Aucun callback fournisseur réel testé. |
| OTP publics | Pas de surcharge relevée sur la future définition. Les valeurs par défaut du candidat sont `+243` et 10 numéros distincts par IP sur une heure (`src/otp/public-otp.policy.ts:6-17,35-40`). Vérifier que ce périmètre couvre les utilisateurs attendus. La messagerie invité suit un circuit séparé (`src/messaging/messaging.service.ts:60-76`). |
| Surveillance | 40 alarmes consultées en état OK, dont 17 BullMQ. Une souscription SNS confirmée. Réception effective d’une alerte non testée. |

### Mesures de production

Fenêtre de 24 heures du 22 au 23 décembre 2026 à 06 h 55, heure de Kinshasa. La semaine de comparaison commence le 16 à la même heure. Les mesures portent sur les versions en service. Les performances du candidat sous charge restent à mesurer.

| Mesure CloudWatch | Résultat et interprétation |
| --- | --- |
| Trafic | 1 100 requêtes sur 24 h. Pic de 89 requêtes en cinq minutes. Volume trop faible pour conclure à une capacité de 1 000 utilisateurs simultanés. |
| Temps de réponse des cibles | Moyenne 24,2 ms, médiane 12,1 ms, p95 78,1 ms, p99 239,4 ms. Le plus haut p95 sur un intervalle de cinq minutes atteint 697 ms le 22 à 10 h 05. La métrique mesure l’attente jusqu’au début des en-têtes de réponse de la cible. Voir la [définition AWS de TargetResponseTime](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/load-balancer-cloudwatch-metrics.html). |
| Codes HTTP sur 24 h | 674 réponses 2xx, 16 réponses 3xx, 410 réponses 4xx des cibles, soit 37,3 % du nombre de requêtes. Aucun échantillon 5xx ALB ou cible ni d’erreur de connexion à la cible. Les journaux d’accès ALB sont désactivés et la recherche agrégée sur `statusCode` dans les logs ECS n’a pas permis de répartir les 4xx. |
| Tendance sur sept jours | 19 842 requêtes, 7 109 réponses 4xx des cibles (35,8 %). Cinq réponses 502 générées par l’ALB, deux le 16 et trois le 18. Deux réponses 5xx des cibles le 17 vers 15 h 10. Les p95 quotidiens sont compris entre 62,6 et 152,9 ms. Ces données ne suffisent pas à calculer la disponibilité vécue par les utilisateurs. |
| Tâches ECS | Maximum CPU et mémoire de l’API de 40,33 % et 27,15 %. Maximum CPU et mémoire du worker de 3,38 % et 10,25 %. |
| RDS | Maximum CPU de 13,48 %, 20 connexions au pic et minimum de mémoire disponible de 600 Mio environ. |
| BullMQ | 1 440 signaux de vie sur les 288 intervalles de cinq minutes. Maximum de `FailedJobs` et de `OldestWaitingSeconds` à zéro sur les sept files. Consulter également les résultats des opérations en base. |

**Priorité d’observation** • Distinguer les réponses attendues des erreurs d’authentification, de validation, de routage et de quota. Relever les codes 401, 403, 404, 409 et 429 par modèle de route, puis comparer avant et après livraison sur des fenêtres de trafic comparables. Écarter les URL brutes, identifiants et jetons des métriques.

## Vérifications locales et limites

Les campagnes se recouvrent. Les totaux ne doivent pas être additionnés. Les tests réseau utilisaient des services temporaires limités au poste et des prestataires simulés.

| Campagne | Résultat |
| --- | --- |
| Types et compilation | TypeScript sans émission, projet et configuration de build réussis avec Node 24.11.0 du poste. Compilation NestJS réussie dans une copie propre de l’index avec Node 24.22.1 de `.nvmrc` et installation figée `npm ci --legacy-peer-deps --ignore-scripts --include=dev`. Les deux points d’entrée API et worker ont été produits. |
| Règles Node et infrastructure | 286 contrôles distincts réussis sur 287 après reprise du contrôle d’import Terraform sous WSL Ubuntu. Échec sur le contrat de Réservations. `terraform fmt -check` à la racine de l’infra et `terraform validate` réussis avec Terraform 1.14.6. Aucun plan appliqué pendant l’audit. |
| Secrets | Contrôle d’artefacts sensibles sur l’historique réussi. Gitleaks 8.30.1 sans détection sur l’index et sur les références locales accessibles avec la configuration du dépôt et ses exceptions. |
| Dépendances | `npm audit --omit=dev --audit-level=high` et audit incluant le développement en échec. Aucune entrée critique, une élevée et trois modérées. |
| Jest général | Exécution séquentielle hors suites PostgreSQL, Redis et E2E dédiées. Résultat brut de la copie temporaire sur 6 149 tests, dont 6 111 réussis, 28 échoués et 10 ignorés. Le test `src/common/repository-artifacts.spec.ts` nécessitait les métadonnées Git absentes de la copie. Il réussit dans le véritable dépôt. |
| Confirmation des anomalies | Sur la copie réinstallée avec Node 24.22.1, réexécution des six suites métier en échec. 139 réussites et **27 échecs reproduits** sur 166 tests. |
| Lot ciblé | 19 suites et 604 tests réussis, avec PostgreSQL 18 et PostGIS isolés pour les tests qui les nécessitent. Parcours invité, progressions, réservation, interruption et support notamment. |
| Dispatch | `test/run-sequential-dispatch.cjs` avec PostgreSQL et Redis isolés, 8 suites réussies, 203 tests réussis et 4 ignorés. Mode de charge désactivé. |
| Redis | OTP et contrôles associés, 58 sur 58. BullMQ, 8 sur 8. |
| BullMQ de bout en bout | 10 scénarios sur 10 réussis dans la même exécution finale de `test/run-background-jobs-redis.cjs --e2e`, en 53 s environ. API HTTP de test, vraies transactions PostgreSQL, Redis, composants admin sous Chrome isolé, fonctions mobiles chargées en test. Campagnes, désinscription, rejeu, réconciliation Didit simulée, profils, expiration et démarrage, santé et arrêt du worker compilé. Les premiers échecs tenaient à la disposition des sources clientes et du binaire dans la copie. Le test a été rejoué après préparation de ces fichiers, sans modifier les assertions. L’import vers les véritables stores n’est pas couvert. |
| Web | 4 tests du parcours invité dans `zwanga-web` réussis avec dépendances simulées. |
| Migrations | 16 migrations appliquées en 585 ms sur un schéma synthétique minimal PostgreSQL 18, zéro migration au second passage, aucun index invalide, rôle `marketing_manager` présent. Les tables et fonctions préalables étaient simulées. Cette durée n’est pas un budget de production. |
| Finance | Sur PostgreSQL isolé, 120 tests réussis et un ignoré sur 9 suites. Ce dernier contrôle nécessitait le chemin du dépôt mobile. Sa suite relancée avec `RIDE_AUDIT_MOBILE_ROOT` réussit les 6 tests, soit 121 contrôles financiers distincts réussis après reprise. Couverture des règlements à l’arrivée, paiement mixte, reprise de versement, remboursement, abonnement et lecture du reçu conducteur par le code mobile. |

Le contrôle local n’a pas reconstruit l’image Docker Linux ARM64, exécuté l’intégralité de la CI Ubuntu/PostgreSQL 16, interrogé le schéma RDS, reproduit une charge soutenue ou vérifié la compatibilité des applications sur téléphones physiques. Les essais de performance se limitent aux mesures de production existantes, à la mesure des migrations et au conflit de verrouillage local. Le contrôle `git diff --cached --check` signale aussi une ligne vide finale dans `src/support/rescue-support.ts:77`, sans incidence fonctionnelle identifiée.

## Ordre de livraison proposé

1. **Avant fusion** • Corriger les points 01 à 03. Confirmer la rotation des secrets exposés. Décider du masquage des invitations et de la précision de la carte. Tester le résultat de fusion dans une branche de validation. Un push sur `release` lance le déploiement.
2. **Avant migration** • Comparer la table `typeorm_migrations` au registre du candidat. Les 16 migrations sont un écart entre sources Git. Le nombre réellement en attente dépend de la base. Répéter sur une base de taille comparable, borner les attentes, vérifier les rôles, la sauvegarde restaurable et l’absence d’une tâche de migration en cours.
3. **Configuration ECS** • Revalider la dernière définition de chaque famille, le proxy de confiance, les références SSM et le chemin de santé. Le workflow utilise le dernier modèle de la famille et y fixe le digest de l’image (`.github/workflows/deploy.yml:159-181`). Conserver la configuration préparée de la révision 53 pour la nouvelle API. Ne pas réutiliser le modèle 52 pour la nouvelle image.
4. **Livraison contrôlée** • Garder le repli API en place. Effectuer une seule migration, vérifier le code de sortie, déployer et contrôler le worker puis les deux API avec le même digest (`.github/workflows/deploy.yml:181-310`). En cas de délai dépassé, vérifier le statut réel de la tâche ECS avant toute relance.
5. **Recette et surveillance** • Vérifier les cibles, la disponibilité des dépendances, les erreurs par route, la latence et les files après stabilisation puis sur un cycle métier. Tester la connexion, la réservation, la réponse du conducteur, la dépose anticipée, la cohérence prix/places et le rapprochement financier avec des données de recette. Valider séparément une bascule BullMQ et les envois réels.
6. **Retour arrière** • En cas d’échec de migration, geler la mise à jour des services. Si le worker a été remplacé avant un échec API, vérifier explicitement les deux révisions et leur compatibilité avec le schéma. Revenir aux images compatibles connues si nécessaire. Conserver les données et corriger en avant les migrations irréversibles.

**Critère de reprise** • CI entièrement réussie sur le commit livré, migrations chronométrées et bornées, configuration ECS revalidée, parcours invité cohérent avec son activation, plan de retour arrière vérifié. La décision sur la mise à jour du backend reste indépendante d’une activation des envois ou d’une publication mobile.
