# Audit sécurité et performance — 20 décembre 2026

Audit en lecture seule du backend, mené les 19 et 20 décembre 2026 sur la branche
`LAB-8-Mettre-en-place-le-parrainage-dans-la-plateforme` (dernier commit `65f88ea`)
**et sur l'arbre de travail tel quel**, soit 54 fichiers modifiés et 5 fichiers non
suivis (marketing, partenaires, store-management, pro-services, tâches de fond).
Aucun correctif, commit, déploiement, appel de paiement, SMS ni commande AWS.

## Conclusion

- **Aucun constat critique ni élevé nouveau.** Les chemins d'argent relus ne
  montrent ni double crédit, ni double débit, ni callback accepté sans preuve,
  ni montant pris du client.
- **Cinq constats de sécurité de gravité moyenne** (N67 à N71) : un succès FlexPay
  tardif sans suivi durable, l'envoi d'OTP vers n'importe quel pays, deux
  expositions de données dans l'espace terrain, et un parcours de callbacks
  pawaPay signés jamais exercé avant la production.
- **Deux constats de performance sur un chemin utilisateur** (N87, N88) : le
  démarrage d'un trajet attend encore deux fournisseurs externes, et chaque
  connexion au suivi relance une évaluation synchrone.
- **Sur les neuf constats de performance du 19 novembre** : trois sont corrigés,
  six le sont en partie.
- Les 24 autres constats sont de gravité faible ou de priorité P2/P3.

Les nouveaux identifiants vont de **N67 à N97**. Le prochain sera N98.

## Méthode et limites

- Trois relectures parallèles, bornées à une cinquantaine de lectures chacune :
  contrôle d'accès et modules récents ; flux financiers et infrastructure ;
  performance. Deux ont été interrompues par une coupure réseau puis reprises.
- Chaque constat porte une mention : **revérifié** (lignes décisives relues une
  seconde fois pour ce rapport) ou **relecture seule** (lu une fois, non recontrôlé).
- Rien n'est mesuré. La partie performance décrit des volumes et des structures
  (requêtes par appel, lignes chargées, attente d'un tiers), pas des latences.
- Les index sont vérifiés dans les migrations et les entités, pas dans la base de
  production.
- Ni `tsc`, ni Jest, ni build : la machine n'avait que 0,2 Go de mémoire libre.
- `.env` et `infra-aws/operators.tfvars` n'ont pas été ouverts.

## Contrôles automatiques

| Contrôle | Résultat |
| --- | --- |
| `npm audit --omit=dev` | 3 vulnérabilités modérées, 0 élevée, 0 critique : `pm2`, `semver` (via `pm2`), `protobufjs`. Inchangé depuis le 16 décembre. |
| `npm audit --include=dev` | Même résultat : 3 modérées. |
| `node --test test/architecture/*.test.cjs` | 35 réussis sur 35. |
| Secrets, dépendances, infra, CI, pawaPay, préflight HTTP, worker Store, KMS (9 fichiers `test/*.test.cjs`) | 56 réussis sur 56. |
| Fichiers sensibles suivis par git | Aucun `.env` réel. `infra-aws/production.auto.tfvars` et `guard-test.tfvars` ne contiennent que du dimensionnement et des identifiants de zone, aucun secret. |

## Nouveaux constats de sécurité

### Gravité moyenne

#### N67 — FlexPay : un paiement échoué peut repasser « réussi » sans suivi durable

- **Lignes** : `src/payments/flexpay-deposit-state.ts:41-45` autorise `FAILED` ou
  `CANCELLED` vers `SUCCEEDED` hors initiation. pawaPay refuse la même transition
  (`src/payments/pawapay-payment-state.ts:67-72`, « rapprochement manuel requis »).
- **Scénario** : le paiement FlexPay d'un passager est marqué échoué ; il repaie
  autrement. L'opérateur confirme ensuite le premier débit et un callback réveille
  la vérification. Le premier paiement passe réussi, le passager est débité deux
  fois.
- **Ce qui manque** : si la réservation est déjà réglée par une autre transaction,
  la seule trace est un journal `BOOKING_PAYMENT_REVIEW_REQUIRED`
  (`src/bookings/payments/booking-payments.service.ts:311-318`). Ni remboursement,
  ni ligne de revue en base.
- **Facteur aggravant** : `FAILED` peut être déduit d'un simple mot du message
  (`refuse`, `rejet`, `declined`, `src/payments/payments.service.ts:1957-1967`).
- **Protégé** : la preuve prestataire reste stricte (montant, identité), et une
  recharge de jetons n'est créditée qu'une fois (index unique).
- **Correctif** : traiter un succès tardif comme chez pawaPay, avec revue durable
  et remboursement ; ne plus déduire un échec d'un mot du message.
- **État** : chemin de code revérifié. La fréquence réelle chez FlexPay et le cas
  de l'abonnement ne sont pas établis.

#### N68 — L'envoi public d'OTP accepte n'importe quel indicatif international

- **Lignes** : route publique `POST users/phone/send-otp`
  (`src/users/users.controller.ts:205-208`) ; `src/otp/otp-phone.util.ts:16-32`
  (« un préfixe explicite fait autorité ») ; `src/otp/mobishastra-sms.service.ts:131`
  (`CountryCode: 'ALL'`). Aucune liste d'indicatifs autorisés.
- **Scénario** : un anonyme demande des OTP d'inscription vers des numéros
  étrangers surtaxés qu'il contrôle. Les quotas par numéro ne jouent pas avec des
  numéros différents ; restent 5 requêtes par minute et par IP et le plafond
  public global, 8 000 SMS par jour par défaut (`src/otp/otp-send-budget.ts:37-42`).
- **Effet** : facture SMS internationale, et inscription comme « PIN oublié »
  bloqués pour tous une fois le plafond atteint. L'épuisement du budget est connu
  (N21) ; la destination internationale est nouvelle.
- **Correctif** : n'accepter que `243` (ou une liste configurée) sur les usages
  publics, et limiter le nombre de numéros distincts par IP.
- **État** : revérifié côté code. Une restriction éventuelle chez le prestataire
  SMS reste à confirmer.

#### N69 — Un agent terrain peut parcourir l'annuaire des utilisateurs actifs

- **Lignes** : `src/partners/field-requests.service.ts:26-39`, route
  `GET partners/organizations/:id/field/referral-candidates`
  (`src/partners/field-requests.controller.ts:14-17`), pagination jusqu'à la page
  100 000 (`src/partners/field-management.dto.ts:25-28`).
- **Scénario** : la recherche renvoie identifiant, prénom, **nom complet** et date
  de création de tout compte actif non parrainé, sans filtre de rôle (comptes
  back-office compris). Deux fragments de deux lettres suffisent. À 15 requêtes
  par minute et 20 lignes par page, environ 300 identités par minute.
- **Incohérence** : ailleurs, l'agent ne voit que l'initiale du nom.
- **Correctif** : limiter aux rôles conducteur et passager, renvoyer prénom et
  initiale, plafonner les pages, exiger une recherche plus discriminante.
- **État** : revérifié.

#### N70 — L'agent terrain cumule position en direct, plaque et téléphone de ses filleuls

- **Lignes** : `src/partners/field-zones.ts:19-42` renvoie latitude et longitude
  exactes, vieilles de 120 s au plus, des filleuls conducteurs dans un rayon de
  5 km. La fiche filleul donne plaque, marque et couleur ; la route `contact`
  donne le numéro (`src/partners/field-referrals.service.ts:195-245`).
- **Scénario** : un agent, ou son compte volé, peut localiser et identifier
  physiquement un conducteur.
- **Protégé** : filleuls propres seulement, zone fixée par un administrateur,
  30 requêtes par minute, consultation du contact journalisée.
- **Ce qui manque** : information ou consentement du conducteur, réduction de
  précision, journal des lectures de position.
- **Correctif** : comptage par zone ou position arrondie, ou consentement
  explicite. **C'est un arbitrage métier avant d'être un correctif.**
- **État** : requête revérifiée ; plaque et contact en relecture seule.

#### N71 — Callbacks pawaPay signés : parcours jamais exercé avant la production

- **Lignes** : `src/payments/pawapay.service.ts:261-267` exige la signature dès que
  `NODE_ENV === 'production'`, quelle que soit la valeur de
  `PAWAPAY_REQUIRE_SIGNED_CALLBACKS`. `:746-768` impose l'hôte `api.pawapay.io`
  en production. La préproduction tourne avec `NODE_ENV=production` et l'hôte du
  bac à sable (`infra-aws/environments/staging/host/runtime.py:97`, `:111`).
- **Conséquences** :
  1. En préproduction, l'URL est refusée et pawaPay disparaît des prestataires :
     le parcours signé ne peut être rejoué nulle part.
  2. Le compte marchand du bac à sable a la signature des callbacks désactivée
     (constaté le 17 décembre). Si le compte de production est réglé de même,
     tous les callbacks recevront 401 et le règlement reposera sur le seul
     rapprochement périodique (12 essais, puis revue).
- **Protégé** : hors production, un callback non signé n'est jamais une preuve ;
  il déclenche seulement une lecture authentifiée chez pawaPay.
- **Correctif** : activer les callbacks signés sur le compte de production avant
  d'ouvrir les dépôts ; faire dépendre l'hôte de `APP_ENV` plutôt que de
  `NODE_ENV` pour tester en préproduction ; alarme sur le taux de 401 des routes
  de callback.
- **État** : code et préproduction revérifiés. Le réglage du compte marchand de
  production n'est pas connu.

### Gravité faible

| Id | Constat | Lignes | Correctif | État |
| --- | --- | --- | --- | --- |
| N72 | Les callbacks FlexPay publics renvoient des données de compte à qui présente une référence : identifiant utilisateur, téléphone complet et montant sur la route générique ; **solde du portefeuille** sur la route de recharge ; versement sur la route conducteur. Le retrait de quatre champs internes du 17 décembre ne couvre pas ces données. | `src/payments/payments.controller.ts:44-52`, `src/wallet/wallet.service.ts:330-338` et `:1470-1491`, `src/driver-settlements/driver-settlements.controller.ts:85-91` | Répondre `{ received: true }` sur toute route de callback publique, comme le font déjà les retraits. | Revérifié |
| N73 | Les numéros inscrits restent identifiables. « PIN oublié » laisse remonter les erreurs d'envoi (429, 409, 503) pour un compte existant seulement ; `users/phone/send-otp` répond explicitement « déjà utilisé » ou « aucun compte ». Résidu de N52 sur d'autres routes. | `src/auth/auth.service.ts:398-408`, `src/users/users.service.ts:651-657` | Absorber ces erreurs dans la réponse générique ; appliquer le délai par numéro avant la recherche du compte. | Revérifié |
| N74 | Le remboursement pawaPay n'exige que le rôle super-admin : aucune action « refund » dans l'OTP financier, référence de régularisation libre. Moyenne si `PAWAPAY_REFUNDS_ENABLED` passe à `true`. | `src/payments/pawapay-operations.controller.ts:67-80`, `src/otp/finance-actions.ts:1-9` | Ajouter une action `pawapay_refund` liée au paiement, à l'identifiant et au montant. | Revérifié |
| N75 | Après un POST financier pawaPay, les codes 400, 401, 403, 404, 405 et 415 sont tenus pour un rejet avant traitement. Un proxy ou pare-feu qui répondrait 403 après traitement ferait déclarer échoué un versement payé, et les fonds seraient restitués. | `src/payments/pawapay.service.ts:808-821` | N'accepter un échec que sur un corps pawaPay explicite ou après lecture du statut. | Classement revérifié ; effet aval à confirmer |
| N76 | Créer un prospect avec un numéro quelconque révèle son état : non inscrit, inscrit, KYC en attente, rejeté, approuvé, premier trajet. | `src/partners/partners.service.ts:328-369`, `:542-548` | N'exposer la progression qu'après un lien vérifié. | Relecture seule |
| N77 | Un agent terrain envoie un texte libre à 100 filleuls par requête sous l'expéditeur Zwanga, sans relecture. Seuls les liens et accolades sont filtrés. | `src/partners/field-sms.service.ts:126-135`, `:231-346` | Modèles pré-approuvés, ou alerte sur des motifs (code, PIN, montants). | Relecture seule |
| N78 | Tout compte crée 5 espaces partenaires par minute, sans plafond par utilisateur. Chacun notifie tous les administrateurs avec un nom libre de 160 caractères. | `src/partners/partners.service.ts:68-93`, `src/partners/partners.controller.ts:25-27` | Une demande en attente par utilisateur ; texte de notification fixe. | Revérifié |
| N79 | Deux routes publiques coûteuses ne sont limitées que par IP : candidature pro-services (3 par minute, crée un dossier) et `chatbot/chat` (20 par minute, inférence de 30 s au plus). | `src/pro-services/pro-services.controller.ts:83-88`, `src/chatbot/chatbot.controller.ts:23-26` | Plafond global ou de concurrence. | Relecture seule |
| N80 | `POST payments/pawapay/predict-provider` permet à tout compte connecté d'interroger l'opérateur d'un numéro quelconque (20 par minute). | `src/payments/pawapay-operations.controller.ts:48-56` | Restreindre au numéro en cours de paiement. | Relecture seule |
| N81 | La vérification d'OTP par Keccel n'a pas de compteur d'essais local, contrairement à Mobishastra (5 essais). Seul frein : 10 requêtes par minute et par IP, pour un code à 5 chiffres. | `src/otp/otp.service.ts:148-168`, `src/keccel-otp/keccel-otp.service.ts:208-262` | Compteur d'essais par défi dans Redis. | À confirmer (politique Keccel et prestataire actif inconnus) |
| N82 | Un administrateur simple crée un compte sur un numéro non vérifié avec un PIN qu'il choisit, sans changement forcé. Un compte existant n'est jamais modifié. | `src/partners/partners.service.ts:192-198`, `:279-284` | PIN à usage unique avec changement forcé, ou activation par OTP du titulaire. | Revérifié |
| N83 | La réinitialisation du mot de passe d'un administrateur ne laisse qu'une ligne de journal applicatif : ni ligne d'audit en base, ni OTP. | `src/admin/admin.service.ts:581-605` | Ligne d'audit durable et confirmation OTP. | Revérifié |
| N84 | Le worker de tâches utilise le rôle d'exécution de l'API, qui peut lire tous les secrets. L'exclusion des secrets JWT et de paiement n'existe que dans la définition de tâche, pas dans IAM. | `infra-aws/background-jobs.tf:222`, `infra-aws/iam-ecs.tf:24-40` | Rôle d'exécution dédié, limité à la liste blanche du worker. | Relecture seule |
| N85 | Durcissements d'infrastructure : rôle de tâche de l'API avec lecture, écriture et suppression sur tout le compartiment (preuves KYC comprises) ; pas de `drop_invalid_header_fields` sur l'ALB ; image Docker par étiquette et bundle d'autorités RDS sans empreinte ; base en zone unique. | `infra-aws/iam-ecs.tf:91-98`, `Dockerfile:6`, `:12-14`, `infra-aws/production.auto.tfvars:45` | À traiter avec les constats I* existants. | Relecture seule |
| N86 | Aucun contrôle de démarrage sur la configuration de paiement : sans URL publique, le callback FlexPay retombe sur `localhost` ; une clé pawaPay invalide désactive le prestataire sans alerte. | `src/config/runtime.config.ts:58-62`, `src/payments/payments.service.ts:1807-1835`, `src/payments/pawapay.service.ts:73-89` | Valider URL publiques et clé pawaPay au démarrage quand le prestataire est activé. | Relecture seule |

## Nouveaux constats de performance

### P1 — chemin utilisateur

#### N87 — Le démarrage d'un trajet attend Google Directions puis WhatsApp

- **Lignes** : `src/trips/trips.service.ts:1718` appelle
  `calculateEstimatedArrivalDate`, qui appelle `getDirections` sans délai propre
  (`:2990`), donc 30 s au plus (`src/google-maps/google-maps.service.ts:583`),
  avant la transaction. Puis `:1772` attend l'envoi WhatsApp aux contacts de
  confiance, un par un (`:3962-3976`), chaque envoi tentant deux variantes à 5 s
  (`src/messaging/messaging.service.ts:197-206`).
- **Effet** : un fournisseur lent retient la requête HTTP du conducteur. Le même
  envoi WhatsApp est attendu à la fin du trajet (`:1606`).
- **Correctif** : délai court sur Directions avec repli sur la durée par défaut
  déjà prévue ; messages de sécurité dans l'outbox, comme les notifications
  passagers.
- **État** : revérifié. Le plafond du nombre de contacts n'a pas été trouvé.

#### N88 — Rejoindre le suivi d'un trajet lance une évaluation synchrone

- **Lignes** : `src/tracking/tracking.gateway.ts:198` puis `:69-78`.
- **Effet** : chaque connexion ou reconnexion d'un participant relance
  l'évaluation de progression hors de la file durable et de son plafond de quatre
  trajets par instance. Un réseau mobile instable multiplie les reconnexions.
- **Correctif** : passer par la file (`enqueueRideProgress`) et laisser le worker
  diffuser.
- **État** : appel revérifié ; coût interne de l'évaluation non relu.

### P2 — gestion et tâches de fond

#### N89 — Le planificateur tourne dans chaque réplica API, avec une coordination inégale

- **Lignes** : `ScheduleModule.forRoot()` uniquement dans `src/app.module.ts:80` ;
  le worker n'en porte pas (`src/background-jobs/worker.module.ts:17`).
- **Coordonnées** (bail ou claim SQL) : rapprochement des règlements, campagnes
  mobiles, maintenance mobile, rapprochement des réservations parrainées,
  dispatch, zones, progression des trajets.
- **Garde locale seulement**, donc exécutées 2 ou 3 fois avec 2 ou 3 réplicas :
  - suivi des versements conducteurs, toutes les 5 minutes : 50 versements dont
    le statut est demandé un par un au prestataire
    (`src/driver-settlements/driver-settlements.service.ts:1026-1073`) ;
  - retraits du portefeuille, restrictions et subventions en espèces, crédit
    trajet, rappels de crédit, opérations pawaPay, parrainage (500 par minute) ;
  - génération des trajets récurrents, toutes les 6 heures : tous les gabarits
    actifs, sans borne (`src/trips/trips.service.ts:2288-2315`). La double
    création est évitée par un recontrôle sous verrou conducteur, couvert par un
    test (`src/database/resilience-postgres.spec.ts:317`) ; seul le travail est
    doublé.
- **Cadences élevées** : chaque seconde pour la progression et le dispatch
  séquentiel ; toutes les 2 à 10 secondes pour les files de notifications, le
  KYC, les zones, le web-push admin et le rapprochement des paiements.
- **Correctif** : déplacer les tâches non temps réel vers le worker, ou
  généraliser `runExclusiveMaintenanceJob`.
- **État** : versements et trajets récurrents revérifiés. Pour les autres, seules
  les premières lignes de chaque tâche ont été lues ; une garde plus bas reste
  possible.

#### Autres constats P2

| Id | Constat | Lignes | Correctif | État |
| --- | --- | --- | --- | --- |
| N90 | Recommandations horaires : pour chaque utilisateur actif avec jeton push, deux lectures et une transaction, en série, dans chaque réplica. Les gardes limitent les doublons, pas les lectures. | `src/notifications/trip-availability-notification.service.ts:36-126` | Bail partagé et présélection ensembliste des utilisateurs concernés. | Relecture seule |
| N91 | Push quotidienne de 04:00 : une transaction par utilisateur, par réplica ; une ligne `notifications` par utilisateur et par jour, clé d'événement aléatoire. | `src/notifications/daily-engagement-notification.service.ts:20-59` | Bail partagé, insertion par lots, clé d'événement datée. | Relecture seule |
| N92 | Tableaux marketing : environ 17 comptages par plage de dates sur `trips`, `bookings`, `trip_requests`, plus deux parcours de `users`, à chaque affichage, sans cache. Aucun index trouvé sur `trips."createdAt"`, `"startedAt"`, `"completedAt"` seul, `bookings."createdAt"`, `users."createdAt"`. Borné par 366 jours, 10 s de délai SQL et 30 requêtes par minute. | `src/marketing/marketing.analytics.ts:29-147`, `src/marketing/marketing.trips.ts:19-172` | Index sur ces dates, cache court ou pré-agrégats journaliers. | Requêtes en relecture seule ; absence d'index revérifiée dans les migrations et entités |
| N93 | Estimation d'audience : une fonction PL/pgSQL appelée par ligne de `users`. Même fonction dans les campagnes SMS et mobiles. | `src/marketing/marketing.analytics.ts:155-166`, `src/database/migrations/1780000172000-MarketingManager.ts:6-9` | Jointures ensemblistes ou segments matérialisés. | Relecture seule ; coût par appel inconnu |
| N94 | Espace terrain : chaque page relit tous les prospects de l'organisation pour compter et extraire 100 lignes ; la vue complète charge tout sans borne. | `src/partners/partners.service.ts:407-420`, `:459-460`, `:584` | Statut du prospect persisté, pour filtrer et compter en SQL. | Relecture seule |
| N96 | Diffusion web-push admin toutes les 10 s, avec un filtre sur un champ JSON de `notifications`, table qui grossit en continu. | `src/notifications/admin-web-push.service.ts:110-119` | Index partiel sur l'expression, ou outbox dédiée. | À confirmer |

### P3 — hygiène

| Id | Constat | Lignes |
| --- | --- | --- |
| N95 | Classement terrain recalculé à chaque ouverture de l'écran : six requêtes, sans cache. | `src/partners/field-performance.service.ts:13-116` |
| N97 | Regroupement : pool PostgreSQL de 10 par processus, partagé entre HTTP, WebSocket et tâches planifiées (`src/database/typeorm-options.ts:113-119`) ; aucune compression HTTP dans l'application (à vérifier côté ALB) ; commande Redis `KEYS` encore présente mais sans appelant (`src/common/services/redis.service.ts:137-138`) ; un journal `warn` par connexion socket ; numéro d'un contact de confiance en clair au niveau debug (`src/trips/trips.service.ts:3964`) ; agrégats Store par date à confirmer (`src/store-management/store.service.ts:528-538`). | — |

## Recontrôle des neuf constats de performance du 19 novembre

| # | Constat | État | Reste à faire |
| --- | --- | --- | --- |
| 1 | Recherche géographique de trajets | Corrigé en partie | Le tri est encore calculé sur toutes les lignes filtrées avant la limite (sous-requête d'abonnement par trajet, distance, rayon de 50 km par défaut). Recherche texte en `ILIKE '%…%'` sur quatre colonnes. Plan réel à obtenir. |
| 2 | `startTrip` attend une notification globale | Corrigé pour la diffusion | Deux attentes externes subsistent : N87. |
| 3 | Liste historique des demandes non paginée | Corrigé en partie | Sans `page` ni `limit`, la liste complète est encore renvoyée (`src/common/legacy-page.ts:18-19`). Idem pour les listes par passager, par conducteur et l'historique du portefeuille. |
| 4 | Lectures d'abonnement répétées | Corrigé | Un repli unitaire subsiste si aucune table de correspondance n'est passée. |
| 5 | Le flux GPS attend la progression | Corrigé pour les positions | `join_trip` reste synchrone : N88. |
| 6 | Contrôles financiers dans chaque API | Corrigé en partie | Bail partagé en place, mais déclenchement toujours par l'API et parcours historique complet à chaque fenêtre. |
| 7 | Vues de gestion qui chargent tout | Corrigé en partie | Espace terrain : N94. |
| 8 | Durée de cache de l'aperçu d'itinéraire | Corrigé | Les anciennes clés à 1 000 jours ne sont pas purgées. |
| 9 | Estimations et appels externes | Corrigé sur ce qui a été lu | Les autres appelants gardent 30 s par défaut. |

## Points connus encore ouverts

| Id | État dans le code actuel |
| --- | --- |
| N10 | Toujours vrai : OTP d'inscription désactivé par défaut (`src/auth/auth.service.ts:1631`). |
| D2 | Toujours vrai : un jeton push est retiré aux autres comptes puis attribué sans preuve de possession (`src/users/users.service.ts:604-624`). |
| N54 | Toujours vrai : numéro de document KYC sans unicité (`src/users/entities/kyc-document.entity.ts:77`). |
| H1 | Toujours vrai : routage SOS en `TODO` (`src/safety/safety.service.ts:530`, `:704`). |
| Routes cartographiques publiques | Toujours vrai, et plus large que noté : 7 routes Google Maps, dont une seule avec quota propre, plus 4 routes Yandex. |
| Swagger | Toujours monté sans condition (`src/main.ts:273-274`). |
| `no-floating-promises` | Toujours en avertissement (`eslint.config.mjs:30`). |
| M4 | Toujours vrai : retraits vers un numéro fourni par le client, sans PIN ni OTP. |
| M6 | Toujours vrai : `reverseBookingReward` sans appelant (`src/referrals/referrals.service.ts:876`). |
| S2 | Toujours vrai : `id-token: write` au niveau du workflow, actions par étiquette (`.github/workflows/deploy.yml`). |
| S3 | Toujours vrai : `.github/workflows/gcloud.yml` se déclenche sur `master`, avec clé longue durée et `--allow-unauthenticated`. |
| S4 | Toujours vrai : l'application se connecte avec le compte maître de la base (`infra-aws/ssm.tf:16`). |
| R2 | Toujours vrai : pas de `stopTimeout` pour l'API. |
| R4 | Toujours vrai : si Redis échoue, le limiteur renvoie 503, callbacks de paiement compris. |
| I2 | Toujours vrai : seule l'alarme `UnHealthyHostCount` existe. |
| N21 | Élargi par N68. |
| N31, N47 résiduel, M3, R3, N12, N20, N23 à N43 | Non recontrôlés dans cet audit. |

## Relu sans rien trouver

- **pawaPay, code du 17 décembre** : `pawaPayOperatorConfirmed` n'atteint que les
  dépôts et ne saute que le contrôle d'opérateur ; les limites de montant restent
  appliquées sur le montant serveur. Aucun double envoi, aucune limite
  contournée, aucune réserve bloquée. Un refus avant envoi précède toujours
  l'appel financier, et les trois types de retrait libèrent leur réserve.
- **Bascule entre prestataires** : jamais sur une réponse ambiguë.
- **Recharges et retraits** : verrou utilisateur, solde relu sous verrou, aucun
  appel réseau sous verrou, index unique sur le crédit de recharge.
- **OTP financier** : lié à l'acteur, à l'action et aux champs exacts.
- **Signature pawaPay** : comparaison en temps constant, six composants exigés,
  fenêtre de 300 s.
- **Journaux financiers** : aucun téléphone non masqué trouvé.
- **Zones déclarées « non relues » le 16 décembre** : fin de `resetPin`,
  `resetAdminAccountPassword` (réserve N83), corps de `verifyOtp` (réserve N81),
  script du budget OTP, transport Mobishastra, contrôleur et transport de
  `kyc-evidence`, `finance-otp.service`, preuve de dépôt FlexPay (réserve N67),
  bascule d'abonnement, `ongoing-trip-expiry.service.ts`.
- **Gardes globales** : ordre des gardes, validation globale avec liste blanche,
  proxy de confiance, CORS en liste blanche en production.
- **WebSocket** : authentification à la connexion, appartenance aux salons,
  capacité bornée.
- **Marketing, store-management, pro-services** : rôles par route, requêtes
  paramétrées, périodes bornées, hôtes sortants en liste blanche, CSV neutralisé
  contre les formules, pièces servies par URL signée de 120 s.
- **Partenaires** : appartenance vérifiée sur toutes les routes d'organisation.
- **Infrastructure** : tâches joignables depuis l'ALB seulement, secrets par SSM,
  Redis et base chiffrés, journaux sous KMS, ECS Exec désactivé, conteneur non
  root.
- **Index de téléphone** : l'index fonctionnel sur le numéro canonique existe.

## Non lu

- `src/financing`, `src/driver-finance`, l'essentiel de `src/asset-credit`.
- `flexpay.service.ts`, `flexpay-payout.client.ts`, `payout-retry.ts`,
  `activatePaidSubscription`, `transferPoints`.
- Inscription, rafraîchissement de jeton, connexions Google et Apple ; le
  paramètre `state` d'OAuth Google web n'est pas vérifié.
- Webhook Didit, `sms/s`, `tracking/public/:token`, installations mobiles.
- Reste de `kyc-evidence`, `store.service.ts`, `google-play.provider.ts`,
  `pro-service.workflow.ts`, `pro-service.finance.ts`, flottes partenaires.
- Colonnes des exports financiers.
- `monitoring.tf`, `kms.tf`, `cloudtrail.tf`, `oidc.tf`, corps des workflows de
  déploiement.
- Corps complets de la plupart des 54 tâches planifiées.
- Fichiers de test et migrations, sauf sondages ciblés.

## Ordre de travail proposé

1. **Avant d'activer pawaPay en production** : N71, N75, N74, N86.
2. **Corrections courtes** : N72, N68, N69, N73, N87, N88.
3. **Décisions métier à prendre** : N70 (position des conducteurs), N67
   (politique de succès tardif : revue et remboursement), N77 (SMS des agents).
4. **Travail de fond** : N89 (coordination des tâches planifiées), N92 (index et
   cache des tableaux marketing), N94, puis le reste des constats faibles et P3.
