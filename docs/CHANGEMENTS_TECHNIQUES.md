# Journal des changements techniques

## 2026-12-09 — Données Stores, performances Google et retours de crash Apple

- Google : six familles Android Vitals, globales et par build, pagination et
  validation avant remplacement journalier ; taux globaux et par version jamais
  additionnés dans dashboard/alertes. Sources en erreur isolées et reprises bornées.
- Apple : métadonnées techniques des signalements TestFlight, disponibilité par
  territoire, demande historique explicite ; génération quotidienne vérifiée
  séparément. Les emails, identités, commentaires et journaux bruts restent exclus.
- Admin : pays, filtre TestFlight, mesures Apple par version/appareil/percentile,
  disponibilité actuelle par territoire, import historique et diagnostics partiels.
  Styles existants conservés, aucune feuille CSS modifiée.
- BullMQ : `store-imports-v1`, module de services séparé et repli cron API ; même
  durabilité SQL et autorisations. Configuration worker/CI et alarmes préparées,
  sans activation `.env`/SSM, migration, apply ou déploiement.
- Vérifications : TypeScript backend et admin ; 189 tests backend/worker réussis
  (dont PostgreSQL 18 jetable), 8 tests BullMQ sur Redis jetable, 21 tests admin
  et 14 tests CI/infrastructure. `terraform fmt -check` sur les deux fichiers
  modifiés et garde documentaire infrastructure réussis. Aucun appel réel
  Google/Apple, aucune recette navigateur connectée ni validation AWS dans ce lot.
- Guide : [Store Management](store-management.md), avec préconditions Google WIF
  du rôle worker, permissions Apple, ordre de déploiement et limites de données.

## 2026-12-09 — Retrait admin d’une réservation et recherche/export des rapports terrain

- Réservations : `PUT /admin/bookings/:bookingId/cancel` utilise désormais l’identité réelle de l’admin, sans se faire passer pour le passager. L’état devient `cancelled` ; aucun effacement de l’historique. La fiche trajet de `zwanga-admin` propose « Retirer » avec confirmation.
- Garde-fous : rôle ADMIN/SUPER_ADMIN et compte disponible revérifiés dans la commande ; états autorisés `pending`/`accepted`, aucune déclaration d’embarquement ou de dépose. Ordre de verrouillage trajet puis réservation. Une annulation ne doit pas arrêter la course des autres passagers. Les traitements existants de places, cache et remboursement en jetons sont conservés ; cette action ne garantit pas un remboursement externe immédiat.
- Notifications : deux événements durables `booking_status`, destinés au conducteur et au passager, enregistrés dans la même transaction que l’annulation. Ils indiquent explicitement une décision admin. Clés d’événement stables, aucune dépendance à un jeton push présent au moment du retrait ; transport et reprises assurés après commit par l’outbox existante. Un échec d’écriture des notifications annule la transaction. Aucun envoi réel effectué pendant la recette.
- Rapports terrain : `GET /partners/admin/organizations/:id/field/reports` accepte `search` (nom/prénom de l’agent), `createdFrom`, `createdTo`, `filter=all|modified`, `page`, `limit` (maximum 100). Filtres SQL avant pagination ; dates de création inclusives par journée à Kinshasa, distinctes de la journée décrite par le rapport. Réponse `{ items, total, page, limit }`, avec `agentName`.
- PDF : `GET /partners/admin/organizations/:id/field/reports/:reportId/pdf`, réservé aux admins, limité à l’équipe demandée, réponse privée sans cache. Export de la version actuelle : agent, dates, zone, contacts, résumé, difficultés, référence, pagination. Les versions précédentes restent dans l’historique admin. Texte long réparti sur plusieurs pages ; caractères non représentables signalés dans le document.
- Interface admin : recherche, bornes de création, pagination et bouton « Télécharger PDF », avec conservation de l’historique des modifications et des styles existants.
- Vérifications locales : 157 tests ciblés réservations/admin, 29 tests PostgreSQL d’annulation, 11 tests filtres/PDF, 11 tests PostgreSQL/HTTP des rapports, 18 tests admin, soit 226 tests réussis. Vérification TypeScript backend et admin réussie. PDF synthétiques d’une et trois pages contrôlés visuellement ; aucune donnée utilisateur utilisée pour les aperçus.
- Déploiement : backend avant admin ; pas de nouvelle variable d’environnement ni de migration propre à ce lot. Les rapports requièrent toutefois la migration `1780000162000-FieldReportRevisions` du lot déjà présent localement. Aucun commit, déploiement, paiement ni notification réelle.

## 2026-12-09 — Historique des modifications des rapports terrain

- Demande : dans le portail partenaire, l'agent terrain voit d'abord ses rapports déjà envoyés et peut les modifier. Il ne voit que la dernière version, avec sa date de modification ; les admins Zwanga voient chaque version. Choix du porteur du projet : modification du backend et de zwanga-admin approuvée pour cette fonctionnalité uniquement, délai de modification de 7 jours.
- Routes déplacées de `partners.controller.ts` / `partners.service.ts` vers `src/partners/field-reports.*`, chemins inchangés :
  - `GET /partners/organizations/:id/field/reports` : les 60 derniers rapports de l'agent. `ORG_ADMIN` et `FIELD_SUPERVISOR` reçoivent en plus les 60 derniers de l'équipe, sans que ceux-ci évincent les leurs. Lecture permise si l'organisation est suspendue ou fermée.
  - `POST` sur le même chemin (10 par minute) : crée ou modifie le rapport du jour donné, toujours au nom de l'agent connecté. Exige une organisation active. Corps inchangé : `reportDate`, `contactsCount`, `zone`, `summary`, `obstacles`.
  - Nouveau : `GET /partners/admin/organizations/:id/field/reports/:reportId/revisions` (ADMIN, SUPER_ADMIN) renvoie `{ report, items }`, toutes les versions de la plus récente à la plus ancienne, ou 404 `Rapport inconnu`. La liste admin (100 rapports) ajoute `revisionCount`.
- Réponse côté agent : champs existants plus `createdAt`, `modifiedAt` et `editableUntil` (date du rapport + 7 jours). `modifiedAt` vaut `updatedAt` dès qu'il existe une deuxième version, ou, pour un rapport antérieur, si `updatedAt` dépasse `createdAt` de plus d'une minute ; sinon `null`. Le nombre de versions n'est pas envoyé à l'agent.
- Règles d'écriture : une date future ou invalide donne 400. Au-delà de 7 jours après la date du rapport (heure de Kinshasa), le POST renvoie 409 « Le délai de 7 jours pour ce rapport est dépassé… », que ce soit un envoi en retard ou une modification. Un résumé de moins de 10 caractères donne 400. Un envoi identique à la version actuelle ne crée pas de version et ne change pas `updatedAt`. Les versions sont numérotées sous verrou consultatif par agent et par jour, puis `SELECT … FOR UPDATE`, sans trou ni doublon en cas d'envois simultanés.
- Migration `1780000162000-FieldReportRevisions`, additive et réversible :
  - colonne `partner_field_daily_reports."revisionCount"` (1 par défaut) ;
  - table `partner_field_report_revisions` (`reportId`, `revision` unique par rapport, contenu complet, `createdAt`), supprimée en cascade avec le rapport ;
  - chaque rapport existant devient sa version 1, datée de son `updatedAt`. Les modifications faites avant cette migration ne sont pas reconstituées.
- Vérifications :
  - compilation (`tsconfig.build.json`) ;
  - `src/partners/field-reports.postgres.spec.ts`, 8 tests sur PostgreSQL 18 jetable : versions et masquage du compteur côté agent, envoi identique, 5 envois simultanés numérotés 1 à 5, délai de 7 jours, confidentialité entre agents, vue superviseur, routes admin 403/401/404, `agentId` forgé refusé, organisation suspendue, reprise et retour arrière de la migration ;
  - suites `src/partners`, `src/sms-marketing`, `src/admin/remaining-performance` : 355 tests réussis, 7 ignorés ;
  - lint propre sur les nouveaux fichiers.
- Limites : migration non appliquée, ni en local ni en production. À déployer avant le portail et zwanga-admin. Sans ce déploiement, le portail fonctionne mais affiche « Enregistré » au lieu de « Modifié », sans date de modification, et une modification écrase l'ancienne version sans trace ; zwanga-admin n'affiche aucun historique. Aucun commit ni déploiement.

## 2026-12-09 — SMS des agents terrain à leurs filleuls

- Demande : depuis le portail partenaire, un agent terrain envoie un SMS à un groupe de filleuls qu'il a sélectionnés. Choix du porteur du projet : SMS envoyés par Zwanga (son nom d'expéditeur, la chaîne SMS marketing existante, les numéros ne sont jamais montrés à l'agent). Modification du backend approuvée pour cette fonctionnalité uniquement ; la route `field/referrals` n'est pas modifiée.
- Routes (`src/partners/field-sms.*`), réservées aux membres terrain (`ORG_ADMIN`, `FIELD_SUPERVISOR`, `FIELD_AGENT`) d'une organisation où `FIELD_MARKETING` est actif, et à leurs propres filleuls directs :
  - `GET /partners/organizations/:id/field/sms` (30 par minute) : activation, fenêtre d'envoi, quota du jour, préfixe, exemple de lien de désinscription, cinq derniers envois ;
  - `POST` sur le même chemin (6 par minute, réponse 201) : `requestId` (UUID v4), `referralIds` (1 à 100, sans doublon), `message` (1 à 320 caractères). L'envoi exige une organisation active.
- Texte reçu : « Prénom (agent Zwanga) : » + message + lien « Stop SMS » existant. `{prenom}` est remplacé par le prénom du filleul ; les accents absents de l'alphabet GSM sont simplifiés dans les noms. Refusés : les liens (`SMS_LINKS_FORBIDDEN`), toute autre accolade (`SMS_UNKNOWN_PLACEHOLDER`), plus de deux SMS par filleul (`SMS_MESSAGE_TOO_LONG`).
- Exclusions, comptées par motif et jamais détaillées par personne : compte inactif, sans numéro, numéro invalide ou non vérifié, désinscrit, déjà contacté (SMS en file, ou envoyé depuis moins de `SMS_MARKETING_FREQUENCY_CAP_DAYS` jours ; plafond commun avec les campagnes admin), n'est plus filleul, numéro en double. Aucun numéro dans les réponses ni dans l'audit `field_send`.
- Quotas et rejeu : 100 destinataires par envoi ; `SMS_MARKETING_FIELD_DAILY_LIMIT` destinataires par agent et par jour (heure de Kinshasa), 100 par défaut, de 1 à 5 000 (hors bornes : `SMS_NOT_CONFIGURED`) ; dépassement : 429 `SMS_FIELD_DAILY_LIMIT`. Un même `requestId` renvoie la réponse initiale (`replayed: true`) ; avec un autre contenu : 409 `SMS_IDEMPOTENCY_CONFLICT`. Verrou consultatif par agent.
- Livraison : campagne `kind='field'` créée directement en `sending`, destinataires figés comme une campagne admin. Même fenêtre 08:00–20:00, même budget, même transport ; les envois terrain passent avant les campagnes admin. Avant chaque SMS, le worker revérifie l'agent (membre, organisation, `FIELD_MARKETING` et compte actifs) à la place de la permission admin `sms.send` ; sinon la campagne passe en pause (`PERMISSION_REVOKED`). Ces envois figurent dans la liste admin des campagnes (« Agent terrain · … ») et peuvent y être annulés ; leur duplication est refusée (409 `SMS_INVALID_STATE`).
- Rien ne part tant que `SMS_MARKETING_ENABLED` n'est pas activé et le fournisseur configuré : 503 `SMS_DISABLED` ou `SMS_NOT_CONFIGURED`, que le portail explique.
- Migration `1780000161000-FieldReferralSms` (additive, réversible) : `sms_campaigns.kind` (`admin` par défaut), `organizationId` (obligatoire pour `field`, interdit sinon) et index partiel des envois terrain par agent.
- Vérifications : compilation (`tsconfig.build.json`) ; `src/partners/field-sms.postgres.spec.ts`, 14 tests sur PostgreSQL 18 jetable (classement et confidentialité, rejeu, quota, messages refusés, limite de deux SMS, activation, priorité de livraison, duplication refusée, pause après le départ de l'agent, HTTP 401/400/403/201) ; suites SMS et partenaires : 348 tests réussis ; lint de production propre. Un échec isolé lors d'une exécution complète ne s'est pas reproduit.
- Limites : aucun SMS réel envoyé (fournisseur désactivé) ; migration non appliquée, ni en local ni en production ; aucun commit ni déploiement.

## 2026-12-06 — Expiration automatique des trajets courts bloqués en cours

- Règle confirmée : `ongoing`, distance routière strictement inférieure à 30 km,
  plus de 24 heures après `departureDate` (heure de départ prévue). Aucune dépose
  fictive ni opération de paiement/remboursement déclenchée.
- Module avec port de repository `src/trips/ongoing-expiry`, file BullMQ
  `ongoing-trip-expiry-v1` toutes les cinq minutes et secours cron API lorsque
  BullMQ est désactivé. Vingt candidats par passage ; baux SQL, calcul Google
  borné hors transaction, revalidation atomique des dates/points/statut.
- Nouveau statut persisté `expired`, audit d'expiration et notifications
  transactionnelles pour le conducteur et les passagers des réservations expirées.
  Les déposes et paiements déjà constatés restent intacts. Une distance inconnue
  n'expire jamais le trajet ; les vérifications différées sont reprises après une heure.
- Migration `1780000155000`, filtre admin et historique adaptés ; triggers contre
  la réouverture ou la dépose tardive par une ancienne sauvegarde GPS.
- Infra préparée : référence Google existante pour le worker, alarmes de la file,
  sans nouveau flag métier ni changement de capacité. Procédure et limites dans
  `docs/operations/background-jobs.md` et `infra-aws/docs/CHANGELOG.md`.
- Validation locale ciblée uniquement ; pas de test sur téléphone ni de déploiement.

## 2026-12-05 — Attente payante au point d'embarquement, arrêts demandés par le passager et traçage des éloignements

- Demande : si le conducteur attend plus de cinq minutes au point de récupération, chaque minute avant la validation de l'embarquement coûte 100 FC au passager ; un passager peut demander un arrêt pendant le trajet, et une attente de plus de 5 minutes active 100 FC par minute ; tracer les éloignements du passager pendant un trajet.
- Règles (`src/bookings/waiting/waiting.policy.ts`) : 5 minutes gratuites, puis 100 FC par minute **complète** (5 min 59 s = 0 FC, 6 min = 100 FC). Plafond de 55 minutes facturables par attente (une heure au total, 5 500 FC), demande d'arrêt valable 10 minutes sans réponse. **Règles validées par le porteur du projet le 2026-12-05** (elles étaient jusque-là des choix par défaut) : facturation à la minute complète, plafond, durée de validité d'une demande d'arrêt, aucune attente comptée avant l'heure de départ convenue, règle de fin de l'attente à l'embarquement, frais enregistrés mais non ajoutés quand le règlement a commencé, que le trajet est terminé ou gratuit, et exemption des courses déjà au point d'embarquement au moment de la migration. Les conditions (gratuité, tarif, plafond) sont enregistrées avec chaque attente : un futur changement de tarif ne modifie pas les attentes passées.
- Attente à l'embarquement : elle commence à l'arrivée du conducteur à 80 m du point de récupération (`driverPickupArrivedAt`, détection existante), jamais avant l'heure de départ convenue du trajet. Elle se termine à la première preuve que le conducteur n'attend plus : validation de l'embarquement, moment où les deux téléphones étaient ensemble (candidat d'embarquement automatique), ou dernière position GPS au point de récupération quand le véhicule est ensuite vu à plus de 150 m. Embarquement validé loin du point sans trace du départ : aucun frais (`departure_unknown`). Le passager est prévenu de la règle à l'arrivée du conducteur, puis une seule fois quand l'attente devient payante, puis du montant ajouté.
- Arrêts : `POST /bookings/:id/stops` (passager à bord, note facultative de 160 caractères), `POST .../stops/:stopId/start` et `.../decline` (conducteur), `PUT .../stops/:stopId/cancel` (passager, avant démarrage), `POST .../stops/:stopId/end` (passager « je suis de retour » ou conducteur « reprendre le trajet »), `GET /bookings/:id/waiting` (passager ou conducteur : conditions, attente à l'embarquement en cours avec estimation, arrêt ouvert, 10 derniers arrêts, 10 derniers éloignements, total des frais, possibilité de demander un arrêt). Le compteur démarre quand le conducteur démarre l'arrêt. Un arrêt se termine seul si le véhicule est à plus de 150 m de l'endroit où il s'est arrêté (`vehicle_moved`) ou au plafond (`max_duration`). Le « je suis de retour » du passager est refusé (409 `BOOKING_STOP_PASSENGER_AWAY`) si sa position GPS récente est à plus de 150 m du véhicule. Autres codes : 400 `BOOKING_STOP_UNAVAILABLE`, 409 `BOOKING_STOP_ALREADY_OPEN`, 409 `BOOKING_STOP_STATE_CHANGED`. Un seul arrêt ouvert par réservation (index unique partiel).
- Prix : les frais s'ajoutent en même temps à `grossPaymentAmount` et `paymentAmount` (jamais subventionnés : la subvention premier trajet garde son montant), cumulés dans `bookings.waitingFeeAmount`, sous verrou trajet puis réservation, dans la transaction qui enregistre l'attente. Les déclencheurs existants ajustent la réserve de commission cash du conducteur. Les frais ne sont ni proratisés par une interruption (`calculateInterruptionFare`, part fixe) ni mis à l'échelle par un changement de destination (`calculateDestinationChangeFare`). `waitingFeeAmount` est exposé dans la réponse des réservations.
- Frais enregistrés mais non ajoutés (`feeStatus = not_charged`, motif conservé) : règlement déjà commencé ou prépayé (`payment_started`), trajet terminé (`ride_finished` — un arrêt encore actif à la dépose est clos sans frais), trajet gratuit (`free_ride`), plafond de montant (`amount_limit`). Aucun montant déjà débité n'est modifié.
- Éloignements (`booking_passenger_separations`) : après l'embarquement, un épisode s'ouvre quand le passager est à 80 m ou plus du véhicule (positions GPS récentes des deux téléphones) et se ferme sous 50 m ; début, dernière observation, fin, distance initiale et maximale, positions du véhicule et du passager, arrêt associé le cas échéant. Trace seulement : aucun frais ni décision automatique n'en dépend. Un épisode encore ouvert à la fin du trajet garde `endedAt` vide ; `lastObservedAt` est la dernière preuve.
- Intégration : `BookingWaitingProgressService.onRideProgress` est appelé en premier pour chaque réservation par `AutomaticRideProgressService` à chaque évaluation GPS ; il n'échoue jamais vers l'appelant et n'exécute aucune requête SQL en régime établi (rien à surveiller). `AutomaticBoardingService` prévient le passager à l'arrivée du conducteur et règle l'attente avant les effets de l'embarquement ; une erreur de règlement de l'attente n'empêche jamais l'embarquement. Notifications transactionnelles (`data.type`) : `booking_pickup_wait_started`, `booking_pickup_wait_paid_started`, `booking_pickup_wait_charged`, `booking_stop_requested`, `booking_stop_started`, `booking_stop_declined`, `booking_stop_cancelled`, `booking_stop_paid_started`, `booking_stop_ended`.
- Migration `1780000154000-BookingWaitingAndStops` (additive, rejouable, réversible) : six colonnes sur `bookings` (`waitingFeeAmount` à 0 par défaut, `pickupWaitSettledAt`, `pickupWaitNoticeAt`, `pickupWaitEndedAt`, `activeStopStartedAt`, `passengerSeparatedSince`, toutes réservées au serveur), tables `booking_waits` et `booking_passenger_separations`. Les courses dont le conducteur est déjà au point d'embarquement au moment de la migration sont exemptées (aucune attente facturée rétroactivement). Le retour arrière supprime les tables et colonnes ; les prix gardent les frais déjà ajoutés.
- Comportements préservés : détection d'embarquement, d'absence, de dépose et fin de trajet inchangées ; aucun prix existant modifié ; aucune attente payante sur les trajets gratuits ; règlement à l'arrivée inchangé (il porte sur le montant incluant les frais).
- Vérifications automatiques : compilation (`tsconfig.build.json`) ; `src/bookings/waiting` 36 tests dont 19 sur PostgreSQL 18/PostGIS jetable (`AUDIT_TEST_POSTGRES_BIN` : migration rejouée, exemption, cycle d'un arrêt, subvention, passager éloigné, règlement commencé, refus/retrait/expiration, variantes d'attente à l'embarquement, départ détecté par l'historique GPS, fin automatique, éloignements, absence de SQL en régime établi, contraintes, retour arrière) ; suites `src/bookings`, `src/ride-declarations`, `src/tracking`, `src/driver-settlements` (949 tests réussis, 155 ignorés) ; tests d'architecture (18).
- Vérifications réelles sur le serveur local (`npm run start:dev`, base `localhost`, comptes synthétiques supprimés ensuite) : arrêt demandé, démarré et terminé par HTTP, 12 min 20 s → 7 minutes facturables → 700 FC, réservation à 10 700 FC, commission cash et réserve du conducteur ajustées ; attente à l'embarquement par positions GPS réelles du conducteur sur le socket de suivi : avis d'attente payante envoyé une fois, puis 13 min → 800 FC à la validation ; éloignement ouvert à 222 m (maximum 389 m) puis fermé par des positions réelles du passager sur le socket (`passenger_location_update`). La fin automatique d'un arrêt (`vehicle_moved`) a été vérifiée en exécutant le crochet de progression sur la base locale, pas par le socket. Migration appliquée à la base locale uniquement.
- Application mobile (`zwanga`, entrée du même jour dans son journal) : écrans passager et conducteur branchés sur ces routes et vérifiés sur l'émulateur Android contre l'API locale (demande, démarrage, arrêt payant, retour du passager : 300 FC ; reprise par le conducteur : 200 FC ; bandeaux d'attente à l'embarquement des deux côtés).
- Limites : durées raccourcies en base locale pour les essais (pas d'attente réelle de 12 minutes) ; notifications mises en file mais non reçues sur un téléphone (jetons de test) ; aucun trajet physique. Une sauvegarde concurrente d'une réservation lue avant l'ajout des frais pourrait théoriquement réécrire l'ancien montant (même risque préexistant que pour le changement de destination). Une subvention premier trajet attribuée seulement à l'arrivée s'appliquerait au total, frais compris. Pas encore appliqué en production ; aucun commit ni déploiement.

## 2026-12-04 — Non-régression de la dépose après changement de destination

- Scénario automatisé ajouté : acceptation d'une nouvelle destination sur une course commandée, passage à l'ancienne arrivée puis franchissement de celle-ci dans l'historique GPS, sans dépose ni règlement ; arrivée à la nouvelle destination, dépose unique et maintien du contrôle de paiement avant clôture. Ce test compose les services de changement, dépose et fin de trajet avec des dépôts simulés ; ce n'est pas un déplacement réel sur téléphone.
- Défaut supplémentaire reproduit puis corrigé : l'arrivée commune d'un trajet partagé pouvait forcer la dépose d'un passager dont la destination personnelle était différente. Une position proche ou un passage GPS récent à sa propre destination est maintenant exigé ; les autres passagers peuvent toujours être déposés normalement.
- Protection contre les évaluations GPS concurrentes : l'UPDATE de dépose compare atomiquement la destination observée avec la destination persistée (y compris le cas où elle était absente). Si elle a changé, aucun effet de règlement ou notification de dépose n'est lancé. Aucun appel Google ni effet externe n'est ajouté sous verrou.
- L'acceptation invalide explicitement l'ancienne invitation de confirmation d'arrivée (`arrivalPrompt`, protégée contre les sauvegardes ordinaires). Ordre des verrous harmonisé avec les déclarations de trajet : verrou de création, trajet, réservation.
- L'ancien test qui attendait une dépose à plus de 10 km de la destination individuelle vérifie désormais le maintien de la course ouverte. Les tests de panne Google couvrent l'estimation et la demande ; le formatage des montants reste couvert.
- PostgreSQL 18/PostGIS jetable : 32 tests réussis, comprenant la migration du module et le refus d'une évaluation GPS obsolète suivi de l'acceptation d'une évaluation à jour. Aucun changement de base de développement ou de production dans cette vérification ; aucune nouvelle migration pour ces garde-fous.
- Validation locale complémentaire : 182 tests métier réussis (13 suites ciblées), 18 contrôles d'architecture réussis, vérification TypeScript `tsc --noEmit -p tsconfig.build.json` réussie. La suite intégrale, un nouveau rejeu mobile physique et le déploiement ne sont pas couverts par cette validation.

## 2026-12-04 — Essais sur émulateur des zones de demande, de l'approche et du changement de destination

- Demande : tester sur émulateur les fonctionnalités de l'application et leur intégration au backend. Essais menés sur l'émulateur Android (build de développement, compte conducteur local déjà connecté) contre l'API locale (`npm run start:dev`, base `localhost`), avec des comptes de test synthétiques créés puis supprimés de la base locale.
- Corrections issues des essais (`src/bookings/destination-changes/`) :
  - Course commandée par un seul passager (`trips.tripRequestId` renseigné, aucune autre réservation en attente, acceptée, à embarquement incertain ou terminée) : à l'acceptation, l'arrivée du trajet (`arrivalLocation`, `arrivalReference`, `arrivalPoint`) suit la nouvelle destination et `destinationApproachNotifiedAt` / `destinationReachedAt` sont remis à zéro. Sans cela, la fin automatique de course (`automatic-trip-completion.service.ts`, qui ne lit que l'arrivée du trajet) aurait déposé le passager en passant à 25 m de l'ancienne destination. La décision prend d'abord le verrou de création de réservation du trajet (`lockTripBookingCreation`) pour qu'aucun passager ne rejoigne la course pendant ce choix. Trajets publiés et courses partagées : inchangés, seule la réservation change. La commande d'origine (`trip_requests`) n'est pas modifiée.
  - Une panne ou lenteur du calcul d'itinéraire Google pendant l'estimation renvoie désormais 503 `BOOKING_DESTINATION_ROUTE_UNAVAILABLE` avec un message indiquant que rien n'a été modifié, au lieu d'une erreur 500 générique.
  - Les montants des notifications (« demande », « acceptée ») sont écrits en francs entiers groupés (« 4 937 FC ») au lieu de « 4937.00 FC ».
- Vérifié sur le serveur réel pendant les essais : estimation, demande, acceptation, refus avec motif, annulation et expiration ; réservation mise à jour seulement à l'acceptation (destination, `paymentAmount`, `grossPaymentAmount`) ; calculs contrôlés à la main (ex. 4,674 km parcourus + 1,888 km restants à 752,33 FC/km = 4 937 FC ; retour à la destination d'origine = prix d'origine) ; la réserve de commission cash du conducteur suit le nouveau montant (déclencheurs existants) ; notifications push réellement reçues sur l'émulateur ; `GET /driver-dispatch/demand-zones` ; réception en approche (position envoyée près d'une zone après un déplacement de plus de 1 km : offre de dispatch créée 0,2 s plus tard) ; arrivée du trajet déplacée pour une course à la demande.
- Vérifications automatiques : 36 tests du dossier `destination-changes` (dont 3 sur PostgreSQL 18 jetable), `demand-zones.spec.ts` et `approach-dispatch.spec.ts` sur PostgreSQL 18/PostGIS jetable, compilation (`tsconfig.build.json`), tests d'architecture.
- Limites : le GPS de l'émulateur ne fournit aucune position ; la position du véhicule a été simulée par le socket de suivi (compte conducteur de test) ou directement en base locale (course du compte de l'émulateur). La réception en approche a été vérifiée par appels HTTP et non par un déplacement réel du téléphone. Le passage physique devant l'ancienne destination n'a pas été rejoué. Limite connue non traitée : sur un trajet publié, un passager dont la nouvelle destination se trouve au-delà de l'arrivée du trajet reste soumis à la fin automatique à l'arrivée du trajet (comportement antérieur à ce lot). Constat sans rapport avec ce lot : sur ce poste, un premier calcul d'itinéraire Google a dépassé le délai de 15 s (réseau local lent), le second a réussi grâce au cache. Aucun commit ni déploiement ; migrations `1780000152000` et `1780000153000` toujours non appliquées en production.

## 2026-12-04 — Réception des commandes en approche d'une zone

- Demande : un conducteur qui s'approche d'une zone de forte demande doit recevoir les commandes qui y attendent déjà, sans attendre le prochain passage du cron de dispatch.
- `src/trip-requests/dispatch/approach-dispatch.ts` (`claimApproachSearch`) : après une mise à jour de position (`PUT /driver-dispatch/position`) ou de présence (`PUT /driver-dispatch/presence`), une recherche de commandes proches est relancée pour ce conducteur s'il s'est déplacé d'au moins 1 km depuis sa dernière recherche, au plus une fois par minute, et seulement s'il est en ligne avec une position de moins de 5 minutes. La relance passe par le mécanisme existant `SequentialDispatchService.driverAvailable` (indice borné, jamais une autorisation) : éligibilité, exclusivité et délais de réponse restent décidés par le dispatch SQL inchangé.
- Migration `1780000153000-DriverApproachDispatch` : deux colonnes facultatives sur `driver_dispatch_presence` (`approachCheckedPosition`, `approachCheckedAt`), sans valeur par défaut ni reprise de données, réversible. Une valeur vide enregistre seulement le point de départ : aucun envoi en masse au déploiement.
- Précautions : la vérification s'exécute après la validation de la position, hors de sa transaction ; toute erreur (colonne absente pendant un déploiement progressif, base saturée) est ignorée avec un avertissement au plus une fois par minute et ne fait jamais échouer la mise à jour GPS. Le cron de dispatch reste le filet de sécurité. Les mises à jour GPS ordinaires (moins de 1 km) ne déclenchent toujours aucune recherche.
- Vérifications : compilation ; `approach-dispatch.spec.ts` (3 tests de câblage, 4 sur PostgreSQL 18/PostGIS jetable dont la migration et son retour arrière) ; suite existante `dispatch-postgres.spec.ts` exécutée sur PostgreSQL 18 jetable (176 tests réussis) ; suite `src/trip-requests`. Migration appliquée à la base locale de développement. Non vérifié : `sequential-dispatch.postgres.spec.ts` (exige un Redis de test dédié) et le parcours complet sur téléphone. Aucun commit ni déploiement ; pas encore appliqué en production.

## 2026-12-04 — Zones de forte demande pour les conducteurs

- Demande : le conducteur voit les zones où il y a beaucoup de commandes et peut s'en approcher pour en recevoir. Lecture seule, sans migration ; le dispatch n'est pas modifié.
- `GET /driver-dispatch/demand-zones` (rôle conducteur, 12/min, `no-store`), `latitude`/`longitude` facultatifs (sinon dernière position connue, 400 `DRIVER_POSITION_REQUIRED` s'il n'y en a pas). Code : `src/trip-requests/dispatch/demand-zones.ts`.
- Les commandes sont agrégées sur une grille d'environ 1,1 km dans un rayon de 30 km : par zone, `recentRequests` (passagers distincts ayant commandé depuis 60 min), `waitingRequests` (commandes encore sans conducteur), `nearbyDrivers` (autres conducteurs localisés depuis moins de 30 min à 2,5 km), `level` (`low`/`medium`/`high`, abaissé quand des conducteurs sont déjà sur place), `distanceMeters`, `withinReceptionRadius` et `approachMeters` (distance à parcourir pour entrer dans le rayon de réception de 5 km du dispatch). Une zone apparaît avec au moins une commande en attente ou deux passagers récents ; 30 zones au plus.
- Seules les commandes que ce conducteur peut recevoir comptent : type de véhicule actif compatible, non réservées à un autre conducteur, départ dans l'heure, pas ses propres commandes. Aucune adresse, aucun passager ni identifiant de commande n'est renvoyé, seulement le centre de la zone.
- `receivingOrders: false` signale au conducteur qu'il voit les zones mais doit se mettre en ligne pour en recevoir les commandes.
- Réception en s'approchant : le dispatch existant suffit et n'est pas modifié. Les nouvelles commandes de la zone sont proposées d'après la dernière position du conducteur, et les commandes déjà en attente sont réexaminées par le cron de dispatch (`DriverDispatchService.tick`, toutes les 5 s, chaque commande au plus tard après 30 s) avec une nouvelle recherche de conducteurs proches. Depuis l'entrée « Réception des commandes en approche d'une zone » ci-dessus, un déplacement d'au moins 1 km relance aussi la recherche immédiatement.
- Vérifications : compilation, `demand-zones.spec.ts` (2 tests de règle, 5 sur PostgreSQL 18/PostGIS jetable via `AUDIT_TEST_POSTGRES_BIN`), suite `src/trip-requests`, tests d'architecture, requête exécutée sur la base locale réelle (26 ms, 238 commandes). Aucune migration nécessaire : la requête s'appuie sur les index existants de `departureDateMax` et `departurePoint`. Aucun commit ni déploiement. L'écran carte de l'application mobile reste à faire.

## 2026-12-04 — Changement de destination par le passager pendant le trajet

- Demande : un passager embarqué peut modifier sa destination pendant le trajet ; le prix s'ajuste selon le parcours. Règle validée par l'utilisateur : distance déjà parcourue + nouveau parcours restant, au tarif kilométrique convenu, accord du passager puis du conducteur, règlement du nouveau montant à l'arrivée.
- `src/bookings/destination-changes/*` : `POST /bookings/:id/destination-change/preview` (estimation), `POST /bookings/:id/destination-change` (demande avec `confirmedPassengerAmount`, refusée en 409 `BOOKING_DESTINATION_FARE_CHANGED` si le prix a bougé ; le filtre d'erreurs global ne transmet que le code et le message, pas le nouveau devis : le client redemande l'estimation), `GET` (dernière demande, passager ou conducteur), `POST .../decision` (conducteur : `accept`, `reason`), `PUT .../cancel` (passager).
- Calcul (`destination-change.policy.ts`) : nouveau brut = brut actuel × (parcouru + nouveau restant) / (parcouru + ancien restant), distances routières Google depuis la position GPS récente du véhicule. Plancher de 2 500 FC par place, jamais au-dessus du prix déjà convenu ; trajet gratuit inchangé ; subvention premier trajet conservée avec son plafond de 7 500 FC.
- Seule la réservation du passager change (destination, `grossPaymentAmount`, `paymentAmount`, `zwangaSubsidyAmount`) ; l'itinéraire du trajet et les autres passagers ne sont pas modifiés. Rien n'est appliqué avant l'acceptation du conducteur. Exception ajoutée après les essais sur émulateur (entrée ci-dessus) : pour une course commandée par ce seul passager (`tripRequestId`), l'arrivée du trajet suit la nouvelle destination.
- Refusé si la réservation n'est pas acceptée, embarquée et en cours, ou si un règlement a commencé (paiement initié ou réussi, espèces reçues, paiement mixte, tarif d'interruption verrouillé) : aucun montant déjà débité n'est modifié.
- L'estimation expire après 3 minutes ou si le véhicule s'est éloigné de plus de 1 km du point de calcul ; une demande sans réponse expire et ne bloque pas la suivante. Une seule demande en attente par réservation (index unique partiel). Notifications transactionnelles au conducteur et au passager à chaque étape.
- Migration `1780000152000-BookingDestinationChanges` : table `booking_destination_changes` (historique des demandes, montants et distances), réversible.
- Vérifications : compilation, 28 tests unitaires du dossier, suites `src/bookings` et `src/database`, tests d'architecture, et migration exécutée sur PostgreSQL 18/PostGIS jetable (`destination-change-migration.postgres.spec.ts`, `AUDIT_TEST_POSTGRES_BIN`). Migration appliquée le 2026-12-04 à la base locale de développement (`npm run migration:run:prod`), aucune autre en attente ; pas encore appliquée en production, aucun commit ni déploiement. Les écrans de l'application mobile restent à faire.

## 2026-12-04 — Carte d'agent terrain vérifiable par QR

- Demande : l'agent terrain complète son profil pour obtenir une carte d'identité virtuelle (photo, QR), voit et partage son lien de parrainage en QR. Ajout au backend autorisé par l'utilisateur pour cette fonctionnalité : routes en lecture seule, sans migration, ni commit ni déploiement.
- `src/partners/field-agent-card.*` : `GET /partners/organizations/:id/field/card` (agent connecté, accès `fieldMember`) renvoie l'état de sa carte, les conditions remplies (photo, prénom et nom, identité approuvée) et `cardId` seulement si la carte est valide. `GET /public/field-agents/:cardId` (`@Public`, 30/min, `no-store`, `noindex`) sert la page de vérification ouverte par le QR.
- Identifiant de carte = `partner_members.id` (UUID existant), comme la fiche publique conducteur : pas de secret QR ni de migration. Carte valide seulement si l'adhésion est active, le rôle FIELD_AGENT ou FIELD_SUPERVISOR, l'organisation et son type FIELD_MARKETING actifs, le compte actif, la photo et les deux noms renseignés et le dernier dossier d'identité approuvé. Toute perte de l'une de ces conditions invalide la carte immédiatement.
- Réponse publique : prénom, initiale du nom, photo (URL HTTPS signée via `publicPhotoUrl`, jamais de clé brute), organisation, rôle, date d'adhésion. Ni téléphone, ni nom complet, ni identifiant de compte ; carte inconnue ou invalide : même 404.
- Profil et lien de parrainage : routes existantes `PUT /users/me` (photo, noms ; noms protégés après validation KYC) et `GET /referrals/me` (code, lien de partage), utilisées par le portail.
- Vérifications : `field-agent-card.postgres.spec.ts` (`AUDIT_TEST_POSTGRES_BIN`) sur PostgreSQL jetable, 5 tests dont 9 cas d'invalidation. Aucun déploiement.

## 2026-12-03 — Filleuls des agents terrain dans le portail partenaire

- Demande : chaque agent terrain voit ses filleuls, leur statut, leur fiche, leurs trajets et ce que chacun lui rapporte ; l'ajout manuel d'un conducteur disparaît de son interface. Ajout au backend autorisé par l'utilisateur, en lecture seule et sans migration.
- `src/partners/field-referrals.*` : `GET /partners/organizations/:id/field/referrals` (filtres `drivers`/`progress`/`all`, recherche, pagination), `/:userId` et `/:userId/trips`. Accès par `PartnersService.fieldMember` (rendu public), périmètre limité à `referredByUserId` = utilisateur connecté ; 404 identique pour un compte inconnu et le filleul d'un autre agent.
- Statut issu de `buildProfileState` ; gains issus de `ReferralsService.getReferrals`. Ni téléphone, ni nom complet, ni montant payé par le filleul. Trajets terminés comme conducteur uniquement, départ et arrivée masqués pour un trajet privé.
- `PartnersService` : l'objectif mensuel de l'agent et les premiers trajets de l'équipe comptent aussi les filleuls dont le premier trajet suit le rattachement. Un conducteur déjà démarché par l'équipe n'est compté qu'une fois. `zwanga-admin` affiche le même total d'équipe.
- Règles de rémunération inchangées : abonnements payés et réservations payées par le filleul passager.
- Contact WhatsApp, ajouté à la demande de l'utilisateur, dérogation assumée au §2.2 : le lien wa.me rend le numéro visible à l'agent. `GET /partners/organizations/:id/field/referrals/:userId/contact` renvoie `{ whatsappNumber }` (chiffres au format wa.me, via `whatsappNumber` de `field-phone.ts`). Lu au clic seulement, jamais dans la liste ni la fiche. Organisation ACTIVE exigée (`fieldMember(..., true)`), filleul direct de l'agent, compte non restreint, sinon 403/404. Limite de 20 lectures par minute, `no-store`, journal `Field referral contact read` avec les identifiants seulement, sans le numéro.
- Vérifications : suites `src/partners`, `src/referrals` et `remaining-performance` réussies, dont `field-referrals.postgres.spec.ts` (`AUDIT_TEST_POSTGRES_BIN`) sur PostgreSQL jetable. Essai ponctuel sur le schéma des entités : 3 000 filleuls et 15 000 trajets lus en 0,7 s en local. Aucun déploiement.

## 2026-11-27 — Préparation des campagnes SMS promotionnelles (désactivées)

- Module dédié `src/sms-marketing`, contrat admin existant, permissions contrôlées sur les comptes actifs en base, brouillons/révisions/tests obligatoires, estimation agrégée, programmation et suivi paginé. Aucun changement des styles admin ni du transport, des messages ou des budgets OTP.
- Migration `1780000149000-SmsMarketing` : file SQL et baux, plafonds globaux, intentions idempotentes, audit et désinscriptions conservées après suppression du compte. Le guide PostgreSQL a orienté les transactions courtes sans appel fournisseur et les index partiels ; les listes regroupent leurs statistiques pour éviter les requêtes par ligne.
- GET public sans effet et POST de désinscription idempotent, codes aléatoires partagés avec les tests, masquage des numéros et des chemins dans les logs. Aucun rejeu automatique d'une soumission incertaine. Transport frère via le proxy privé, instrumentation sortante et SQL supprimée ; routes SMS exclues du traçage HTTP ADOT entrant, autres routes conservées. Tests réseau uniquement avec origine/proxy de boucle locale simulés.
- PDF Mobishastra v1.3 fourni et examiné : ambiguïtés Unicode et concaténation conservées comme blocages, pas de callback de livraison ni de format de solde inventé. Domaine court, expéditeur promotionnel, qualification AWS et conformité à confirmer. Envoi désactivé, aucune opération AWS ni SMS réel. Détails, mesures locales et écarts : [guide SMS marketing](sms-marketing.md).
- Validation locale : 102 tests SMS réussis, dont les 83 politiques/PostgreSQL rejoués après les derniers ajustements ; 166 tests OTP réussis et 17 Redis ignorés faute d'instance dédiée configurée ; build NestJS réussi. Estimation synthétique 50 000 comptes : 1 498 ms ; six soumissions via proxy local simulé à 1,75/s, sans trace sensible. Runtime local Node 24.11.0 : revalidation de release requise sous la version minimale du projet, 24.22.1. Pas de recette navigateur ni de mesure de production.

## 2026-11-26 — Identifiants publics des passagers et transfert du HTML conducteur au site

- Problème : la liste des co-passagers ne permettait pas de cibler un profil ou une conversation ; le backend hébergeait la présentation HTML du QR conducteur. Le mobile utilise désormais le profil authentifié existant et la messagerie directe existante ; le site héberge la page publique.
- `src/trips/trip-co-passengers.service.ts` sélectionne et sérialise uniquement `profile.id` en plus du prénom, avatar, nombre de places et identifiant de réservation déjà autorisés. `userId` reste nul quand la jointure du profil actif échoue. Le guide PostgreSQL a orienté la conservation de la projection minimale et du contrôle d’appartenance dans la même lecture. Aucun accès supplémentaire aux réservations, numéros, paiements ou coordonnées ; pas de schéma ni migration. Résumé du contrôleur actualisé. Tests service et PostgreSQL complétés avec les identifiants distincts et le cas profil inactif.
- `PublicDriverController` conserve `GET /public/drivers/:id` avec les mêmes contrôles et champs publics. `GET /public/drivers/:id/card` valide l’UUID puis répond **302, corps vide**, vers le site ; plus aucune lecture SQL ni HTML à cet endroit. `public-driver.web-link.ts` construit le lien à partir de la configuration de déploiement uniquement : `ZWANGA_PUBLIC_WEB_URL`, à défaut `FRONTEND_URL`, puis domaine public par défaut. URL HTTPS, ou HTTP loopback en local ; rejet des identifiants intégrés, query, fragment et protocoles dangereux. Aucun usage du Host ou de paramètres du visiteur pour choisir le domaine.
- Le fichier suivi `src/users/public-driver/public-driver.html.ts` est supprimé (récupérable dans Git) : rendu, styles et indisponibilité sont transférés à `zwanga-web/app/conducteurs/[id]`. Les anciens QR restent des points d’entrée compatibles. Le JSON continue de retourner 404 pour un profil absent/non public ; la page du site décide de l’état visuel. Les identifiants mal formés sur l’ancien lien produisent désormais 400, avant toute requête SQL. No-store, noindex, protection anti-frame et limitation des requêtes conservés. Les crédits restent « type + actif/soldé », sans montant/retard.
- Résultats : **24 tests unitaires/HTTP ciblés**, puis **22 tests avec PostgreSQL temporaire réel**, réussis. Suites : `trip-co-passengers.service.spec.ts`, `.controller.spec.ts`, `.postgres.spec.ts`, `public-driver.spec.ts`, `.postgres.spec.ts`, `chat/direct-conversation.spec.ts`. Variables opt-in des deux suites PostgreSQL pointant vers les binaires de test ; clusters jetables nettoyés, aucune base applicative touchée. TypeScript des sources de production réussi. Lint élargi aux fixtures historiques non propre (types `any` Supertest, méthode non liée, mock async sans await) ; cela n’est pas annoncé comme un lint intégral réussi.
- Contrôle final : ESLint ciblant seulement les fichiers de production modifiés réussi ; diff ciblé sans erreur. Les erreurs du lint élargi concernent les fixtures historiques décrites ci-dessus.
- Livraison : changements locaux, aucun déploiement. D’abord rendre `/conducteurs/:id` disponible sur le site, vérifier sa configuration API et son domaine, puis déployer la redirection et le mobile. Le rendu SSR regroupe les lectures sous l’IP serveur du site : capacité et quota de l’API publique (30/minute/IP existant) à vérifier avant ouverture à grande échelle, sans contournement de cette protection. Le build du site signale une alerte de sécurité Next.js, à traiter avant publication. Voir [journal mobile](../../zwanga/docs/CHANGEMENTS_TECHNIQUES.md) et [journal web](../../zwanga-web/docs/CHANGEMENTS_TECHNIQUES.md) pour les contrôles et limites.

## 2026-11-26 — Comptage cash unique par trajet et recouvrement après commission

- Décisions confirmées par l’utilisateur : une seule infraction pour toutes les réservations d’un trajet ; pénalités prélevées sur le solde conducteur après commission et reliquat récupéré sur les crédits ultérieurs. Aucun supplément passager. Premier trajet exceptionnel : avertissement, 0 FC ; suivants : 3 000 FC chacun ; quatrième trajet = troisième récidive, blocage des nouvelles courses puis désactivation après fin et règlement des courses en cours.
- Migration préparatoire `src/database/migrations/1780000145000-DriverCashExceptions.ts` et `sql/driver-cash-exceptions.ts` adaptées en place : elles n’ont encore été appliquées à aucune base applicative durant ce travail. `driver_cash_exceptions` garde l’autorisation et la réception de chaque réservation ; nouvelle table `driver_cash_exception_trips`, clé primaire `tripId`, premier reçu lié par clé étrangère, rang unique conducteur, pénalité et montant effectivement recouvré. Index des clés étrangères ajoutés. Aucune reprise historique, aucun retour arrière destructeur, garde de diffusion toujours initialisé désactivé. Le guide PostgreSQL a orienté les clés/index et les transactions courtes sans réseau.
- Réception : verrou de portefeuille identique à celui des commissions, puis lecture/création du seul incident du trajet. Deux passagers du même trajet peuvent confirmer simultanément le même rang sans doubler le compteur, la pénalité ou la notification. Deux trajets différents concurrents exigent une nouvelle lecture du rang pour le second. Une réception tardive d’un ancien trajet réutilise son incident même après d’autres récidives. Libérer une autorisation non encaissée ne supprime ni les autres autorisations ni l’incident déjà confirmé.
- Recouvrement : `zwanga_cash_exception_collect` réutilise le collecteur de commissions avant la pénalité et conserve les réserves, la provenance des jetons et l’interdiction de solde négatif. Une dette de commission non résolue empêche le débit de pénalité. Le reliquat est enregistré, sans être présenté comme remboursé ; les prochains crédits positifs de jetons reprennent le recouvrement, y compris partiel. Recherche indexée des pénalités encore dues et sortie immédiate sans second rapprochement de commissions pour les portefeuilles ordinaires/le premier avertissement gratuit. Aucun benchmark de capacité n’est déduit de ces protections. Journal financier `cash_penalty` séparé, rattaché au trajet ; taux et tarifs passagers inchangés.
- API `src/driver-finance/cash-exception-policy.ts` : message conducteur explicitant le recouvrement et signal `alreadyCountedForTrip`, avec `penaltyAmount=0` pour une autre réservation d’un trajet déjà compté. Rang, pénalité et ce signal ne sont pas exposés au passager. Les confirmations utilisent toujours le rang serveur et l’accusé de lecture explicite, pas un montant de sanction fourni par le client. Travail mobile associé dans [le journal mobile](../../zwanga/docs/CHANGEMENTS_TECHNIQUES.md).
- Tests : `test/driver-cash-exceptions-postgres.ts` et nettoyage du harness `src/database/driver-finance-postgres.spec.ts` adaptés à la nouvelle table. Nouveaux cas multi-passagers séquentiels/concurrents, unique pénalité de récidive, deux trajets concurrents, quatrième trajet et rollback, réception tardive, retrait d’une autorisation, commission prioritaire et recharges partielles/concurrentes. Résultat final : **180 tests PostgreSQL/PostGIS réussis** sur clusters isolés (147 financiers, 33 cycle de compte/secours cash ; 3 cas historiques optionnels ignorés), **51 tests unitaires backend** et **94 JavaScript mobiles**. La passe groupée avait 2 échecs de préparation : dépassement du délai de 5 s dans un `beforeEach` financier historique, suivi d’un doublon de fixture utilisateur. Relance de la suite financière seule avec `--testTimeout=30000` : 147 réussites en 132 s. Aucun délai de production changé ; pas de prétention à une recette complète native.
- Vérifications complémentaires : compilation TypeScript mobile/backend production, lint des fichiers ciblés et diff check réussis. Trois aperçus RN-Web hors ligne réussis et captures inspectées, dont 320×568 à 200 % avec défilement interne : pas de débordement horizontal et actions atteignables. Ces aperçus ne certifient pas les composants natifs, l’envoi de push ou les fournisseurs de paiement.
- Aucun déploiement, aucune migration de la base applicative ni activation de règle. Pas de paiement/push réel ou essai physique Android/iOS ; une recette connectée et des clients compatibles restent nécessaires avant activation. La vue consolidée des pénalités restant dues et les opérations administratives de recouvrement ne sont pas ajoutées ici.

## 2026-11-26 — Exceptions cash conducteur et désactivation après fin de course (non activé)

- Périmètre métier validé : avertissement gratuit une fois par conducteur, commission toujours due ; 3 000 CDF à chaque récidive ; troisième récidive = quatrième incident, avec blocage des nouvelles courses puis désactivation après déposes et règlements des courses en cours. Pas de coupure volontaire des sessions, du GPS ou des confirmations pendant ce sursis.
- **Statut de cette première préparation : remplacé par l’entrée ci-dessus.** Le comptage par réservation était provisoire. L’utilisateur a confirmé depuis le comptage unique par trajet et le recouvrement sur le solde conducteur après commission ; migration et tests adaptés. Le garde reste désactivé. La consultation consolidée du reliquat et la gestion administrative du recouvrement restent à compléter. Aucun changement de base applicative ni déploiement effectué.
- Migration `src/database/migrations/1780000145000-DriverCashExceptions.ts`, SQL `sql/driver-cash-exceptions.ts`, ajout à l’index. Exige une transaction, borne l’attente de verrou à 5 s et les instructions à 30 s, vérifie exactement la définition attendue de `zwanga_booking_cash_guard` après `ArrivalCashFallback1780000143000` avant modification. Retour arrière destructeur refusé ; historique financier conservé, correction par migration en avant. Le guide PostgreSQL a orienté les clés étrangères/index, les verrous de portefeuille et les essais isolés.
- Structure initiale, désormais séparée comme décrit plus haut : `driver_cash_exceptions` conserve les autorisations/réceptions et `driver_cash_exception_trips` porte les rangs/pénalités par trajet ; `driver_cash_restrictions` porte le blocage et la désactivation. Pas de reprise des anciens paiements comme infractions. `driver_cash_exception_rollout` est initialisée à **enabled=false** : appliquer la migration seule ne crée pas d’exception ni de pénalité. Désactiver ultérieurement le garde empêche les nouvelles exceptions, sans effacer une réception déjà engagée, un reliquat ou une restriction.
- L’exception ne contourne la réserve de commission qu’après une dépose réelle, pour une réservation terminée, en CDF, initialement en jetons/électronique, non payée, non mixte et sans encaissement cash. La période initiale des six trajets cash et le secours normal avec fonds suffisants ne sont pas des infractions. Un blocage administratif du portefeuille reste bloquant. Les nouvelles réservations et la sélection avant arrivée conservent les règles normales. Les protections des fournisseurs et des recharges de `TokenCashFallbackService` ne sont pas supprimées.
- L’infraction est comptée par le trigger de **réception réelle**, pas par le changement de mode ni une déclaration passager. `CashReceiptsService.confirm` transmet un accusé de lecture transactionnel lié à l’identifiant et au rang (`cashExceptionOccurrence`, validé par le DTO). Le verrou commun du portefeuille sérialise deux encaissements concurrents ; un rang obsolète impose une nouvelle lecture avec HTTP 409. Réception, pénalité, restriction et notification durable sont atomiques ; un nouvel appui ou un rollback ne crée aucun doublon. Une exception seulement autorisée est retirée si le mode redevient non cash avant encaissement.
- Prélèvement préparatoire : 3 000 CDF par récidive, distinct de la commission de 5 %, sans modifier le prix passager. `cash_penalty` est ajouté au type de journal. Le débit est limité au solde libre après réserves, distingue les origines de jetons et ne crée pas de solde négatif ; la partie non collectée reste due. Le trigger des crédits intervient après les triggers existants de commission/crédit matériel. Les tests couvrent un prélèvement partiel puis la régularisation sur recharge. Ce choix de recouvrement reste soumis à confirmation métier.
- `src/driver-finance/cash-exception-policy.ts` projette le message, le rang et les conséquences pour le conducteur propriétaire ; le passager reçoit seulement un avertissement de cash exceptionnel. `driver-finance.service.ts` conserve les modes publiés, n’expose aucune réserve/dette privée du conducteur et n’autorise le secours qu’après arrivée. Avertissement visible pendant le trajet sans exécuter de paiement. Les nouveaux codes SQL sont traduits par `api-exception.filter.ts` sans exposer de requête ni donnée privée.
- Au quatrième incident, les triggers d’admission bloquent publication/démarrage d’une nouvelle course, nouvelle réservation/acceptation et nouvelle affectation/offre. La reprise d’un trajet déjà démarré, sa clôture et ses règlements restent possibles. `CashRestrictionRetirementService`, enregistré dans `DriverFinanceModule`, traite au plus dix comptes toutes les 30 s. Il exclut les trajets en cours et les réservations terminées dont le montant/règlement reste non résolu. Une absence de montant est conservatrice : elle retarde la désactivation et nécessite une régularisation, pas une annulation silencieuse.
- La désactivation réutilise `AccountLifecycleService` : contrôle d’embarquement sous verrou, conservation des finances, annulation des engagements futurs et retrait des sessions seulement quand le compte peut être clôturé. Nouveau callback optionnel `beforeRetirement`, après verrouillage des trajets et avant mutations : il revérifie les courses/paiements pour couvrir un changement entre présélection et désactivation. Échec = rollback et nouvel essai ultérieur, sans fermeture forcée. Les autres appels de désactivation/suppression conservent leur comportement.
- Vérifications : **51 tests unitaires réussis sur six suites** (politique de projection, migration, worker, reçus cash, choix à l’arrivée et cycle de compte). **173 tests PostgreSQL/PostGIS réussis**, trois cas historiques optionnels ignorés, via `driver-finance-postgres.spec.ts`, `account-lifecycle-postgres.spec.ts` et `token-cash-fallback-postgres.spec.ts` sur des clusters jetables avec leurs trois variables opt-in activées. Les nouveaux scénarios se trouvent dans `test/driver-cash-exceptions-postgres.ts` : premier avertissement, deux réceptions concurrentes, rang obsolète, quatrième incident, interdiction de nouvelles courses, fonds réguliers/blocage administratif, avant-arrivée/paiement acquis, garde désactivé, débit partiel/recharge, rollback et confidentialité. Aucun appel fournisseur ou compte utilisateur réel.
- TypeScript des sources de production et ESLint des nouveaux fichiers réussis, diff ciblé sans erreur. Mobile : 88 tests ciblés réussis lors de cette première préparation, rappel et avertissement accessibles en aperçu RN-Web (pas natif), décrits dans [le journal mobile](../../zwanga/docs/CHANGEMENTS_TECHNIQUES.md). Les chiffres ne constituent pas une recette complète de l’application. Les choix métier ont depuis été confirmés (entrée ci-dessus). Avant activation : vérifier le suivi GPS natif pendant le sursis, tester une séquence connectée multi-comptes et déployer les versions mobiles compatibles avec l’accusé de lecture. Ne pas activer avec d’anciens clients ne sachant pas confirmer les conséquences. Aucun déploiement autorisé ou effectué ici.

## 2026-11-26 — Numéros réservés après suppression de compte

La suppression d'un compte interdit désormais la création d'un autre compte avec son numéro, y compris sous une autre écriture (`0…`, `+243…`, `00243…`). Le profil reste anonymisé ; seule la réservation du numéro canonique est conservée dans la table interne `user_phone_identities`, sans lien vers le compte supprimé. Cette conservation permanente doit être expliquée dans l'information sur la suppression des comptes. Une désactivation ou suspension seule n'est pas assimilée à une suppression par ce correctif.

- Migration `ReserveDeletedAccountPhones1780000144000` : marqueur explicite `users.deletedAt`, réservation définitive, déclencheur de protection pour les insertions, changements de numéro et suppressions physiques. La réservation et la suppression font partie de la même transaction. Une suppression échouée ne bloque pas le numéro. L'index unique existant arbitre les opérations concurrentes ; aucun appel externe sous verrou. Le guide PostgreSQL a orienté ces protections.
- Réponse HTTP **409**, code **`PHONE_PREVIOUSLY_DELETED`**, message : « Ce numéro de téléphone était associé à un compte supprimé. Il ne peut plus être utilisé pour créer un nouveau compte. » Vérification avant l'OTP d'inscription, avant les créations téléphone/Google/Apple, puis contrôle final en base pour toutes les écritures. Les erreurs SQL sont traduites sans exposer le numéro ni la requête. Le parcours d'inscription mobile existant affiche déjà le message serveur.
- Historique : reprise des comptes portant la signature d'anonymisation et des numéros encore identifiables. Les numéros déjà effacés et dont la réservation a disparu ne sont pas récupérables par cette migration. Aucun utilisateur existant n'est fusionné ou supprimé, aucun numéro n'est extrait des journaux.
- Livraison : appliquer cette migration avant de démarrer le nouveau backend. Attente de verrou bornée à 3 s et délai par instruction de 30 s ; en cas d'expiration, la transaction est annulée et la migration reste à reprendre dans une fenêtre adaptée. Le déclencheur reconnaît aussi l'anonymisation de l'ancien backend pendant la transition. Le retour arrière automatique est refusé pour ne pas libérer des numéros déjà interdits. Aucune migration applicative ni modification AWS effectuée durant la préparation locale.
- Vérifications : **704 tests réussis sur 40 suites** authentification/utilisateurs et filtres admin, après adaptation de deux anciennes fixtures à la nouvelle lecture SQL ; **73 tests PostgreSQL réussis** sur des clusters jetables (56 identité/inscription, 17 cycle de suppression), avec migration réellement exécutée. Première passe ciblée : 103 tests réussis, incluant le filtre d'erreurs HTTP. Cas couverts : formats équivalents, inscription concurrente à une suppression, suppression physique, répétition de suppression, rollback, tentative de réactivation, parcours Google/Apple/OTP et conservation des réservations/historiques. Compilation TypeScript réussie. Aucun SMS, fournisseur, base applicative ou compte AWS sollicité ; le rendu mobile natif n'a pas été testé. Les suites PostgreSQL concernées sont déjà activées dans les workflows CI.

## 2026-11-26 — Secours cash à l’arrivée, même sans cash annoncé

- Périmètre autorisé : choix explicite du passager après un paiement initialement prévu en jetons ou Mobile Money ; l’utilisateur confirme que le conducteur n’a pas besoin d’avoir annoncé le cash. Aucun déploiement ni migration de base applicative effectué.
- `src/driver-finance/driver-finance.service.ts` conserve `acceptedPaymentModes` et ajoute le signal `cashFallbackAvailable`/la disponibilité cash pour une réservation terminée avec dépose confirmée, montant positif, non réglée et non mixte. Les conditions de réserve/commission cash restent exigées. Aucun solde conducteur supplémentaire exposé. Les options avant réservation et l’autorisation du paiement mixte ne changent pas.
- `src/bookings/token-cash-fallback.service.ts` supprime seulement la condition de cash publié pour le secours complet. Appartenance, dépose, montant, absence de règlement existant, verrou pessimiste de réservation et barrières aux collectes concurrentes sont conservés. Une recharge opérateur tardive reste créditée au portefeuille, pas dépensée sur la course passée en cash. Le parcours général `BookingsService.updatePaymentMode` reste inchangé : réconciliation d’un règlement direct en attente, refus s’il est encore inconnu ou déjà réussi, pas de confirmation automatique de remise d’argent.
- Migration préparée `src/database/migrations/1780000143000-ArrivalCashFallback.ts`, enregistrée dans `migrations/index.ts` : remplace uniquement la condition d’admissibilité du mode dans `zwanga_booking_cash_guard`. Exception pour une transition points/electronic vers cash d’une réservation déjà terminée/déposée, toujours sur le même trajet, sans règlement réussi, encaissement ni paiement mixte. Pas d’exception pour une création de réservation ou un changement avant arrivée. Définition attendue vérifiée, transaction imposée, `lock_timeout` 5 s et `statement_timeout` 15 s ; aucune ligne historique réécrite, aucun taux/débit/ordre de verrou modifié. Retour arrière automatique refusé pour préserver les choix déjà enregistrés. Le guide PostgreSQL a orienté cette modification étroite et les tests de concurrence sur instance temporaire.
- Tests : **29 unitaires réussis** (`driver-finance.service.spec.ts`, `booking-payment-recovery.spec.ts`, `arrival-cash-choice.spec.ts`, `arrival-cash-fallback.spec.ts`) ; **147 PostgreSQL réussis**, avec trois scénarios historiques opt-in ignorés. Suites `driver-finance-postgres.spec.ts` avec le nouveau `test/arrival-cash-commission-postgres.ts`, et `token-cash-fallback-postgres.spec.ts`. Migration réellement exécutée sur cluster isolé : cash non annoncé, commission unique, prix conservé, refus avant arrivée/après paiement, réserve insuffisante et rollback, absence de débit jetons et concurrence du secours dédié. Première passe bloquée par PostGIS absent sous PostgreSQL 17 et par une fixture restant dans la franchise historique ; passe corrigée réussie sous PostgreSQL 18/PostGIS. Pas de lecture de `.env`, de connexion à la base applicative, d’appel de paiement ou de push réel ; clusters temporaires arrêtés/supprimés.
- Vérifications techniques : compilation TypeScript des sources de production réussie. ESLint des quatre nouveaux fichiers et du service d’options réussi ; contrôle séparé du lint élargi des anciennes suites, qui contient des erreurs de formatage/typage préexistantes, sans prétention à un lint global propre. Mobile associé : 134 tests JavaScript réussis ; documentation `../zwanga/docs/CHANGEMENTS_TECHNIQUES.md`. Ces tests ne certifient ni le rendu natif Android/iOS ni un paiement opérateur réel.
- Ordre de livraison : migration transactionnelle, backend, puis mobile compatible avec `cashFallbackAvailable`. La migration n’est pas encore appliquée à la base locale applicative ni à la production. Les anciens clients continuent à utiliser les modes publiés ; les nouvelles réservations ne bénéficient pas de cette exception de fin de course.

## 2026-11-26 — Réservations, preuves FlexPay et plafond de subvention

- Correctifs locaux uniquement : aucune migration applicative, rotation de secret, mutation AWS ou notification réelle.
- Les contrôleurs HTTP de réservation filtrent les entités et les caches avec une liste explicite de champs. Une lecture groupée relit les propriétaires, statuts et positions avant la réponse. Aucun jeton push, email, hash de mot de passe ou document privé des profils ; pas de GPS ni téléphone du conducteur avant acceptation, après annulation/refus ou fin du trajet. Les informations utiles au rendez-vous restent disponibles après acceptation, même avant démarrage. Les positions datant de plus de deux minutes ne sont pas présentées comme actuelles.
- L'annulation relit et verrouille le trajet puis la réservation. Elle refuse l'annulation après embarquement ou déclaration d'embarquement, y compris côté passager et en cas de requêtes concurrentes. Les remboursements et notifications restent hors de la transaction verrouillée.
- Un callback FlexPay ne peut plus affecter un numéro de commande à un dépôt. Les succès hors recharge exigent une réponse serveur corrélée à la commande persistée, un montant exact et une devise concordante ; les recharges conservent leur politique de preuve dédiée. La migration `UniqueFlexPayOrder1780000142000` crée un index unique partiel en ligne ; elle s'arrête sur les doublons historiques sans supprimer ni réaffecter de paiements.
- Subvention premier trajet : plafond confirmé de **7 500 CDF par réservation**, pas par place. Activation explicite requise, devise CDF uniquement, prix engagés conservés. Un ancien gain lié à une subvention hors plafond bloque les retraits du conducteur jusqu'à rapprochement ; aucune écriture comptable n'est effacée. Voir [règles de subvention](finance/first-trip-subsidy.md).
- Les guides sécurité et PostgreSQL ont orienté les projections explicites, la corrélation des preuves, les transactions courtes et l'index concurrent. La documentation reste dans le dépôt, sans publication externe.
- Validation locale : **882 tests ciblés dans 59 suites** (réservations, paiements, gains/retraits), **7 tests PostgreSQL 18/PostGIS jetables**, **2 tests de politique CI**, compilation TypeScript et ESLint des nouveaux composants de production réussis. Les tests SQL couvrent la concurrence embarquement/annulation, la confidentialité malgré un cache ancien, le solde protégé et l'unicité FlexPay. Les réponses des prestataires sont simulées ; aucune base applicative ou de production n'est utilisée. Les workflows préparent désormais `SECURITY_TEST_POSTGRES_BIN` pour exécuter ces tests SQL en CI.

### Avant le déploiement de ce lot

1. Faire un précontrôle des doublons FlexPay et des anciennes subventions hors plafond, puis rapprocher les dossiers concernés. Ne pas supprimer arbitrairement les doublons pour faire passer la migration.
2. Vérifier les formats réels des confirmations FlexPay avec des traces expurgées : référence/commande, montant et devise. Les tests utilisent des réponses synthétiques, pas des paiements réels.
3. Planifier une fenêtre coordonnée, appliquer la migration avec `--transaction each`, puis remplacer toutes les anciennes instances. Un ancien backend ne bénéficie pas des nouvelles protections et ne doit pas continuer à initier des versements pendant la bascule.
4. Vérifier sur appareil les parcours réservation acceptée, rendez-vous avant départ, embarquement, arrivée, négociation, paiement et affichage du solde bloqué.
5. Traiter séparément le P0 des secrets exposés, le SOS et les autres constats de l'audit. Ce lot ne ferme pas l'incident global.

## 2026-11-26 — Fuite historique de secrets et garde de livraison

- Incident : `infra-aws/tfplan` encore accessible dans les références Git locales examinées malgré sa suppression de HEAD. Les métadonnées SSM/Redis ne montrent aucune rotation après le signalement. P0 maintenu ouvert ; aucune valeur de secret affichée, aucune rotation ni purge distante effectuée.
- Correctifs locaux : Gitleaks avec binaire vérifié et sortie masquée, contrôle des chemins sensibles sur l'index et toutes les références, intégration bloquante avant accès cloud dans la CI. Aucune exemption de l'historique compromis. Le guide de sécurité a conduit à distinguer régénération, bascule des clients et révocation finale ; le guide documentaire a été appliqué au runbook du dépôt, sans publication externe.
- Authentification : deux régressions ajoutées à `jwt-session.spec.ts` pour le refus d'un JWT correctement signé mais absent de la session stockée et le rôle relu en base. Le code d'autorisation n'est pas modifié. Cela ne certifie pas la version effectivement déployée ni tous les consommateurs des clés.
- Redis : contrôles Terraform à valeurs par défaut conservatrices, ROTATE puis SET documentés ; aucun ajout de keepers déclenchant des rotations automatiques.
- Validation : **8 tests Node, 22 tests Jest**, ESLint ciblé, format et validation Terraform réussis. Binaire Gitleaks vérifié par SHA-256 et sonde synthétique de détection/masquage réussie. Scan réel bloquant : plan historique retrouvé par son chemin et 10 détections textuelles à trier en privé ; aucune baseline ajoutée pour masquer l'incident.
- Purge répétée sans push : miroir GitHub neuf, **183 références conservées**, **441/454 commits réécrits**, aucun écart de contenu hors du plan retiré. Blob historique connu non atteignable ; Gitleaks conserve 10 détections hors plan. Miroir sous `tmp/`, URL de push désactivée, branches/stashes du checkout original intacts. Refaire la procédure sur un clone frais lors de la future fenêtre coordonnée.
- Procédure et limites : [réponse à incident](../infra-aws/docs/secret-incident-response.md). L'activation réelle de la CI, les protections GitHub, la maintenance, la rotation, les vérifications de révocation et la purge coordonnée restent à réaliser.

## 2026-11-25 — Recherche : tri chronologique puis proximité avant pagination

- Demande : montrer les prochains départs en premier, puis les départs plus éloignés dans le temps et l’espace. L’ancien défaut mobile privilégiait le prix et un tri local ne pouvait pas corriger l’ordre entre les pages.
- `src/trips/dto/trip.dto.ts` ajoute `sort=soonest` et `sortOriginCoordinates` (couple numérique longitude/latitude validé, facultatif). `trips.service.ts` privilégie le point de départ recherché, sinon cette origine de tri. Cette dernière n’ajoute aucun filtre de rayon ; sans origine, seul le temps départage les résultats avant l’identifiant. La distance est géographique au point de départ, pas une durée de conduite ni un calcul d’itinéraire.
- `trip-discovery-page.ts` ordonne globalement par date de départ exacte, distance puis UUID, avant LIMIT et hydratation. Le curseur existant transporte la distance dans `sort` et la date microseconde dans `at` ; comparaison avant/arrière alignée sur cet ordre, empreinte liée aux filtres et à l’origine. Les points inconnus sont classés après les points connus à horaire égal. Le nouveau mode ne fait pas remonter les trajets premium devant un départ plus tôt ou plus proche ; l’enrichissement conserve l’ordre SQL.
- Préservé : modes `price`, `date`, `nearby` et leur priorité premium ; filtres géographiques indexables, statut et visibilité, véhicules/comptes actifs, places et pagination bornée matérialisée. Un trajet en cours n’est pas expiré uniquement à cause de son heure de départ. Aucune migration, aucun tarif modifié, aucune écriture métier. Le guide PostgreSQL a servi à garder les curseurs cohérents et l’enrichissement après sélection bornée, sans ajout d’index non mesuré.
- Vérifications : `trip-discovery-page.spec.ts` **12 tests**, `trip-search-http.spec.ts` **95 tests**, `trip-search-postgres.spec.ts` **8 tests**, tous réussis. Couverture du DTO HTTP, valeurs malformées, origine sans rayon, aller/retour entre pages, chronologie/distance/prix/premium, point inconnu, GPS absent et priorité du point choisi sur carte. PostgreSQL/PostGIS temporaire sur loopback, schéma synthétique supprimé par le helper après tests ; aucune base applicative ou production contactée. TypeScript `tsconfig.build.json` et contrôle du diff réussis. Pas de suite globale ni mesure de charge de production annoncée.
- Mobile associé : défaut « Prochains départs », origine stabilisée, ordre API préservé, tri de secours sur cache local. Le correctif de sélecteur de paiement est purement mobile et ne change pas les règles de paiement backend. Voir `../../zwanga/docs/CHANGEMENTS_TECHNIQUES.md`, entrée du même jour. À diffuser avec ce backend pour la prise en charge de `soonest` ; rien n’a été déployé.

## 2026-11-25 — Liste restreinte des autres passagers d’un trajet publié

- Demande : permettre aux passagers confirmés de voir les autres réservations, sans ouvrir l’endpoint de gestion conducteur ni exposer leurs coordonnées. Autorisation mobile/backend reçue, sans déploiement.
- Ajout : `src/trips/trip-co-passengers.controller.ts`, `trip-co-passengers.service.ts` et enregistrement dans `trips.module.ts`. Endpoint authentifié `GET /trips/:id/co-passengers`, UUID validé, identité issue du jeton (aucun `viewerId` fourni par le client), en-tête `private, no-store`, limitation de fréquence déclarée. Contrôle d’appartenance et projection dans une seule requête non mise en cache ; index existants, aucune migration.
- Droits : propriétaire ou réservation acceptée/terminée sur ce trajet, uniquement publié et non privé, statut à venir/en cours/terminé. Refus 403 uniforme pour tiers, réservation non confirmée, trajet privé/annulé/absent ou lié à une demande passager. La sortie ne contient que l’identifiant de réservation, le prénom, l’avatar et le nombre de places ; lecteur exclu, réservations non confirmées exclues, profil inactif anonymisé. Pas de téléphone, nom de famille, identifiant de compte, tarif, paiement ou points GPS. Les endpoints de réservation conducteur, les caches publics de découverte et les confirmations/paiements restent inchangés.
- Tests : `trip-co-passengers.service.spec.ts`, `trip-co-passengers.controller.spec.ts` et régression `trip-read-policy.spec.ts` : **34 tests réussis**. **12 tests SQL réussis** dans `trip-co-passengers.postgres.spec.ts`, instance PostgreSQL jetable liée uniquement à loopback, fixture synthétique et nettoyage automatique. Le service réel vérifie l’accès et les changements de statut ; le test HTTP utilise un garde simulé, pas un login réel. Exécution SQL via `CO_PASSENGERS_TEST_POSTGRES_BIN` pointant vers les binaires locaux, sans lecture de `.env` ni base applicative. Premier démarrage refusé dans le bac à sable, relance autorisée réussie.
- Compilation : TypeScript `tsconfig.build.json`, ESLint ciblé sur les cinq nouveaux fichiers et contrôle du diff réussis. Le contrôle global, tests inclus, relève encore une erreur préexistante dans `src/bookings/payment-arrival.postgres.spec.ts:32`, hors de cette fonctionnalité et non modifiée. Aucun passage de la suite complète ni certification de production annoncé.
- Mobile associé : section compacte **Autres passagers**, repliée par défaut, lecture RTK sur demande sans polling et cache isolé compte/session. Détails, 30 tests JavaScript et six aperçus web documentés dans `../../zwanga/docs/CHANGEMENTS_TECHNIQUES.md`, entrée du même jour. Pas de test natif connecté de ce nouveau flux, de déploiement, de notification réelle ou de mutation de données utilisateur.

## 2026-11-25 — Annonces de mise à jour : préparation locale

- Périmètre : correction mobile dans `../zwanga` et exemple `infra-aws/store-management.env.example`, sans modification du service backend ni des données. Le modal d'accueil est rétabli sous priorité des trajets ; l'enregistrement de version ne confond plus un module désactivé avec un succès et sa déduplication est liée à la session.
- Préparation : les deux paramètres `APP_UPDATES_ENABLED` et `APP_UPDATES_FROM_STORES_ENABLED` sont désormais présents et désactivés dans l'exemple d'infrastructure. Ni `.env` effectif ni paramètres AWS modifiés. Voir `infra-aws/docs/CHANGELOG.md`, entrée `INFRA-2026-11-25-001`, pour les préconditions d'une activation future.
- Vérifications : **65 tests JavaScript mobiles** sur sept fichiers et **45 tests backend** sur trois suites existantes réussis, zéro ignoré. Les cinq nouveaux scénarios mobiles échouaient avant correction. ESLint ciblé, contrôle réseau RTK, TypeScript mobile complet, diff et garde-fou documentaire infrastructure réussis. Aucun push réel, catalogue Store réel, migration, déploiement ou changement de capacité ; ces tests ne certifient pas la livraison native.

## 2026-11-25 — Recouvrement unifié des crédits, lots 1 à 3

- Périmètre : domaine spécialisé `src/financing/collections/` (module, contrôleur, service, DTO, calcul SQL et curseurs), journal des actions sur les crédits équipe/catalogue, liste paginée des débiteurs en retard et identité/retard dans les contrats catalogue admin. Ajout compatible de `lateMinor` à `overview.overdue`. Aucune nouvelle migration, aucun changement admin/mobile, AWS, déploiement ou commit.
- Protections : grants persistés, refus d'auto-recouvrement et des crédits non actifs, idempotence/audit append-only, promesse future bornée à 90 jours et au restant dû ; le résultat `paid` reste une observation sans règlement. Aucun effet financier ni notification. `no-store` sur les lectures personnelles ; accès financier existant du `funder` au détail conservé, mais nouveaux champs d'identité non exposés à ce rôle seul. Les réponses `mine` ne gagnent pas les champs admin.
- Calcul : regroupement et tri en SQL avant pagination (100 maximum), horloge `asOf` et curseurs liés au crédit/filtres, précision microseconde conservée pour l'historique. Port SQL historique confronté à `creditSchedule()` (bornes temporelles, fin de mois, année bissextile, arrondis, paiements partiels, 120 échéances). Version catalogue courante et baseline après véritable proposition/consentement/approbation testées. Le guide PostgreSQL a orienté les lectures cohérentes `READ ONLY / REPEATABLE READ`, sans N+1, avec délais locaux de verrou 5 s et requête 15 s.
- Vérifications : **123 tests réussis, 0 ignoré, 7 suites ciblées**, dont les deux suites PostgreSQL `credit-collections.postgres` et `pro-credit.postgres` exécutées avec PostgreSQL 18 jetable et identité HTTP Nest injectée. Les cinq autres suites couvrent architecture, règles Pro, règles commerciales, calcul historique et curseurs. Le chemin initialement erroné de la suite commerciale a été corrigé puis cette suite a été exécutée séparément (8 tests). Lint ciblé de 15 fichiers : 0 erreur, 0 avertissement. `git diff --check` ciblé réussi.
- TypeScript des sources de production : `tsc -p tsconfig.build.json --noEmit --incremental false` réussi. Limite globale : `tsc --noEmit` échoue sur une erreur hors périmètre, `src/bookings/payment-arrival.postgres.spec.ts:32` (`trip` non déclaré dans les relations typées de la fixture). Aucune erreur financement signalée par ce contrôle ; le test de réservation n'a pas été modifié dans cette mission. Ne pas présenter la validation globale du dépôt comme réussie.
- Limites : pas de JWT signé, d'appareil, de fournisseur ou de production testés ; pas de certification de capacité. La pagination fixe l'horloge, pas un snapshot persistant entre deux requêtes séparées ; un paiement concurrent peut changer la liste. Le tri global reste à mesurer sur volume représentatif avant de proposer des index. Les comptes inactifs avec dette active restent visibles pour le recouvrement, sans dette effacée.
- Livraison documentaire : [contrats exacts, six réponses HTTP fictives capturées, erreurs, droits et fichiers](zwanga-pro-integration.md#recouvrement--25-novembre-2026). [Note du lot 4](team-credit-rescheduling-design.md) rédigée ; **rééchelonnement des offres de l'équipe non implémenté, en attente de validation**.

## 2026-11-21 — Catalogue commercial et nouvelles modalités de paiement

- Périmètre : `src/financing/commerce/`, catalogue, applications, contrats, remise, remboursements, migration `1780000140000-ServiceCommerce.ts` et tests. Produits détaillés, prix comptant à 80 %, formules semaine/mois, prépaiement avant remise, paiements libres, solde anticipé avec remise distincte et changement de formule sans réécriture de l'historique.
- Prix et droits contrôlés côté serveur ; devis versionnés, mutations idempotentes, verrous financiers et contrats figés. Aucun changement des anciens crédits, alertes, GPS ou variables d'environnement. Les nouveaux contrats Pro ne prélèvent pas automatiquement les trajets cash ; leur remboursement volontaire reste disponible.
- Résultats : 68 tests backend ciblés et 9 scénarios HTTP croisés avec clients mobile/admin/site réussis sur bases temporaires. La migration commerciale seule a ensuite été appliquée, avec autorisation, sur la base locale de test ; les deux routes publiques sont passées de HTTP 500 à HTTP 200 et le catalogue Android se charge. Aucun déploiement AWS ni offre réelle créée.
- [Guide des règles, fichiers et procédures](../../zwanga/docs/catalogue-achats-remboursements-2026-11-21.md) et [recette avec limites natives](../../zwanga/docs/recette-commerce-2026-11-21.md). Les scénarios JavaScript ne certifient ni paiements fournisseurs réels, ni iOS physique, ni capacité de production.

## 2026-11-15 — Coût total et échéances minimums du crédit

- DTO/service `asset-credit`, nouveau `credit-cost.ts` et migration enregistrée `1780000130000-AssetCreditCostDisclosure.ts` : ventilation prix/frais fixes, échéancier hebdomadaire/mensuel optionnel (1–120), dates à partir de la remise, imputation des paiements existants aux minimums. Consentement versionné obligatoire pour accepter une offre détaillée ; anciennes offres conservées sans frais inventés.
- Contraintes et immutabilité SQL, délais DDL et rollback protecteur. Aucune dette supplémentaire ou débit à date fixe, modification des collecteurs/commissions, migration de base existante ou déploiement. Rejeu idempotent renforcé pour comparer tous les champs. Fixtures SQL mises à jour.
- Vérifications : TypeScript ; 4 tests unitaires, 32 PostgreSQL/HTTP crédit et 125 PostgreSQL financiers passent, 3 diagnostics optionnels déployés ignorés. Six intégrations endpoints mobile/JWT/DTO/SQL passent séparément sur clusters jetables. Documentation complète : `../zwanga/docs/credit-couts-navigation-2026-11-15.md`. Livrer ultérieurement le schéma/backend avant portails/mobile ; pas de validation fournisseur ni essai natif.

## 2026-11-15 — Taux distincts par crédit matériel ou véhicule

- Choix utilisateur : même parcours pour équipements/véhicules, pourcentage défini dans chaque offre et cumul des taux des contrats, en plus de la commission. `asset-credit.dto.ts`, contrôleur/service et migration enregistrée `1780000129000-ContractAssetCreditRates` ajoutent taux en points de base, politique v2, total avant consentement, verrou par conducteur pour acceptation/remise et refus du cumul supérieur à 95 % hors commission.
- `sql/contract-asset-collections.ts` fige les crédits v2 éligibles par trajet, avec cible/collecte par contrat. Rejeux sans double débit, capital borné, cash financé seulement et dû distinct, correction électronique et plafond au revenu net. Les contrats v1 conservent leur enveloppe partagée de 5 % ; les corrections de cette enveloppe n'incluent jamais les écritures v2. Anciennes migrations intactes. Produit véhicule ouvert uniquement à l'application de la nouvelle migration.
- Guide PostgreSQL appliqué : contraintes, index de parcours, verrous courts, délais DDL et rollback refusé si les nouvelles données seraient perdues. Aucune commission, récompense, réserve cash, condition KYC, logique d'alertes ou de conduite modifiée. Le financement d'un véhicule ne crée pas de droit d'affectation/conduite ni de transfert de propriété implicite.
- Vérifications : 156 tests réussis et 3 ignorés dans `asset-credit.postgres.spec.ts` et `driver-finance-postgres.spec.ts` ; PostgreSQL réel mais jetable, HTTP Nest avec identité injectée. Six catégories testées de bout en bout dossier/offre/accord/remise/revenus/remboursement. Tests de corrections, anciens contrats, cumul, acceptations concurrentes, faux totaux, taux absents/hors bornes, limites de solde, loyauté et commissions réelles. Les 3 ignorés concernent l'audit optionnel d'un commit déployé, non configuré. TypeScript global sans émission réussi après adaptation de `test/asset-cash-compatibility.ts` à la nouvelle politique ; première vérification avait détecté son ancien DTO sans taux.
- Pas de déploiement, migration de la base habituelle, fournisseur externe ni essai natif. Déployer schéma/backend puis portail/mobile de manière coordonnée ; une ancienne version du portail doit être mise à jour pour préciser le taux. Conditions historiques conservées ; nouvelle acceptation v2 impossible sans total explicitement confirmé. Détails : `../zwanga/docs/services-credits-contrats-2026-11-15.md`.

## 2026-11-15 — Matériel à crédit et conducteurs interurbains

- Problème : dossier et offres exposés essentiellement pour le téléphone, équipements fermés ; seuls privé/taxi étaient représentés dans les catégories conducteur.
- Solution : `asset-credit-products.ts` définit les six types ; DTO, contrôleur et service proposent `GET /asset-credits/products` et transmettent le type demandé, avec précision obligatoire pour `equipment`. La migration `EquipmentAssetCredits1780000127000` ouvre casque, GPS, matériel de livraison et équipement, sans modifier les contrats ni les flags téléphone/véhicule. `IntercityDriverCategory1780000128000`, l'enum et le CHECK de l'entité ajoutent `intercity` sans reclasser les comptes. Les deux migrations sont enregistrées dans l'index.
- Préservation : sérialisation des dossiers et unicité par conducteur/type, catalogue autoritaire même si le client est périmé, droits d'administration, KYC pour l'accord, consentement/remise effective et toutes les règles financières existantes. Pas de nouvelle activation conducteur via le profil, ni changement de dispatch, d'alertes ou de commission.
- Vérifications : TypeScript global sans émission réussi ; 79 tests dans `asset-credit.postgres.spec.ts` (20 avec vraie base PostgreSQL jetable et HTTP Nest) et `driver-category.spec.ts` (59) réussis. Les cinq types ouverts parcourent dossier, offre, accord, remise et remboursement idempotent ; contrôles de concurrence, 5 % global entre crédits, cash partiellement financé, recharge sans débit automatique, refus et réversibilité prudente des migrations. L'assertion initiale d'un produit fermé a été corrigée de 400 vers le 409 existant puis l'ensemble rejoué avec succès.
- Limites : identités HTTP injectées pour les essais, sans JWT réel/SMS/push/paiement externe ; aucune base existante migrée, aucun déploiement. Appliquer le schéma/backend avant la version mobile utilisant ces valeurs. Rollback refusé si une nouvelle catégorie de dossier ou un profil interurbain serait perdu ; préférer la pause des produits. Les tests n'établissent pas la stabilité native iOS/Android. Bilan UI et tests mobile/portail dans `../zwanga/docs/CHANGEMENTS_TECHNIQUES.md`, entrée du 15 novembre.

## 2026-11-14 — Informations de récupération dès l'acceptation

- Périmètre : nouveau `GET /trip-requests/:id/pickup-summary` dans `trip-requests.controller.ts`, délégué par le service à `request-pickup-summary.ts`. Accessible au passager et au conducteur sélectionné dès l'acceptation, même avant la création du trajet ; aucune modification du dispatch, des paiements ou des règles d'acceptation.
- Réponse : identité des participants, véhicule attribué, point de rendez-vous et repère, positions déjà partagées de moins de deux minutes, distance routière et durée d'approche avec trafic si disponible. La position réelle du passager reste distincte du rendez-vous. Aucune estimation fictive si GPS/itinéraire indisponible ; une durée d'approche n'affirme pas que le conducteur est parti et n'intègre pas ses autres arrêts.
- Protections : lecture par identifiant et participant, comptes disponibles, trajet/réservation actifs avant récupération, nouvelle vérification après l'appel cartographique pour les annulations/réaffectations. Réponse privée `no-store`, limitation à 12 lectures/minute, durée de validité maximale de 30 secondes. Le guide PostgreSQL a orienté la lecture bornée et l'absence de verrou pendant l'appel externe. Aucune migration supplémentaire.
- Dépendance : `GoogleMapsService.getDirections` accepte un délai HTTP optionnel borné, fixé ici à cinq secondes ; les autres appels conservent leur comportement et le cache existant. Les lectures et l'estimation sont indépendantes de la transaction d'acceptation.
- Validation locale : quatre suites unitaires (35 tests réussis), dont `request-pickup-summary.spec.ts`, `google-maps.service.spec.ts`, les prix confirmés et l'outbox d'acceptation ; deux scénarios PostgreSQL/PostGIS et Redis isolés via `test/request-pickup-summary-flow.ts` (accès immédiat, tiers refusé, annulation, position périmée, récupération). TypeScript global backend/mobile réussi ; 64 tests mobiles ciblés réussis. Ces tests utilisent un fournisseur d'itinéraire simulé, pas des téléphones ni Google Maps réel.
- Livraison : mettre à jour le backend puis l'application mobile ; aucune modification AWS, migration de base existante, notification réelle ou mise en production effectuée. Intégration mobile et bilan du contrôle complet dans `../zwanga/docs/CHANGEMENTS_TECHNIQUES.md`.
- Contrôle mobile complet terminé : `node scripts/check-release.cjs` code 0, 3 828 tests réussis et un ignoré ; TypeScript, ESLint, parité native des sources, frontières réseau et taille des sources validés. Cela ne remplace pas la recette GPS/notifications sur deux appareils.

## 2026-11-14 — Versements externes des conducteurs aux propriétaires de flotte

- Problème : les affectations ne portaient pas de montant périodique et aucun rapprochement des versements propriétaire n'était possible. Choix confirmé : forfait par jour/semaine/mois, versements déclarés puis confirmés, sans prélèvement automatique du portefeuille.
- Solution : migration enregistrée `1780000126000-FleetExternalPayments`, conditions périodiques et consentement dans `partners/fleet-registry.*`, API `partners/fleet-payments.*` et module/capacité `fleet.payments.confirm`. Historiques de 30 éléments par curseur ; totaux cohérents avec la page via une transaction de lecture `REPEATABLE READ`.
- Protection : accès lié au conducteur/à l'organisation, responsable autre que le conducteur pour confirmer, refus motivé, décisions immuables et rejeu idempotent par UUID. Versement partiel possible après clôture du contrat ; organisation suspendue autorisée à rapprocher l'historique sans nouvelle affectation. Montants entiers FC, date future refusée, verrous courts et contraintes en base. Les anciens contrats sans montant restent sans dette inventée.
- Conservé : aucun débit propriétaire, aucun calcul automatique d'impayé/prorata/pénalité ; crédit matériel, commission, alertes et autorisations existantes de conduite inchangés. Le registre n'autorise pas encore à conduire un véhicule tiers.
- Validation : 97 tests réussis dans cinq suites (`asset-credit.postgres`, `fleet-registry.postgres`, `partners.service.spec`, `driver-category`, `accepted-request-outbox`), dont 27 sur PostgreSQL isolé. Parcours HTTP Nest/DTO/base réelle avec identité injectée, pas un test JWT/appareil. Les anciennes fixtures UUID et photo nullable ont été corrigées ; TypeScript global incluant les tests passe désormais. Les résultats du 13 novembre ci-dessous restent des mesures historiques.
- Migration testée uniquement dans les bases isolées ; aucun déploiement, fournisseur externe ou base existante modifiée. Retour arrière refusé si conditions périodiques ou versements enregistrés. Détails, fichiers mobile/portail, mesures et travail restant : [versements propriétaires](../../zwanga/docs/flottes-versements-proprietaires-2026-11-14.md).

## 2026-11-13 — Crédit matériel et registre de flotte

- Problème : absence de crédit matériel traçable et de registre réel de véhicules/affectations dans le parcours partenaire. Préparation autorisée, sans déploiement.
- Ajouts : module `src/asset-credit`, migrations `1780000124000-AssetCredits` et `1780000125000-FleetRegistry`, collectes SQL transactionnelles, registre `partners/fleet-registry.*`, capacités `fleet.registry`, intégration de la retenue matériel dans les gains disponibles et réponses client. Les types futurs véhicule/équipement restent fermés.
- Comportements préservés : commission habituelle, contraintes de portefeuille, réserve cash, non-consommation des récompenses, contrôles KYC et droits sur les véhicules, aucun transfert de propriété ni modification des alertes. Cash insuffisant : seul le débit réel est remboursé, le reste demeure dû ; recharge sans remboursement automatique. Consentement et preuve de remise avant prélèvement, idempotence, protection contre le double financement du même matériel.
- Résultats : 17 tests sur PostgreSQL isolé crédit/flotte réussis ; 125 tests de coexistence finance réussis, 3 ignorés ; 35 tests de service réussis. Un scénario HTTP Nest/DTO/rôles/PostgreSQL utilise une identité injectée de test, pas une authentification réelle. Compilation TypeScript de production réussie ; le typecheck incluant tous les anciens tests reste bloqué par trois erreurs préexistantes (`accepted-request-outbox.spec.ts`, `driver-category.spec.ts`). Aucune base existante migrée, aucun fournisseur externe appelé.
- Documentation inter-dépôts, fichiers et limites : [flottes et crédit matériel](../../zwanga/docs/flottes-credit-materiel-2026-11-13.md). Le registre ne constitue pas une gestion financière de flotte complète ; les règles propriétaire restent à définir. Une correction cash à la baisse requiert une réconciliation opérateur. Pas d'assurance de disponibilité en charge ou de conformité juridique déduite des tests.

## 2026-11-13 — Dispatch par vagues de quatre conducteurs

- Quatre invitations maximum par demande, sans compléter une vague encore ouverte ; première acceptation validée exclusive, négociation exclusive, priorité du conducteur ciblé préservée. Une seule invitation en attente par conducteur entre les demandes.
- Migration `FourDriverDispatchWaves1780000123000`, mode de repli `DRIVER_DISPATCH_WAVE_SIZE=1`, notifications persistées avec les invitations et signal temps réel dès la réservation préalable du trajet.
- Fonctionnement, précautions de livraison, tests et limites : [dispatch par vagues](operations/dispatch-waves-2026-11-13.md). Aucun changement AWS ni migration sur base existante.

## 2026-11-13 — Marchandage borné avant prise en charge

- **Problème :** impossibilité pour le passager de contre-proposer, puis pour le conducteur d'accepter ou d'envoyer un prix ferme.
- **Solution :** `negotiate-request-price.ts`, DTO `negotiate-price.dto.ts`, contrôleur/service des commandes et `DriverOffer` enregistrent trois étapes avec révisions immuables de prix. La migration `1780000122000-RequestPriceNegotiation` ajoute deux colonnes nullables et une contrainte ; retour arrière interdit pendant une négociation active et budget d'attente DDL limité. L'accord et la notification sont transactionnels ; propriété, état, délai et identifiant d'offre sont revalidés.
- **Disponibilité / alertes :** `request-search-map.ts` fournit uniquement au propriétaire de la commande un agrégat des autres conducteurs compatibles à moins de 5 km, positions de moins de 48 h, en distinguant celles de moins de 10 min. Les workers push/socket et `ride-response-delivery.ts` adressent la contre-proposition au conducteur et sa réponse au passager ; les anciennes offres sont retirées. La file et ses mécanismes de refus/retrait/expiration sont réutilisés.
- **Conservé :** prix stockés par place, calcul financier, plancher tarifaire, acceptation directe, contrôle KYC/horaire, partage de trajet et invitations de 40 s. Les tours séquentiels utilisent le délai de réponse existant de 120 s et une sonnerie maximale de 60 s, bornés par le départ maximal.
- **Tests :** 24 tests HTTP/worker réussis ; TypeScript applicatif et ESLint ciblé validés. PostgreSQL/PostGIS réel : 20 tests ciblés puis rapport Jest complet de 152 tests réussis, migration incluse. Une inclusion de positions trop anciennes a été détectée puis corrigée ; la fixture HTTP utilise les vraies lectures/projections des offres. Le lanceur PowerShell a traité la synthèse stderr de Jest comme `NativeCommandError` malgré les 152 succès : distinction documentée, sans assimiler son code de sortie à une validation verte du lanceur. Résultats et limites dans le [dossier mobile associé](../../zwanga/docs/marchandage-commandes-2026-11-13.md).
- **Compatibilité / livraison :** seul un prix initial envoyé avec `CounterOfferDto.negotiationVersion: 1` ouvre le marchandage ; les anciens conducteurs et offres historiques restent sur accepter/refuser. Pas de déploiement, de migration sur une base existante, ni d'envoi réel. Mettre à jour migration, API et workers avant les mobiles compatibles ; ne pas exposer les nouveaux tours à des workers anciens. Aucun essai natif revendiqué.

## 2026-11-13 — Estimations distinctes pour les motos et validation du dispatch

- Tarifs normaux : voiture 1 500 FC/km, moto 2 roues 1 200 FC/km, moto 3 roues 1 000 FC/km. Minimum commun 2 500 FC/place ; tarif difficile 2 000 FC/km et 120 FC/min de retard conservés. Détail dans [la documentation tarifaire](finance/trip-pricing-2026-11-10.md).
- Backend : grille par type dans `trip-request-pricing.ts`, utilisée pour la recommandation individuelle, les options et le calcul par défaut à la création. Le détail `options[].pricing` est ajouté sans retirer le contrat existant ; le détail global reste la référence voiture. Une seule récupération itinéraire/météo par liste d'options. Aucun recalcul de prix accepté, paiement, budget manuel ou historique.
- Mobile voisin : contrat optionnel et explication de `useRequestBudgetSummary` alignés sur l'option sélectionnée, avec repli ancien backend. Styles inchangés.
- Dispatch : deux mocks restants `due` renommés `claimDue` dans la suite PostgreSQL et `test/map-driver-priority-flow.ts`. Aucun changement supplémentaire de délai ou de configuration AWS.
- Validation finale : 112 tests backend ciblés (7 suites), 79 tests de dispatch avec PostgreSQL/Redis jetables (3 ignorés selon les options du banc), 13 tests hors ligne de dimensionnement et 30 tests JavaScript mobiles ciblés réussis. Compilation backend de production et TypeScript mobile réussis. TypeScript backend global toujours bloqué par les deux fixtures préexistantes sans `profilePicture` dans `src/users/driver-category.spec.ts` (124 et 144), laissées intactes. Pas de recette native, de gate global mobile ni de déploiement revendiqué.

## 2026-11-13 — KYC obligatoire pour toute nouvelle publication publique

- **Problème constaté / périmètre :** la génération des occurrences d'un trajet récurrent ne relisait pas le KYC. Le passage d'un trajet privé en public lisait un dossier sans tri explicite, pouvant retenir une ancienne approbation. La publication manuelle classique possède déjà un contrôle via `assertDriverCanOperate`. Ces constats locaux n'établissent pas la cause du compte signalé en production, dont le trajet et le statut serveur à l'instant de publication n'ont pas été identifiés.
- **Solution appliquée :** `src/trips/trip-publication-identity.ts` centralise l'exigence d'un dernier dossier `approved`, trié par `createdAt DESC, id DESC` comme la politique de profil existante. `trips.service.ts` utilise ce contrôle pour `makeTripPublic`. `trip-publication-photo.ts` le réexécute avec le gestionnaire de la transaction de sauvegarde publique, sous le verrou utilisateur déjà existant, pour toutes les publications publiques, y compris les occurrences récurrentes et les conversions privé/public. KYC absent, en attente ou refusé : réponse métier `DRIVER_KYC_NOT_APPROVED`. Échec de lecture technique : propagation de l'erreur, aucune autorisation par défaut.
- **Précautions / conservé :** aucune migration ni modification des comptes existants. Les doublons d'occurrences déjà enregistrées restent des opérations sans nouvelle écriture. Les contrôles de photo, quotas, conflits horaires, propriété du véhicule et autorisation du passager restent actifs. Sur un refus KYC, le générateur ne sauvegarde pas l'occurrence ni son curseur ; il journalise l'échec, poursuit les autres modèles et peut réessayer après approbation. Il ne supprime pas les anciens trajets ni ne suspend automatiquement les modèles. Les trajets privés issus d'acceptations conservent leurs contrôles existants ; paiements, réservations, historique, alertes et sonneries ne sont pas modifiés. Le guide PostgreSQL a orienté le maintien d'une transaction courte sans réseau : seule une lecture KYC bornée est ajoutée, aucun appel Didit/AWS.
- **Tests et fichiers concernés :** `trip-publication-photo.spec.ts` couvre les trois chemins publics, l'ordre de lecture sous verrou, l'absence d'écriture en cas d'échec et les protections photo/horaires existantes ; `trip-publication-identity.spec.ts` exerce les méthodes réelles du service, le cron bloqué puis autorisé, le passage public refusé et la révocation entre précontrôle et sauvegarde. `trips.service.spec.ts` adapte seulement la fixture transactionnelle avec un KYC approuvé. `src/database/resilience-postgres.spec.ts` ajoute une table KYC minimale exclusivement dans son cluster temporaire et teste les états manquants/pending/rejected pour les trois chemins, ainsi qu'un refus concurrent. Aucune donnée personnelle dans ces fixtures.
- **Résultats mesurés :** 105 tests réussis dans les suites publication/photo, service trajets, activation conducteur et état du profil ; 8 tests réussis dans la nouvelle suite de service KYC ; 26 tests réussis sur PostgreSQL 17 temporaire isolé (dont les scénarios KYC ajoutés). Les 17 tests JavaScript mobiles `accountIdentityRefresh` et `publishCompactController` réussissent sans modification du mobile. Vérification TypeScript backend `tsc --noEmit --incremental false -p tsconfig.build.json` réussie. Le premier démarrage PostgreSQL a échoué dans le sandbox avant toute assertion ; la relance autorisée hors sandbox a exécuté et réussi les 26 tests. Le banc a arrêté puis supprimé son cluster de données synthétiques uniquement.
- **Limites / livraison :** tests de service avec dépôts simulés et tests de persistance avec un schéma PostgreSQL minimal, pas un parcours HTTP/Nest complet ni un test sur appareil. Aucun audit global de release, aucune migration sur une base existante, aucun accès à la production et aucun déploiement. Le correctif ne protège la production qu'après livraison du backend ; les trajets déjà publiés ne sont pas retirés rétroactivement. Les changements préexistants dans les autres modules sont conservés.

## 2026-11-09 — Déclaration cash du passager et confirmation globale du conducteur

- **Périmètre / problème :** le passager fermait localement son paiement cash sans déclaration au serveur ; le conducteur ne recevait pas de modal global. Modification backend autorisée, sans déploiement.
- **Solution :** `PUT /bookings/:id/cash-declaration` authentifié et limité en fréquence, propriétaire passager et montant/devise/arrivée/mode vérifiés sous verrou de réservation. Notification transactionnelle `cash_payment_declared` dédupliquée, signal socket de type `payment` et récupération via la boîte REST existante. Les déclarations obsolètes sont filtrées avant affichage/émission. Migration additive `1780000116000-CashDeclarationRealtimeIndex`, index partiel avec délais de verrou/exécution bornés, enregistré dans le catalogue et préservé de la synchronisation TypeORM.
- **Fichiers / comportements conservés :** `bookings/cash-receipts.controller.ts`, `cash-receipts.service.ts`, `notifications/cash-declaration-policy.ts`, `notifications.service.ts`, `ride-realtime-delivery.ts`, libellé cash de `driver-payment-notification.ts`, entité Notification et catalogue de migrations. La route de reçu existante reste conducteur uniquement ; aucun changement de portefeuille, gains, paiement électronique, récompense, débit ou sonnerie. Modifications préexistantes du module partenaires non touchées.
- **Vérifications :** huit suites / 167 tests réussis, dont PostgreSQL/PostGIS isolé, déclarations concurrentes, autorisations métier, montants invalides, notifications périmées, complément mixte, rollback et migration réversible/répétable. Test inter-dépôts via HTTP/socket/REST réels et logique mobile chargée en JavaScript ; rendu natif simulé et identité synthétique, donc pas de validation JWT/Nest complète ni de téléphone physique. Une erreur texte/UUID du nouveau filtre a été détectée par PostgreSQL puis corrigée avant la passe réussie. Fournisseurs externes bloqués, aucune base existante utilisée.
- **Livraison / limites :** backend et migration à déployer avant le mobile ; aucune commande de déploiement ni migration sur base existante exécutée ici. Le guide PostgreSQL a orienté la transaction courte sans réseau et l'index partiel. Détails du parcours mobile, des fichiers, des contrôles et limites dans [le compte rendu inter-dépôts](../../zwanga/docs/PAIEMENT_CASH_CONDUCTEUR_2026-11-09.md).

## 2026-11-08 — Motifs bornés de validation des alertes dans les diagnostics

- **Problème / périmètre :** le mobile natif distingue un contrôle serveur indisponible d'une commande qui n'est plus disponible, mais le DTO des accusés de notification refusait ces deux motifs. Préparation autorisée uniquement, sans déploiement.
- **Solution appliquée :** `src/trip-requests/dispatch/dispatch.dto.ts` accepte `REQUEST_CHECK_UNAVAILABLE` et `REQUEST_NO_LONGER_AVAILABLE` en plus des trois codes existants. `notification-receipt.dto.spec.ts` couvre ces cinq codes, les accusés historiques, les métadonnées audio et le refus de valeurs inconnues.
- **Conservé / précautions :** aucune modification du ciblage, du transport push/socket, des délais, du son, des droits du destinataire ou de la file de conducteurs. Aucun accès ou changement de base, aucune migration. Le mobile garde son repli sans métadonnées face à l'ancien DTO durant un déploiement progressif. Les changements déjà présents dans le module partenaires ne sont pas modifiés.
- **Vérifications / limites :** neuf tests Jest réussis avec `class-validator` réel et connexions externes bloquées par le garde-fou local. Pas d'envoi de notification, pas de serveur de production utilisé ; cette passe ne constitue pas un essai de livraison FCM/APNs ni un test sur appareil. Le journal mobile `zwanga/docs/CHANGEMENTS_TECHNIQUES.md` détaille les correctifs associés de reprise et leurs limites.

## 2026-10-30 — Choix sur la carte : priorité de trois minutes et reprise de la file

- **Périmètre/problème :** prolongement du changement de conducteur ci-dessous : sélectionner un conducteur représenté sur la carte doit suspendre les autres invitations, sans bloquer définitivement la recherche. L'utilisateur a choisi 180 secondes sans réponse, avec reprise immédiate après refus. Préparation locale uniquement, sans déploiement, accès aux comptes réels ou migration de production.
- **API/solution appliquée :** `POST /api/v1/trip-requests/:id/target-map-driver`, propriétaire authentifié, DTO `markerId` opaque et `expectedUpdatedAt`, limite trois appels/minute. `target-map-driver.ts` résout uniquement un marqueur de la carte du propriétaire via `requestMapCandidates`, puis revérifie position connue, disponibilité, consentement, véhicule, places, refus et horaires sous verrous. Annulation des invitations obsolètes, nouvelle identité d'offre et notification transactionnelle atomiques ; reprise HTTP idempotente sans réinitialisation du délai. Aucune requête réseau dans la transaction et pas d'identité conducteur ajoutée à la réponse publique des marqueurs.
- **Fichiers :** nouveau DTO/helper ; adaptation de `request-search-map.ts`, contrôleur/service/entity, `dispatch/sequential-dispatch.service.ts`, `dispatch/request-acceptance.ts`, `request-refusal.ts`, `notifications/nearby-request-cooldown.ts`. Migration additive **1780000103000-MapDriverPriority**, enregistrée dans `migrations/index.ts`, avec échéance nullable et index partiel. Le rollback refuse de retirer une priorité encore ouverte. Le changement de conducteur efface aussi cette échéance. La migration 1780000102000 reste nécessaire pour l'exclusion de l'ancien conducteur.
- **Comportements/précautions :** le ciblage sur carte réserve au conducteur choisi la possibilité d'accepter ; refus et expiration libèrent la cible et relancent la file ordinaire de 40 s. L'échéance commence à l'enregistrement serveur, bornée par l'heure limite de départ, et ne dépend pas d'un timer mobile. Le worker lit aussi les échéances SQL après perte du calendrier Redis ; une panne Redis complète peut encore différer la sélection suivante. Les phases de préparation et de contre-proposition gardent leurs verrous/échéances. Le ciblage choisi dès la création conserve son contrat historique. Aucun allongement artificiel de la sonnerie, aucune pénalité globale pour refus/ignorance. La notification explicite réinitialise seulement l'événement sonore correspondant à la nouvelle offre courante, jamais un vieux push.
- **Mobile réalisé dans le dépôt voisin :** panneau compact de choix sur carte, bouton « Changer de conducteur » avant embarquement, confirmation, gardes de compte/double action et retour sécurisé de la navigation vers la recherche. Les clés JavaScript de priorité distinguent une nouvelle sollicitation du même conducteur sans changer les identifiants des cartes natives. Complète le paragraphe « bouton à brancher » du lot précédent. Détails et fichiers dans [le journal mobile](../../zwanga/docs/CHANGEMENTS_TECHNIQUES.md).
- **Tests :** 78 tests unitaires ciblés et 120 tests unitaires de livraison réussis ; 29 tests de changement de conducteur sur PostgreSQL réel isolé réussis ; campagne complète de deux suites PostgreSQL/PostGIS + Redis jetables : **179 réussis, un benchmark optionnel ignoré**. Les six nouveaux cas dans `test/map-driver-priority-flow.ts` couvrent priorité de 180 s, HTTP rejoué, exclusion des autres conducteurs, refus immédiat, reprise SQL après perte Redis, nouvelle offre/sonnerie et course avec acceptation. Les échéances de trois minutes sont avancées en SQL pour le test d'expiration ; les scénarios existants incluent une attente réelle de 40 s. Fournisseurs simulés, pas d'envoi réel. TypeScript build validé ; contrôles mobiles et limites détaillés dans le journal lié.
- **Déploiement différé :** migrations puis code serveur avant le mobile. Aucun déploiement ni modification de base existante ici. Pas de garantie de livraison audible sur tous les appareils ; aucun test natif iPhone/Android physique réalisé dans ce lot.

## 2026-10-30 — Changer de conducteur sans recréer la demande

- **API additive :** `PUT /api/v1/trip-requests/:id/change-driver`, authentification du passager propriétaire, UUID et DTO validés, limite de cinq appels par minute. Corps : `{"selectedDriverId":"<selectedDriver.id>","selectedAt":"<selectedAt ISO renvoyé par la commande>"}`. La réponse conserve le format détaillé habituel de la commande. `DELETE /trip-requests/:id` reste l’annulation complète ; `release-driver` conserve son ancien contrat.
- **Comportement :** annule la réservation de l’ancien conducteur et remet la même demande en `pending`, sans changer ses adresses, places, budget ni mode de paiement. Les horaires futurs sont conservés ; une plage déjà dépassée est renouvelée pour trente minutes. Le ciblage d’un seul conducteur est retiré. Le conducteur quitté est exclu de cette demande, y compris dans les listes, l’acceptation directe et les offres de partage, sans pénalité de non-réponse. La recherche séquentielle existante est relancée immédiatement après le commit si `DRIVER_DISPATCH_ENABLED=true` ; aucun nouveau fournisseur ou système de file n’est introduit.
- **Limites explicites :** autorisé avant la prise en charge, y compris si le conducteur a démarré mais n’a pas embarqué ce passager. Toute déclaration d’embarquement, situation contestée/clôturée ou paiement engagé bloque l’action. Une simple réservation électronique `pending` sans tentative reste modifiable ; un paiement initié, même historiquement échoué, un débit en jetons ou une réception cash impose une réconciliation avec l’assistance. Aucun remboursement, débit ou transfert de paiement n’est effectué par cette action. Le trajet des autres passagers reste actif ; seul le trajet privé devenu vide et appartenant à cette demande est annulé.
- **Atomicité et reprise :** verrou de la demande, verrou de création des réservations, réservations ordonnées puis trajet. Le dernier verrou utilise `NOWAIT` pour éviter un interblocage avec les anciens parcours qui verrouillent dans l’ordre inverse. La libération des places/du bonus premier trajet, l’exclusion, l’invalidation des invitations, la réouverture et les notifications transactionnelles sont validées ensemble. Un ancien démarrage préparé avant le changement ne peut plus recréer l’affectation. Les doublons utilisent l’identité de la sélection et l’événement durable ; une ancienne requête ne peut pas annuler le nouveau conducteur. Redis et les envois push restent hors transaction, avec reprise par les mécanismes existants.
- **Codes HTTP 409 :** `REQUEST_DRIVER_SELECTION_CHANGED`, `REQUEST_DRIVER_CHANGE_PICKUP_STARTED`, `REQUEST_DRIVER_CHANGE_PAYMENT_ENGAGED`, `REQUEST_DRIVER_CHANGE_TRIP_CLOSED`, `REQUEST_DRIVER_CHANGE_BOOKING_CLOSED`, `REQUEST_DRIVER_CHANGE_BUSY`. Sur conflit, recharger la commande ; ne jamais remplacer automatiquement le DTO ancien par les informations d’un nouveau conducteur sans une nouvelle confirmation du passager.
- **Migration :** `1780000102000-PassengerDriverChangeReason` ajoute `reason` à la liste d’exclusion existante. Les anciens refus gardent `driver_declined`, les changements demandés par le passager utilisent `passenger_changed_driver`. Exécuter les migrations avant d’activer le bouton mobile ; les anciennes répliques ignorent cette colonne additive. Le retour arrière conserve les exclusions, mais retire leur nouvelle attribution. Aucune nouvelle variable d’environnement, aucun changement Terraform/CI/CD, aucune migration sur les bases existantes ni déploiement AWS exécuté ici.
- **Application mobile :** bouton à brancher « Changer de conducteur », avec confirmation « Annuler cette prise en charge et chercher un autre conducteur ? ». Après succès, remplacer le détail par la réponse serveur et revenir à la recherche de conducteur ; actualiser aussi réservations/trajets. Les événements durables sont `trip_request_reopened` pour le passager et `trip_request_driver_changed` pour l’ancien conducteur. Les changements de réservation/commande utilisent aussi le canal temps réel existant. Ce lot modifie uniquement le backend, pas l’interface mobile ni les versions des stores.
- **Vérifications :** 197 tests unitaires réussis dans onze suites ciblées ; 29 scénarios PostgreSQL jetables réussis (paiement concurrent, doublons, embarquement, trajet partagé, rollback et migrations) ; sept scénarios de relais/acceptation réussis avec PostgreSQL et Redis réels, dont le changement vers le conducteur suivant. Les 54 autres scénarios de cette dernière suite n’ont pas été sélectionnés ; ce n’est pas une campagne complète du dépôt. TypeScript du build, ESLint des nouveaux modules de production et `git diff --check` réussis. Prestataires push/paiement simulés, aucun test de sonnerie sur téléphone annoncé.

## 2026-10-29 — Modification d'un trajet : conflits de planning sous verrou

- **Problème :** la modification du départ contournait la protection des affectations compatibles mise en place pour publication/acceptation.
- **Correctif :** `src/trips/save-trip-details-update.ts`, intégration dans `trips.service.ts` et `assertTripUpdateSchedule()` dans `driver-schedule-policy.ts`. Verrous conducteur puis trajet en transaction courte `READ COMMITTED`, relecture, écriture des seuls champs modifiés, conflit HTTP 409 sans notification. Exclusion de la propre demande, conservation de la durée estimée, vérification aussi d'une réactivation de statut. Pas de réseau sous verrou.
- **Non-régression :** horaires compatibles et politique publique/publique conservés ; ancienne édition descriptive sans écrasement du planning ou du suivi récent ; prix/places et notifications existants maintenus. Aucun changement de route/DTO, migration, fichier natif ou configuration. Aucun déploiement ni donnée de production modifiée.
- **Tests :** 73 unitaires réussis dans les quatre suites trajet ciblées ; 113 tests réussis dans la suite dispatch PostgreSQL/PostGIS jetable, dont 13 nouveaux scénarios réels via `test/trip-update-schedule-postgres.ts`. TypeScript du build et ESLint des nouveaux modules de production réussis. Les prestataires sont simulés ; aucun test sur appareil physique ni parcours HTTP mobile complet annoncé.
- **Détails et limites :** [compte rendu mobile/backend](../../zwanga/docs/CORRECTIF_MODIFICATION_HORAIRES_2026-10-29.md). Protection effective après déploiement des répliques avec le même verrouillage. Les réserves natives de l'audit précédent ne sont pas levées.

## 2026-10-29 — Recharges FlexPay : numéro de commande reçu dans `reference`

- **Incident :** les journaux de la version en production contiennent des vérifications FlexPay réussies (`code=0`, `transaction.status=0`, montant et devise présents), avec le numéro de commande attendu dans `transaction.reference` et sans `transaction.orderNumber`. Les contrôles locaux de confirmation et de preuve rejetaient aussi ce format ; sept nouveaux scénarios ont reproduit le blocage avant correction.
- **Correctif :** `hasMatchingFlexPayTopUpIdentity` est partagé entre `assertWalletTopUpCheckEvidence` et `hasVerifiedWalletTopUpProof`. En l'absence de `orderNumber`, la référence doit être exactement le numéro de commande déjà enregistré. Une simple référence marchande ne suffit pas. Un numéro explicitement différent, vide ou malformé n'est pas remplacé par la référence. Le format historique avec les deux champs reste accepté. La réponse brute est conservée sans ajout artificiel de preuve.
- **Garanties conservées :** vérification serveur auprès du prestataire, statut de succès, montant, devise, propriétaire et destination du portefeuille ; contrôle de la quantité historique de jetons et déduplication du crédit. Le montant `amountCustomer`, qui peut inclure des frais, ne remplace pas le montant de la recharge. Aucun assouplissement des retraits, de PawaPay ou des contrôles d'échec et d'attente.
- **Reprise :** le traitement de réconciliation existant peut reprendre une recharge en attente avec ce format lors de sa prochaine vérification, une fois le correctif déployé. Il ne relance pas de demande de débit. Une quantité de jetons manquante ou une preuve incohérente reste bloquante ; aucune transaction n'est déclarée payée à partir des seuls journaux.
- **Tests :** réponse réelle normalisée par `FlexPayService` avec transport simulé, parcours statut/callback/réconciliation et gestionnaire réel du portefeuille, doublons et chevauchements, panne simulée du journal puis reprise, conservation de la quantité historique, preuves incohérentes et quantité absente. Les dépôts et transactions de ces tests sont simulés : ils ne constituent ni un test des verrous PostgreSQL ni un paiement réel. Les six suites ciblées passent (153 tests) et le contrôle TypeScript du build réussit.
- **Portée :** correctif local sans changement de routes, DTO, variable d'environnement, migration, CI/CD, Terraform ou AWS. Aucun déploiement ni modification de solde de production effectué.
- **Validation finale :** campagne élargie hors PostgreSQL : 1 404 tests réussis sur 1 406, les deux échecs provenant d'une simulation `manager.query` absente dans les tests de publication de trajets. Ce fichier ayant été actualisé en parallèle, nouvelle exécution des six suites de paiement et de `trips.service.spec.ts` sur l'état courant : **194 tests réussis, 7 suites, aucun échec**. Aucun changement de trajet ajouté dans cette intervention. ESLint ciblé et `git diff --check` réussis ; pas de nouvelle campagne PostgreSQL ni de test en production.

## 2026-10-29 — Alertes de proximité : disponibilité par horaires et fraîcheur des candidats

- **Problème et choix utilisateur :** une commande future acceptée excluait le conducteur des nouvelles invitations sans comparer les horaires. Autorisation donnée de recevoir/accepter si les plages sont compatibles. Des positions de navigation anciennes pouvaient aussi être classées comme récentes.
- **Correctifs :** nouveau `src/trip-requests/dispatch/driver-schedule-policy.ts`, utilisé par la distribution, la carte de recherche, les réponses et les sauvegardes de trajets. Heure d'arrivée valide ou réserve de deux heures après le dernier départ souhaité, plus 30 minutes de transfert ; ces deux constantes sont des hypothèses de planification et non un calcul d'itinéraire. Demandes liées à un trajet terminé/annulé exclues des blocages résiduels. Verrou conducteur commun entre acceptations et publications, relecture en transaction courte sans réseau. `driver-location-policy.ts` classe la fraîcheur du point effectivement choisi ; `request-driver-queue.ts` garde le classement Redis 30 s pour le reconstruire au relais suivant.
- **Comportements conservés :** partage avec consentement et places disponibles, 40 s d'attention, refus propres au conducteur, protection des acceptations concurrentes, critères KYC/véhicule/proximité/auteur et repli SQL. Routes et contrats mobiles conservés, aucune migration supplémentaire, aucun déploiement ni changement de données de production. Détails et fichiers dans [le compte rendu mobile/backend](../../zwanga/docs/CORRECTIFS_ALERTES_HORAIRES_2026-10-29.md).
- **Vérifications :** dix nouveaux cas réels PostgreSQL dans `test/driver-schedule-postgres.ts`, tests de TTL Redis et tests unitaires adaptés. Première comparaison texte/UUID invalide détectée par PostgreSQL puis corrigée. Campagne finale des deux suites dispatch PostgreSQL/Redis : **157 réussites, trois cas optionnels ignorés, zéro échec**, environ 485 secondes ; les cas ignorés sont le benchmark et deux parcours inter-dépôts. Une précédente tentative avait dépassé le délai local de démarrage `initdb`, avant cette relance réussie. Campagne unitaire de 59 suites : 750 réussites et deux échecs de simulation `manager.query` dans `trips.service.spec.ts` ; après correction de cette fixture, les 41 tests de cette suite passent. Aucun test de livraison sur appareil physique ; les prestataires push sont simulés. La protection concurrente suppose le déploiement du correctif sur toutes les répliques.
- **P3 compilation locale :** `tsconfig.build.json` inclut désormais seulement `src/**/*.ts`, conservant ses exclusions existantes. Les diagnostics ignorés dans `tmp/` ne sont ni modifiés ni supprimés ; les migrations et utilitaires applicatifs sous `src/` restent inclus. `tsc --noEmit --incremental false -p tsconfig.build.json` réussit avec Node 24.22.1. Aucun build Docker, lancement de migration ou déploiement.
- **Clôture :** TypeScript relancé avec succès après typage des lectures SQL, ESLint des deux nouveaux fichiers réussi après formatage, `git diff --check` réussi. Les dernières retouches de type/format ne changent pas la logique validée par PostgreSQL ; aucun formatage global des fichiers préexistants.

## 2026-10-29 — Cohérence des paiements de réservation et clôture des trajets

- **Paiement unique en cours :** réservation durable de la tentative sous verrou de la réservation, dans `booking-payment-claim.ts`. Les appels FlexPay/PawaPay restent hors transaction. Une tentative en attente, sans référence prestataire ou d’un autre moyen de paiement est réutilisée ; seul un échec définitif permet une nouvelle tentative. La préparation du tarif relit aussi la réservation sous verrou pour ne pas écraser un succès concurrent.
- **Résultats tardifs :** `applyPaymentToBooking` recharge l’état courant sous verrou. Un ancien échec ne remplace plus le succès d’une autre tentative ; une réponse d’initiation tardive ne remet pas un succès en attente. Un succès historique tardif peut solder une réservation non payée, mais un second succès ne remplace pas le paiement déjà retenu et produit `BOOKING_PAYMENT_REVIEW_REQUIRED`. Aucune restitution automatique n’est inventée. Un échec de tentative n’est pas un remboursement et ne déclenche plus l’annulation globale de la récompense de parrainage ; les annulations/remboursements explicites conservent leurs traitements.
- **Clôture du trajet :** réutilisation du verrou de création des réservations, puis verrouillage ordonné des réservations en attente/acceptées et du trajet. L’absence de passager encore à déposer est revérifiée dans la transaction. Les notifications restent après validation de celle-ci.
- **Récupération des gains en jetons :** limitée aux réservations terminées, avec relecture du débit existant, absence de remboursement et couverture du montant selon le taux historique enregistré. Le gain est créé ou retrouvé sous le même verrou ; aucun nouveau débit ni recalcul au taux actuel. Une absence de gain ou de preuve ne compte plus comme une réparation réussie.
- **Compatibilité et exploitation :** mêmes routes et DTO ; aucun changement de taux, de commission, de délai d’expiration des demandes ni de règles de dispatch. Aucune migration supplémentaire ni variable d’environnement. Pas de modification CI/CD, Terraform ou AWS. Les tentatives anciennes ambiguës restent à réconcilier : ce correctif n’autorise jamais leur renvoi automatique. La protection applicative complète suppose que toutes les répliques exécutent cette version.
- **Tests :** non-régression unitaires/HTTP du périmètre financier et trajets ; nouveaux scénarios PostgreSQL dans `src/bookings/booking-financial-consistency-postgres.spec.ts`, activés avec `PAYOUT_TEST_POSTGRES_BIN`. Ils créent et suppriment leur propre base locale, appliquent aussi les gardes cash/jetons existantes, simulent les prestataires et bloquent les connexions externes. Couverture des appels concurrents, résultats désordonnés, clôture concurrente, réparation sans double débit, conservation du taux historique et rollback sur panne du registre des gains. Aucun paiement, push ou essai de production.

## 2026-10-29 — Recharge FlexPay : crédit du portefeuille après callback générique

- **Périmètre/problème confirmé :** `PaymentsService.handleFlexPayCallback` enregistrait le succès vérifié d'une recharge sans déclencher son crédit lorsque le prestataire appelait le callback générique. Le crédit dépendait alors du callback spécifique du portefeuille, d'une lecture de statut via le portefeuille ou du traitement différé. La lecture générique d'un statut terminal ne relançait pas non plus ce crédit. Ce défaut est reproduit sur données fictives ; il ne démontre pas le chemin exact suivi par le paiement de production signalé, dont les journaux n'ont pas été consultés.
- **Solution appliquée :** dans `src/payments/payments.service.ts`, `handleFlexPayCallback` vérifie/enregistre d'abord le résultat via `verifyFlexPayCallback`, puis attend `settleVerifiedFlexPayTopUp`. Cette dernière appelle le gestionnaire idempotent existant du portefeuille uniquement pour une recharge FlexPay réussie avec preuve complète. Le crédit est volontairement hors du bloc qui intercepte les erreurs de vérification prestataire : un échec du portefeuille remonte désormais à l'appelant, sans effacer le succès ni sa preuve. `checkPaymentStatus` reprend également ce crédit après une nouvelle confirmation ou depuis un succès local vérifié. Un callback négatif tardif ne rétrograde pas un succès ; celui-ci peut encore faire reprendre le crédit manquant.
- **Comportements conservés :** vérification indépendante auprès de FlexPay, appartenance de la recharge, référence, numéro de commande, montant et devise ; aucun succès accordé sur le seul contenu du callback. La quantité créditée reste celle enregistrée à l'achat, avec le format historique existant en repli, jamais un recalcul arbitraire depuis le montant monétaire. Le portefeuille conserve ses transactions, verrous et contrôles de doublon par paiement. Le traitement différé reste disponible. Les routes et réponses mobiles, le paiement final de la réservation, les compléments cash, les bonus, commissions, abonnements, retraits et PawaPay ne sont pas modifiés. Aucune nouvelle demande de débit, migration, variable d'environnement ou modification de schéma.
- **Tests ajoutés/adaptés :** `src/payments/flexpay-topup-settlement.spec.ts` ajoute 26 cas. Ils couvrent attente du crédit avant retour, erreur de gestionnaire, reprise par statut ou traitement différé, preuve incomplète/incohérente, timeout, callback négatif tardif, autres usages FlexPay inchangés, et composition des vrais contrôleurs/services avec le vrai gestionnaire du portefeuille. Les dépôts, le prestataire et les transactions sont simulés : crédit unique après répétitions/chevauchements, rollback simulé d'une écriture de journal, quantité historique et quantité absente. Ces tests ne valident pas les verrous PostgreSQL réels. Deux fixtures de `payments.service.spec.ts` sont complétées avec propriété de la recharge, preuve brute et gestionnaire enregistré ; les assertions de vérification existantes restent présentes et l'appel au gestionnaire est désormais vérifié.
- **Résultats :** avant correction, 6 des 20 premiers tests de caractérisation échouaient sur l'absence de règlement immédiat ; après correction et ajout des scénarios intégrés, les 26 passent. La campagne élargie `payments`/`wallet` hors fichiers `postgres` donne **466 tests réussis, 30 suites, 0 échec**. TypeScript de production (`tsc --noEmit --incremental false -p tsconfig.build.json`), ESLint du nouveau fichier de tests et `git diff --check` des fichiers de paiement réussissent. Côté mobile, 45 tests ciblés réussissent (`arrivalTokenComplementFlow`, `arrivalPaymentVerification`, `arrivalPaymentRecoveryUX`, `tokenCashFallback`, `topUpIntent`) ; aucune nouvelle modification applicative mobile dans cette étape.
- **Limites/autorité :** préparation locale autorisée, sans déploiement, lancement de migration, accès à une base existante, envoi de paiement ou reprise d'une transaction de production. Tests JavaScript/TypeScript avec prestataire simulé, pas d'essai financier réel ni sur téléphone physique ; pas de nouveau test PostgreSQL, de lint global backend ou d'audit de toutes les fonctionnalités. Le succès du prestataire, le crédit du portefeuille et le règlement de la réservation signalée doivent encore être rapprochés pour établir la cause précise de l'incident. Les modifications concurrentes hors paiement sont préservées.

## 2026-10-29 — Relais des demandes : positions récentes sollicitées en premier

- **Constat :** les positions des chauffeurs sont durables et n'expirent pas (`USABLE_DRIVER_LOCATION_SQL`). Le relais séquentiel triait uniquement par distance. Un chauffeur localisé il y a plusieurs jours près du départ pouvait donc recevoir la première invitation et occuper 40 secondes, alors qu'il n'est probablement plus sur place.
- **Solution appliquée :** dans la découverte de `sequential-candidates.ts`, les positions de présence plus vieilles que 30 minutes (`RECENT_DRIVER_POSITION_MINUTES`, `STALE_PRESENCE_RANK_SQL` dans `driver-location-policy.ts`) passent après les positions récentes, puis l'ordre par distance s'applique comme avant. Les trajets en cours gardent leur priorité habituelle. C'est un tri uniquement : aucun chauffeur n'est exclu, et le rayon de 5 km, l'éligibilité, la validation de chaque candidat dans la file Redis, les verrous, les délais et les notifications sont inchangés. Une nouvelle position remet immédiatement le chauffeur dans l'ordre par distance. Pas de migration, pas de variable d'environnement, pas de changement de contrat mobile.
- **Vérifications :** `sequential-candidates.spec.ts` (5 tests) et `dispatch-postgres.spec.ts` sur PostgreSQL 18/PostGIS jetable (90 tests réussis, dont le nouveau cas : chauffeur proche localisé il y a deux jours classé après deux chauffeurs récents, puis remis en tête après une nouvelle position). 32 suites ciblées `trip-requests/dispatch` et `notifications` réussies (347 tests, les suites nécessitant une base ou Redis réels étant ignorées dans cette exécution). Aucune nouvelle erreur TypeScript : les erreurs restantes de `tsc --noEmit` concernent uniquement des fichiers de test existants (`*.spec.ts`, `test/`).
- **Limites :** `sequential-dispatch.postgres.spec.ts` n'a pas été exécuté car aucun Redis jetable n'était disponible localement. Aucun essai sur appareil ni déploiement.
- **Pistes non appliquées, à décider :** passer au chauffeur suivant sans accusé de réception (impossible sans risque tant que l'accusé natif Android v6 n'est transmis qu'au retour de JavaScript) ; élargir le rayon au-delà de 5 km (un test verrouille aujourd'hui volontairement 5 km) ; inviter plusieurs chauffeurs en parallèle ; demandes programmées sans sonnerie ; retrait des protocoles v1 à v4 ; tableau de bord des accusés.

## 2026-10-28 — Relais des demandes : nettoyage SQL ciblé et historique volumineux

- **Incident vérifié :** le 27 octobre entre 20 h et 21 h 30 (Kinshasa), 735 dépassements de délai concernaient le nettoyage des notifications de contre-offres avant le relais. La table de production comptait environ 211 000 notifications lors du diagnostic ; aucun index adapté au filtre JSON par demande n'était présent. Les optimisations Redis seules ne corrigeaient pas ce blocage.
- **Correctif local :** `retire-request-invitations.ts` cible une seule demande et les identifiants de contre-offres fermées. Sans contre-offre annulée/rejetée, il n'exécute plus ce nettoyage de notifications. Les offres déjà fermées restent prises en charge lors d'une reprise. L'expiration et la désactivation des notifications restent atomiques sous le verrou de la demande ; une erreur annule la transaction et conserve la possibilité de réessayer.
- **Migration additive et réversible :** `1780000099000-IndexRequestNotificationRetirement`, enregistrée dans le catalogue TypeORM, ajoute `IDX_notifications_active_request_type` sur `(data->>'tripRequestId', data->>'type')` pour les notifications actives. Elle accélère aussi les anciennes requêtes pendant un déploiement progressif. Aucun changement de statut, suppression de notification, nouveau paramètre d'environnement ou changement de contrat mobile. L'index d'expressions est déclaré `synchronize: false` dans l'entité pour éviter sa suppression par la synchronisation locale.
- **Déploiement à prévoir, non exécuté :** appliquer cette migration avant le nouveau code via le mécanisme existant. Pour rester compatible avec le runner transactionnel actuel, elle n'utilise pas `CONCURRENTLY` : la création peut momentanément bloquer les écritures sur `notifications`. Attente de verrou limitée à 5 secondes, requête limitée à 30 secondes, budgets précédents restaurés ; en cas d'échec, la migration échoue et sa transaction est annulée. Prévoir un créneau calme et vérifier son succès, sans augmenter aveuglément ces limites. `down` retire uniquement l'index et réintroduit le risque de lenteur ; aucun historique n'est effacé. CI/CD et Terraform inchangés.
- **Tests de volume :** PostgreSQL/PostGIS et Redis jetables, 211 000 notifications synthétiques ; vérification du plan réel des `UPDATE`, utilisation de l'index sans parcours complet de `notifications`, montée/descente/réapplication de migration, conservation des autres demandes et des notifications financières, tolérance des identifiants historiques malformés sans conversion UUID, annulation atomique en cas de panne et reprise sans doublon. Les notifications historiques non concernées sont laissées inchangées.
- **Mesures locales :** création de la première invitation 44 ms ; refus puis relais 359 ms ; traitement d'une expiration forcée 36 ms ; annulation 7 ms. Avec le même historique, 60/60 demandes réussies en série (p95 56 ms), puis 60/60 avec huit travailleurs sur trois instances de relais (p95 400 ms, maximum 475 ms), sans doublon de conducteur/demande en attente.
- **Parcours croisé :** API locale, sources des actions mobiles, fournisseur FCM simulé ; première livraison simulée 161/89 ms, deux échéances réelles de 40 secondes relayées après 40,802/41,091 secondes. Ces parcours utilisent des fixtures réduites, distinctes du test de volume. Ils ne prouvent pas la réception ni la sonnerie physique Android/iOS.
- **Non-régression :** 218 tests réussis dans 13 suites ciblées, incluant les bases réelles jetables, les contre-offres, les trajets partagés, les refus et acceptations, les échéances, les notifications temps réel et la migration. Contrôle TypeScript du build et `git diff --check` réussis. La totalité des tests du projet n'a pas été relancée.
- **Reproduction :** définir `DISPATCH_TEST_POSTGRES_BIN`, puis `DISPATCH_TEST_LOAD=1` et lancer `node test/run-sequential-dispatch.cjs src/trip-requests/dispatch/sequential-dispatch.postgres.spec.ts`. Le parcours mobile exige en plus `RIDE_AUDIT_MOBILE_ROOT` pointant vers le dépôt mobile local. Le lanceur ne lit pas `.env`, utilise un Redis temporaire hors port 6379 et arrête ses instances à la fin. Aucun déploiement, push réel ni accès AWS pendant les correctifs.

## 2026-10-27 — Prix visible dans la notification conducteur, sans carte

- **Périmètre et problème :** le montant pouvait être masqué par la destination dans la notification compacte. La demande initiale d’aperçu cartographique a été retirée par l’utilisateur pendant le travail.
- **Appliqué :** montant connu dans le titre (`Budget` pour une demande, tarif pour une réservation), départ et destination en texte, et détail Android dépliable en texte. Fichiers mobiles : `features/notifications/driverNotificationCard.ts`, `native/android/notifications/RideNotificationBundle.java` et sa copie générée Android. Backend : `src/notifications/ride-card-content.ts`, `android-driver-backup.ts`, `ios-driver-push.ts`. Le prix reste par place, conformément aux données existantes ; aucun total n’est inventé. Un montant absent ou invalide ne devient pas « Gratuit ».
- **Conservé :** actions Accepter/Refuser, destinataire, confidentialité sur écran verrouillé, déduplication, durée et transfert de sonnerie, navigation vers la demande. Les limites de taille du push sont conservées et le texte secondaire est raccourci si nécessaire.
- **Carte retirée :** aucun téléchargement d’image, endpoint cartographique, cache d’image ou permission supplémentaire n’est ajouté au résultat final. Aucun changement de base de données ni déploiement.
- **Vérifications :** 55 tests JavaScript mobiles et 47 tests backend réussis ; compilation de l’APK natif de test réussie ; 9 scénarios locaux sur émulateur Android réussis (prix dans le titre, boutons, doublon, secours Android, expiration, récupération du travail persistant, veille et plein écran autorisé). Parité des sources natives et TypeScript backend de production validés. Tests concernés : `tests/driverNotificationActions.test.js`, `scripts/audits/test-native-ride-delivery.cjs`, son `NativeCardProbe.java`, et `src/notifications/ride-card-content.spec.ts` côté backend.
- **Limites :** tests Android dans l’application isolée `com.zwanga.audit`, notifications synthétiques, aucun push réel ni essai sur téléphone physique/iOS. Les tests APNs vérifient le contenu du message, pas son rendu sur un iPhone. Nouveau build Android nécessaire pour la présentation native ; backend préparé, non déployé. Ces résultats ne certifient pas l’absence de crashs en production.


## 2026-10-27 — Correction des tests CI des demandes de trajet

- **Journal fourni :** 9 échecs dans 4 suites après l'ajout des refus persistants et du conducteur ciblé.
- **Base de test :** `shared-trip-postgres.spec.ts` applique désormais la migration existante `RememberDriverRequestRefusals1780000095000`. Sa table SQL n'est pas créée par la synchronisation des entités TypeORM. Les migrations de production sont déjà enregistrées ; aucune nouvelle migration n'est nécessaire pour ce correctif.
- **Concurrence :** les deux tests utilisant des transactions simultanées attendent toutes leurs fins avec `Promise.allSettled`, puis propagent les erreurs. Cela empêche le nettoyage `TRUNCATE` du test suivant de démarrer alors qu'une transaction précédente travaille encore.
- **Contrats :** simulation de `manager.query` complétée pour le contrôle de confidentialité ; attentes adaptées au filtre de visibilité et à la relation `targetDriver`, en conservant les assertions d'expiration, de propriétaire et d'activité.
- **Non-régression :** deux scénarios PostgreSQL supplémentaires vérifient l'absence de notification après refus et pour une demande ciblant un autre utilisateur.
- **Validation :** 83 tests réussis dans 7 suites (`shared-trip-postgres`, `trip-request-expiration`, `request-availability`, `request-activity`, `trip-request-privacy`, `request-pages`, `driver-choice`), dont 24 scénarios sur PostgreSQL/PostGIS jetable. `tsc --project tsconfig.build.json --noEmit --incremental false` réussi. Exécution locale sur Windows, Node 24.11.0 et PostgreSQL 18 ; la totalité de la suite CI n'a pas été relancée.
- **Portée :** quatre fichiers de tests et cette documentation uniquement ; aucune modification du comportement de production, du CI/CD ou de l'infrastructure AWS dans ce correctif. Aucun envoi de notification réelle ni déploiement.

## 2026-10-27 — Tests locaux intégrés du relais et des notifications mobiles

- **Demande :** vérifier ensemble les ajouts backend et mobile sans solliciter les utilisateurs réels.
- **Ajout :** deux parcours croisés exécutant l'API NestJS, PostgreSQL/PostGIS, Redis, le transport de push local, le publieur Android natif et les gestionnaires TypeScript du mobile. Le véritable cron a relayé une demande ignorée après 41,164 secondes mesurées.
- **Banc :** horloge synthétique alignée sur celle de l'émulateur et dossiers de résultats séparés ; aucune modification de la logique de production. Les fichiers et comportements conservés sont détaillés dans le rapport.
- **Vérifications :** 106 tests d'intégration backend, 51 tests de contrats, 129 tests mobiles et 30 scénarios natifs Android réussis ; contrôle TypeScript du build réussi. Le contrôle TypeScript global a relevé 40 erreurs de tests préexistantes.
- **Limites :** fournisseur Firebase simulé, application Android de test séparée, pas de recette complète React Native ni d'essai physique/iOS. Aucun déploiement.
- **Rapport et reproduction :** [tests d'intégration locaux](TESTS_INTEGRATION_RELAIS_2026-10-27.md).


## 2026-10-27 — Compatibilité sonnerie avec Android 1.0.18 (176)

- Préparation serveur : identifiant de secours par type, expiration de transport bornée pour les demandes séquentielles, Redis isolé dans le pipeline de tests.
- Contrats v0 à v6 conservés ; aucune migration supplémentaire ni modification mobile d'exécution. Les migrations 95 à 98 du relais restent nécessaires pour publier le lot complet.
- 45 tests backend, 88 tests mobiles et 20 contrôles croisés réussis ; TypeScript backend et YAML vérifiés. Ni déploiement, ni notification réelle, ni essai physique.
- Détail, limites et test avec le mobile du store : [rapport](AUDIT_RECEPTION_SONNERIE_BACKEND_2026-10-27.md).


## 2026-10-27 — Correctifs du relais et des réponses aux demandes

- Délais Redis complétés, acceptation protégée avant préparation puis finalisée avec la réservation, reprise des trajets provisoires et fenêtre distincte pour les contre-propositions.
- Migration `1780000098000-RequestResponsePhases` préparée ; contrôles d'accès et notifications obsolètes adaptés. Paiements, réservations des trajets publiés et ciblage privé conservés.
- 104 scénarios d'intégration serveur, 59 tests unitaires serveur et 23 tests mobiles distincts réussis. TypeScript vérifié ; push simulés, bases jetables, aucun déploiement.
- Fichiers, résultats et limites : [rapport des correctifs](CORRECTIFS_RELAIS_DEMANDES_2026-10-27.md).


## 2026-10-27 — File Redis et relais des demandes après 40 secondes

- **Demande :** solliciter un seul conducteur, passer au suivant après refus ou
  absence de réponse pendant 40 secondes, retirer la demande après acceptation.
- **Solution préparée :** file Redis, callback authentifié, traitement serveur des
  échéances, historique SQL, contrôles d'acceptation et migration backend.
- **Comportements conservés :** demandes ciblées privées, contrôles de proximité,
  formats de notification et parcours de réservation des trajets publiés.
- **Vérifications et limites :** voir [le dossier technique](FILE_DEMANDES_REDIS_2026-10-27.md).
  Aucun déploiement ni test push sur des utilisateurs de production.

## 2026-10-27 — Destinataire facultatif des demandes de trajet

- Problème : aucun ciblage d'un conducteur proche ou connu.
- Appliqué : sélection éligible bornée, audience privée, contrôles des lectures,
  offres, refus et notifications ; élargissement explicite sous verrou de commande.
  Migration additive 1780000096000 et protections contre une ouverture involontaire.
- Conservé : diffusion sans destinataire, acceptation volontaire, prix et dates,
  refus persistants et règle du premier conducteur qui accepte.
- Vérifications et limites : tests unitaires et PostgreSQL/PostGIS jetables,
  compilation NestJS ; pas de déploiement, de base réelle ni d'envoi push réel.
  Voir [le rapport complet](DEMANDE_CONDUCTEUR_CIBLE_2026-10-27.md).


## 2026-10-27 - Refus persistants des demandes par conducteur

- Probleme : un refus arretait une alerte sans retirer durablement la demande
  des listes ; refus sans notification ou apres expiration parfois non enregistres.
- Applique : table par conducteur/demande, transaction idempotente, filtres des
  listes/details/pagination, alertes immediates/programmees/partagees et reouverture.
  Migration additive 1780000095000, non appliquee en production.
- Conserves : demande du passager, autres conducteurs, trajets attribues,
  absence de penalite globale et absence de masquage pour une demande ignoree.
- Verification : 167 tests dans 10 suites, puis 33 tests de reouverture/routage/
  confidentialite (avec recoupement) ; compilation NestJS reussie.
  PostgreSQL/PostGIS : 73 scenarios existants passent ; le nouveau scenario
  de refus passe en relance ciblee apres stabilisation de sa fixture temporelle.
- Details, fichiers, commandes de controle et limites :
  [rapport refus conducteur](REFUS_DEMANDES_CONDUCTEUR_2026-10-27.md).
  Bases jetables locales uniquement ; aucun push reel ni deploiement.


## 2026-10-27 — Tests de notifications et de dispatch après réservation des envois

- Le journal CI fourni présente 12 échecs dans deux suites. Les simulations de
  `notifications.service.spec.ts` ignoraient la mise à jour conditionnelle des
  notifications réservées et conservaient les anciennes tailles de lots.
  `dispatch-speech.spec.ts` simulait encore une allocation individuelle, alors
  que le service utilise désormais une sélection et une écriture groupées.
- Les simulations respectent les réservations actuelles : cinq envois urgents
  simultanés au maximum, vingt lots au maximum par passage, arrêt des nouvelles
  réservations après deux secondes. Les tests contrôlent les mises à jour avec
  identifiant de réservation, l'annulation des notifications obsolètes et la
  libération des traitements simulés même lorsqu'une assertion échoue.
- Régressions couvertes : perte de réservation avant envoi, résultat d'un ancien
  worker qui ne doit pas écraser celui de son successeur, descriptions vocales
  pour 1, 3 et 50 invitations avec un nombre constant de requêtes simulées.
- Validation locale : `jest --runInBand --silent src/notifications
  src/trip-requests/dispatch` réussit avec 290 tests dans 26 suites ; 71 tests
  conditionnels ne sont pas exécutés. `tsc --noEmit --incremental false -p
  tsconfig.build.json` réussit également. Ce passage ne remplace pas la recette
  PostgreSQL ni l'exécution complète du pipeline sur le futur commit.
- Périmètre du correctif : trois fichiers de tests et cette documentation.
  Aucun changement du service en production, du schéma, du CI/CD ou d'AWS pour
  ce correctif ; les autres modifications déjà présentes dans le dépôt restent
  distinctes. Aucun envoi réel aux fournisseurs ni déploiement.

## 2026-10-27 - Node et dependances de securite

- Probleme : Node non fixe au correctif LTS actuel et 30 paquets affectes selon npm.
- Solution : Node 24.22.1, versions compatibles et substitutions ciblees, Docker/Compose/CI alignes.
- Precautions : aucun deploiement, migration ou changement du schema ; registre ADOT conserve.
- Fichiers, mesures et limites : [rapport de securite des dependances](operations/node-dependencies-security-2026-10-27.md).


## 2026-10-24 — Reprises fiables backend/mobile et traitements bornés

- **KYC Didit :** dans `src/users/didit-kyc.service.ts`, les événements d'une
  session remplacée ne modifient plus ni le dossier ni son identifiant de
  session, même après plusieurs livraisons. Les événements de démarrage tardifs
  ne font pas régresser une décision ; une approbation concurrente empêche aussi
  une création de session de la remplacer. Les mises en revue/resoumission
  légitimes de la session courante restent traitées, conformément aux
  [statuts Didit](https://help.didit.me/verification-sessions/session-statuses).
- **Sessions :** `POST /auth/refresh` accepte un `requestId` UUID v4 optionnel.
  Le mobile le sauvegarde avant envoi. Le backend conserve un reçu AES-GCM dans
  Redis pendant 120 secondes, écrit avant la rotation conditionnelle. La reprise
  exige le même identifiant et les empreintes de la session actuellement en base.
  Déconnexion, nouveau login, suspension, changement de rôle et réinitialisation
  du PIN restent prioritaires. Aucun ancien jeton n'est accepté sans ces preuves.
  Redis indisponible : 503, pas de rotation sans reçu. Clients sans `requestId` :
  ancien comportement conservé, sans bénéfice de reprise d'une réponse perdue.
- **Demandes de trajet :** `PUT /trip-requests/:id/release-driver` accepte
  `searchNow` optionnel (true par défaut pour les anciens clients). true renouvelle
  la plage à maintenant → +30 minutes et rend la demande éligible au dispatch ;
  false libère le conducteur et laisse la demande expirée jusqu'à modification
  des horaires. Une demande immédiate n'est plus diffusée à tous les conducteurs
  par ce chemin : le worker existant sélectionne le prochain conducteur éligible.
- **Paiements :** récupération toutes les 10 secondes, cinq opérations réclamées
  au maximum, deux traitements simultanés, aucun chevauchement local ; leases et
  contrôles de révision conservés. Une erreur d'acquittement n'interrompt plus les
  autres opérations. Backoff plafonné à 15 minutes et avertissement dès 15 minutes
  d'ancienneté. Les échéances déjà enregistrées et les leases de 15 minutes restent
  respectées ; ce n'est pas une garantie de règlement en 15 minutes.
- **GPS :** progression cadencée à une évaluation/seconde/trajet/processus avec
  relecture différée, sans réponse fondée sur un état ancien mis en cache. Chargement
  limité aux réservations acceptées, absentes ou à embarquement incertain ; jointure
  du profil conducteur retirée de cette lecture. Logique d'arrivée, points et gains
  conservée. Le regroupement n'est pas un verrou distribué entre instances.
- **Vérifications :** 681 tests ciblés/49 suites backend, 441 tests JavaScript
  mobile/44 fichiers ; quatre tests supplémentaires avec PostgreSQL 18 jetable
  après autorisation de démarrage hors environnement restreint. Base temporaire
  nettoyée. Simulation couplée des vrais services : réponse perdue, deux requêtes,
  une rotation, aucune déconnexion. Vérifications TypeScript sans émission des
  deux dépôts. Fournisseurs simulés ; aucun paiement/OTP/push réel, ni essai natif.
- **Déploiement ultérieur :** backend d'abord, puis mobile (nouveaux champs de DTO).
  Aucun changement Terraform, AWS, CI/CD, `.env`, dépendance, migration, commit ou
  push. Aucune nouvelle variable obligatoire : le secret JWT de renouvellement et
  Redis existants servent au reçu. Une reprise après expiration du reçu ou perte
  de Redis peut encore imposer une reconnexion ; ne pas assimiler ces tests à un
  test de charge ni à une validation de haute disponibilité en production.

### Vérification complémentaire du 24 octobre 2026

Les correctifs ci-dessus étaient déjà présents dans les deux répertoires lors
de cette reprise. Ils ont été relus et validés sans écraser les modifications
locales ni ajouter de changement métier.

- Backend : `jest --runInBand --silent --testPathIgnorePatterns src/database`
  réussit avec **2 738 tests dans 219 suites** ; 189 tests conditionnels et
  11 suites restent ignorés. Cette commande exclut les suites de `src/database`.
- PostgreSQL : les **4 tests** de `session-rotation-postgres.spec.ts` réussissent
  séparément sur un cluster PostgreSQL 18 jetable, sans configuration applicative.
  Le premier démarrage était empêché dans le sandbox ; l'exécution autorisée hors
  sandbox a réussi, puis le cluster temporaire a été arrêté et supprimé.
- Mobile : **441 tests JavaScript ciblés dans 44 fichiers** réussissent ; les SDK,
  transports et stockages natifs restent simulés.
- `tsc --noEmit --incremental false` réussit dans les deux dépôts (configuration
  `tsconfig.build.json` pour le backend). `git diff --check` ne signale aucune
  erreur dans les deux dépôts.
- Simulation couplée avec le code réel d'authentification backend et mobile :
  réponse perdue après la rotation, reconnexion, même identifiant de tentative,
  **deux requêtes, une seule rotation, session récupérée sans déconnexion**.
  Redis, PostgreSQL et le transport sont simulés dans cette simulation spécifique.

Ces contrôles ne remplacent pas une recette Android/iOS sur appareil ni un test
de charge. Aucun service de paiement, OTP, KYC ou push réel n'a été appelé et
aucun changement AWS, Terraform, CI/CD ou publication n'a été effectué.

## 2026-10-24 — Correctifs des tests de sécurité Didit et HTTP

- Le statut envoyé par le mobile reste accepté dans le DTO mais ne décide plus
  du KYC. Décision fournisseur incomplète : 502 explicite, aucune écriture ni
  activation ; approbations/rejets existants préservés.
- Horodatage signé lié à l'en-tête et à la fenêtre de validité des webhooks.
  Rejeu avec en-tête rafraîchi bloqué, formats numériques/texte pris en charge.
  V2 invalide non rétrogradable ; Simple exige une décision serveur fraîche et
  ne stocke plus de données non signées en cas de panne fournisseur.
- En-têtes HTTP : retrait de l'empreinte Express, `nosniff`, absence de cache
  pour auth/KYC et les requêtes autorisées. CORS, Swagger et médias inchangés.
- Validation : 499 tests backend/31 suites, 47 tests JS mobile/3 fichiers,
  TypeScript sans émission et deux reproductions Didit désormais négatives.
  Aucune requête fournisseur réelle, migration, variable ajoutée, modification
  mobile, Terraform, AWS, CI/CD, commit ou push.
- Détails et limites : [suivi du rapport de sécurité](operations/penetration-tests-2026-10-24.md).

## 2026-10-24 — Tests de sécurité locaux backend/mobile

- Campagne ciblée, sans correctif métier, changement d'infrastructure, paiement,
  appel fournisseur, modification de compte ni déploiement.
- Ajout d'une sonde HTTP/Socket.IO limitée à la boucle locale, de 24 tests
  HTTP adverses isolés et de deux reproductions KYC hors réseau.
- Résultats : 388 tests backend et 194 tests JavaScript mobile réussis ;
  26 contrôles réseau conformes et 2 observations ; activité Android interne
  refusée à l'appel externe sur l'émulateur debug. TypeScript backend validé.
- Deux défauts Didit reproduits séparément : statut client utilisé lorsque la
  décision fournisseur manque, et ancien webhook signé accepté avec un en-tête
  temporel récent. Scripts d'audit volontairement en sortie 1 si reproduits ;
  pas de changement de la suite CI/CD. Aucun test de paiement ou KYC payant.
- Détails, conditions d'exploitation, limites et recommandations :
  [rapport de sécurité](operations/penetration-tests-2026-10-24.md) et
  [modèle de menaces](../zwanga-backend-threat-model.md).

## 2026-10-23 — Bascule vers les espèces après complément Mobile Money bloqué

- Commande authentifiée/idempotente, marqueur durable et garde-fous transactionnels
  préparés pour payer le trajet en espèces sans attendre le résultat d’une recharge.
  La recharge tardive reste créditable dans le portefeuille, pas dans ce trajet.
- Fichiers, précautions et tests : [bascule cash](finance/token-cash-fallback.md).
  Règles cash/parrainage conservées ; réception des espèces toujours confirmée
  par le conducteur. Collecte directe en attente non débloquée artificiellement.
- Vérifications : 47 tests de paiement/reprise et 108 tests de commissions réussis,
  dont PostgreSQL 18/PostGIS isolé ; trois cas de compatibilité ignorés faute de
  commit de déploiement explicite. TypeScript build sans émission et diff check
  réussis ; suite backend globale non relancée. Aucun déploiement, aucun
  paiement fournisseur, aucune migration sur une base existante ni essai natif.

## 23 octobre 2026 — Cohérence backend/mobile : chat, reconnexion et notifications

- **Constat :** le mobile envoyait les messages par HTTP, mais seul le gateway
  diffusait `new_message`. Les notifications financières/KYC et le signal
  `server_restart` n'étaient pas entièrement traités côté mobile. Les retraits
  de parrainage mobiles ne transmettaient pas de clé durable de reprise.
- **Backend appliqué :** `src/chat/chat-realtime.service.ts` est lié au même
  serveur `/chat` et à son adaptateur existant. `ChatService` diffuse une seule
  fois après sauvegarde vers les rooms utilisateurs authentifiées, y compris
  sans jeton push. Les participants réels d'une réservation sont recontrôlés ;
  les anciennes adhésions étrangères ne reçoivent rien. Le gateway ne rediffuse
  plus le message. L'échec de diffusion ne transforme pas l'enregistrement en
  erreur et les lectures REST restent disponibles.
- **Compatibilité Didit :** `didit-kyc.service.ts` ajoute `launchMode` à la réponse
  de création de session. Les champs existants restent inchangés. Le SDK reste
  le choix normal ; le mobile peut respecter un mode `hosted` explicitement
  choisi par le serveur, pour la même session et une URL Didit validée.
- **Mobile associé (`../zwanga`) :** intention de retrait persistée avant POST,
  conservation du montant/téléphone/UUID, lecture par ID après confirmation,
  reconnexion temporaire bornée avec backoff/jitter, relecture du chat au retour
  du socket, politique commune de navigation et invalidation de cache pour
  retraits, ajustements de jetons, commissions, paiements et décisions KYC.
  Le contenu d'une notification ne donne jamais une autorisation ni un solde.
- **Vérifications :** 228 tests backend réussis dans 18 suites ciblées, dont
  échanges Socket.IO réels en boucle locale avec dépendances simulées ;
  vérification TypeScript backend sans émission réussie. Côté mobile : 494 tests
  JavaScript réussis dans 45 fichiers et TypeScript sans émission réussi ;
  leurs limites sont détaillées dans le journal du dépôt mobile.
- **Périmètre conservé :** aucun paiement réel, migration nouvelle, changement
  Terraform/CI/CD, modification AWS ou push GitHub pour ces correctifs.
  Les 14 anciens appels mobiles vers des routes absentes restent inchangés :
  leur suppression groupée a été bloquée par le contrôle de sécurité et requiert
  une validation séparée des contrats. Aucun écran actif identifié ne les utilise.
- **Limites :** pas de recette Android/iOS physique ni validation de la version
  des stores. Déployer le backend seul ne met pas à jour les handlers mobiles ;
  ces comportements demandent la distribution de la nouvelle version mobile.

## 23 octobre 2026 — Reprise Mobile Money et changement de paiement après refus

- **Constat / périmètre :** une réponse perdue au complément en jetons pouvait
  laisser le passager sans référence et sans possibilité sûre de changer.
  Le mixte était refusé même après un échec fournisseur confirmé ; un callback
  de refus ancien pouvait aussi rétablir le mode électronique.
- **Solution :** nouvel endpoint authentifié/limité `POST /wallet/topups/recover`
  dans `src/wallet/wallet.controller.ts`, `dto/recover-topup.dto.ts` et
  `wallet.service.ts`. `src/payments/topup-recovery.ts` et `payments.service.ts`
  retrouvent la tentative par sa clé d'origine ou réservent cette référence en
  annulation si elle n'a jamais été enregistrée. L'index unique départage
  récupération et initiation tardive ; aucun nouveau débit ni HTTP sous verrou.
  Un paiement en attente existant n'est jamais déclaré refusé sans preuve.
- **Rejeu :** l'initiation idempotente relit désormais un résultat fournisseur
  existant sans refaire la collecte ; le service wallet applique le crédit
  vérifié/dédupliqué existant avant de retourner son solde.
- **Réservation :** `src/bookings/bookings.service.ts` réconcilie le paiement
  électronique avant de permettre un autre mode, bloque attente/inconnu/succès
  et ignore un ancien refus reçu après passage en espèces/jetons.
  `mixed-cash-payment.service.ts` accepte le mixte après `FAILED`/`CANCELLED`
  mais conserve le blocage pour attente/succès et recharge non résolue. Cela
  remplace expressément la règle du 22 octobre « même échoué » ci-dessous.
- **Conservés :** identité authentifiée, paramètres d'origine, preuve de crédit,
  déduplication, contrôle du montant/arrivée et réception cash par le conducteur.
  Le parrainage reste calculé sur la part espèces ; aucun calcul ajouté sur
  les jetons. Pas de nouvelle migration : référence unique existante utilisée.
- **Vérifications :** 158 tests unitaires/services réussis (paiements, wallet,
  réservations, claim idempotent et nouvelles suites `topup-recovery` et
  `booking-payment-recovery`), puis 11 tests PostgreSQL isolés réussis dans
  `mixed-cash-payment-postgres`, y compris deux courses réelles sur l'index
  unique. Cluster jetable local avec transports simulés, sans base distante.
  TypeScript build sans émission et lint des deux nouveaux fichiers de
  production réussis. Les erreurs du TypeScript global des anciennes specs et
  du lint global ne sont pas certifiées corrigées.
- **Livraison / limites :** aucune production modifiée, aucun déploiement,
  secret ou paiement réel. Backend à livrer avant le mobile ; une collecte
  déjà envoyée sans résultat exploitable reste à réconcilier, elle ne peut pas
  être effacée sur simple timeout. La migration mixte antérieure demeure un
  prérequis si non livrée. Parcours, fichiers mobiles et recette physique :
  [fiche du dépôt mobile voisin](../../zwanga/docs/PAIEMENT_RECUPERATION_MOBILE_MONEY.md).

## 22 octobre 2026 — Paiement mixte jetons et espèces après l'arrivée

- **Problème / périmètre :** un solde de jetons insuffisant imposait le complément
  Mobile Money. Ajout local du complément cash autorisé par l'utilisateur ;
  le correctif précédent de vérification MM est conservé. Aucune opération sur
  la production, aucun appel prestataire ni déploiement.
- **Endpoint :** `src/bookings/mixed-cash-payment.{controller,service}.ts`,
  `dto/mixed-cash-payment.dto.ts` et `bookings.module.ts` ajoutent
  `POST /bookings/:id/pay-tokens-cash`, authentifié et limité en fréquence.
  Arrivée confirmée, réservation terminée, CDF, propriétaire, deux moyens acceptés,
  prix/valeur/quantité consentis et solde disponible sont revérifiés. Aucune
  conversion avant arrivée, après cash reçu ou paiement réussi. La présence
  d'un paiement fournisseur sur la réservation, même échoué, ou d'une recharge
  encore en attente bloque la conversion pour éviter un règlement concurrent.
- **Atomicité :** verrou de réservation, verrous des portefeuilles ordonnés,
  débit avec le service wallet existant, écriture de gain et notification outbox
  dans la même transaction. Aucun appel fournisseur. Une reprise avec les mêmes
  montants lit le résultat existant ; une différence est refusée. Une panne de
  cache après commit ne transforme pas le succès en échec. Les recommandations
  `supabase-postgres-best-practices` ont guidé la durée et l'ordre des verrous.
- **Contrat additif :** `entities/booking.entity.ts`, `bookings.service.ts`,
  `driver-finance.service.ts` et `driver-settlements.service.ts` préservent le
  brut/subvention ; après mixte, `paymentAmount` est le reliquat cash,
  `mixedTokenAmount`/`mixedTokenQuantity`/`mixedPaymentAt` prouvent la part jetons.
  Le total passager est cash + jetons. Le mode reste `cash/not_required` ; les
  contraintes de réception et fonctions de commission cash existantes restent
  inchangées. La créance conducteur couvre les jetons nets de commission plus
  une éventuelle subvention, jamais les espèces déjà reçues physiquement.
  Une subvention disponible peut être étendue seulement si elle correspond
  exactement à la réservation antérieure ; aucun gain incohérent n'est écrasé.
- **Parrainage :** inchangé à la demande explicite de l'utilisateur, sur la part
  espèces effectivement confirmée uniquement. Aucun calcul sur les jetons.
- **Migration :** `1780000089000-MixedTokensCash.ts`, inscrite dans `index.ts`,
  ajoute les champs et protège répartition, montant total et absence d'une
  collecte électronique ultérieure. Elle ne remplace aucun trigger cash existant.
  Migration transactionnelle avec attentes bornées ; rollback interdit dès
  qu'une répartition est utilisée, pour ne pas effacer une preuve financière.
- **Vérifications :** 117 tests unitaires de régression réussis (réception cash,
  arrivée, gains/subventions/revenus, portefeuille, refus de recharge), plus
  16 tests financement/parrainage. Deux suites PostgreSQL isolées : 113 réussis,
  trois tests optionnels préexistants ignorés. Sept cas du service mixte testent
  débit concurrent unique, 58 jetons/580 FC + 3 920 FC cash, remise cash séparée,
  subvention non dupliquée, rollback en cas d'erreur, montants/acteur invalides,
  interverrouillage fournisseur et panne cache. Le helper
  `test/mixed-cash-commission-postgres.ts` vérifie les anciens triggers réels,
  le remboursement unique de commission et le rollback sûr de migration.
  TypeScript build sans émission et lint des six nouveaux fichiers réussis.
  Les neuf suites unitaires ont aussi été rejouées ensemble : 133 tests réussis.
  Pas de certification du lint global.
- **Livraison / limites :** migration/backend à livrer en test avant le mobile ;
  option mobile masquée sans `mixedCashSupported`. CDF et arrivée uniquement.
  Toute ancienne transaction fournisseur ou écriture de gain incompatible
  exige une réconciliation préalable. Pas de test téléphone ni paiement réel.
  Le détail du parcours, des fichiers mobiles et de la recette figure dans
  `zwanga/docs/PAIEMENT_MIXTE_JETONS_ESPECES.md` du dépôt mobile voisin.

## 22 octobre 2026 — Résilience du dispatch et banc de charge isolé

- **Allocation :** exclusion des départs sans coordonnées et des demandes immédiates
  sans prix avant pagination ; lots de 25 réservés atomiquement entre instances
  (`SKIP LOCKED`, bail de 10 s), trois traitements simultanés maximum par instance.
  Une erreur n'interrompt plus le reste du lot. Libération du bail uniquement par
  son propriétaire. Une seconde lecture après verrouillage de la présence évite
  d'insérer une invitation sur un conducteur réservé depuis le snapshot SQL.
  La sélection matérialise aussi la version MVCC de la présence pour ignorer
  immédiatement une réservation concurrente : comparaison `xmin` dans la même
  instruction uniquement, jamais stockée ni utilisée comme version métier.
  Le plan SQL à 1 000 conducteurs a également révélé des balayages répétés des
  véhicules : ajout des index partiels propriétaire/type/véhicule actif et
  conducteur/demandes déjà attribuées, puis séparation des exclusions
  « déjà sollicité » et « invitation en attente ».
- **Temps réel :** les acceptations classiques/partagées et éditions transportent
  maintenant leur identifiant dans les événements TypeORM. Une file PostgreSQL
  distincte (`ride_realtime_deliveries`) délivre les invitations sur le socket
  existant sans attendre FCM/Expo ; reprise d'un traitement interrompu après 5 s,
  réexamen de l'éligibilité et respect de l'échéance sonore originale de 30 s.
  Le transport reste « au moins une fois » : les clients dédupliquent par eventId.
  Le bail push reste à 120 s : raccourcir ce bail pendant un envoi SDK non annulable
  pourrait provoquer des doublons. Le canal temps réel ne dépend plus de ce bail.
- **Pause de proximité :** un succès FCM/Expo ne prouve plus une réception.
  Les refus explicites continuent de compter. Une absence de réponse ne compte
  qu'après un accusé de l'application et au moins 10 s disponibles pour répondre.
  Les anciennes versions sans accusé restent fonctionnelles, sans pénalité pour
  une simple absence. Les pauses déjà enregistrées ne sont pas réécrites.
- **Contrat mobile additif :** après réception effective, appeler
  `POST /api/v1/driver-dispatch/notifications/:id/received`, authentifié en conducteur,
  sans corps. `id` = `notificationId` du push ou `eventId` du socket. Réponse
  `{ received: boolean }`, idempotente, limitée au destinataire et à une invitation
  encore valable. Ne pas appeler depuis un reçu fournisseur. Aucun changement
  mobile effectué ici ; le secours socket bénéficie aux clients écoutant `ride_alert`.
- **Migration :** `1780000088000-DispatchDeliveryResilience`, additive et réversible,
  ajoute les reçus, les baux et les index. Elle doit précéder l'exécution du nouveau
  backend. Le rollback retire seulement ces structures techniques ; coordonner
  le retour de code avant de retirer le schéma. Aucun Terraform/CI/CD modifié.
- **Mesure reproductible :** `npm run test:load:dispatch` (ou `-- --quick`).
  `LOAD_TEST_PG_BIN` désigne uniquement les exécutables PostgreSQL avec PostGIS.
  Base neuve sur boucle locale, environnement nettoyé, aucun `.env` chargé,
  connexions externes interdites, transports simulés. Rapport JSON horodaté dans
  `tmp/dispatch-load-*/report.json`, nettoyage automatique de la base jetable.
  Le test porte sur les vrais services/SQL et non sur HTTP, FCM/APNs, Redis réseau,
  AWS ou un basculement multi-hôte. Les résultats ne sont pas une capacité de production.
  Les trois instances simulées partagent un processus Node et un pool de huit
  connexions. Les cycles de 5 s sont alignés comme le cron, avec un premier cycle
  immédiat (jusqu'à 5 s d'attente initiale supplémentaires en conditions réelles).
  La fixture inclut l'index KYC de la migration 52, sans ses triggers financiers.
  `-- --diagnose` produit le plan `EXPLAIN ANALYZE` sur la base jetable seulement.
- **Non-régression locale :** compilation TypeScript sans émission réussie.
  Suite générale : 2 611 tests réussis, 423 conditionnels ignorés, un timeout
  Store Management ; les 29 tests de cette suite passent à la relance isolée.
  Après le dernier correctif de concurrence : **94/94 tests PostgreSQL/PostGIS**
  et **66/66 tests unitaires ciblés** réussis. Le test de concurrence bloque
  volontairement une sélection pendant qu'une autre transaction réserve le
  conducteur, puis vérifie que le suivant est choisi en une seule sélection.
  Le passage PostgreSQL utilise `--testTimeout=15000` : certains nettoyages de
  fixtures dépassaient 5 s sur ce PC chargé. Les budgets des services et du banc
  de charge ne sont pas augmentés. Migration aller/retour et reçus sont vérifiés.
- **Charge finale (22/10, 19:08 UTC) :** 1 000 conducteurs fictifs, PostgreSQL 18,
  pool de 8 connexions ; rapport local
  `tmp/dispatch-load-2026-10-22T19-08-15-906Z/report.json`.

  | Scénario | Résultat local |
  | --- | --- |
  | 200 allocations en rafale, un worker simulé | 6,28 s ; 31,87 allocations/s |
  | 200 allocations, trois instances simulées dans le même processus | 3,71 s ; 53,94 allocations/s |
  | 100 demandes, cadence de 5 s | Première offre P95 : 15,45 s ; quatre cycles |
  | 300 positions GPS, concurrence 30 | 240,45 opérations/s ; P95 : 169,65 ms |
  | 20 refus, concurrence 5 | 20 successeurs réservés ; P95 : 108,44 ms |
  | Reprise de 50 invitations avec capacité push occupée | 171,35 ms ; aucun doublon observé |
  | 500 alertes, cadence de 2 s | 8,50 s ; 500 émissions simulées, aucun doublon |

  Tous les contrôles passent, aucun avertissement/erreur de service enregistré,
  aucune connexion externe tentée ; base jetable arrêtée et nettoyée.
  Le rollback SQL ne laisse ni offre ni outbox orpheline ; douze acceptations
  simultanées ne créent qu'une attribution. Une première rafale de refus avait
  révélé un passage différé au successeur : le contrôle MVCC et sa reproduction
  PostgreSQL corrigent ce cas dans la mesure finale.
  Le cron reste une limite de latence sous rafale : cette mesure ne garantit ni
  un premier appel instantané pour 100 demandes ni la livraison réelle au téléphone.
  Résultats ponctuels sur PC partagé, sans estimation de capacité AWS/haute disponibilité.

## 22 octobre 2026 — Recharge de complément : conserver les états en attente

- **Problème constaté :** le parcours mobile jetons + complément Mobile Money
  affiche parfois une vérification indisponible. Le contrôle local de preuve
  FlexPay exigeait un justificatif complet de crédit sur une réponse encore
  non finale, y compris corrélée par sa référence au numéro de commande interrogé.
  L'absence de certains champs produisait alors un rejet HTTP 400. Le défaut est
  établi par le code et les tests, sans logs du paiement réel signalé.
- **Solution appliquée :** `src/payments/wallet-topup-check-evidence.ts` reçoit
  explicitement l'issue calculée dans `payments.service.ts`. Les réponses en
  attente sont soumises aux contrôles de corrélation, mais pas aux exigences de
  preuve d'un crédit réussi. Elles conservent l'état non final et le numéro de
  commande. Le contrôle des montants/devises fournis, le refus des incohérences,
  les preuves complètes de réussite et l'idempotence du portefeuille restent
  inchangés. Aucun assouplissement du crédit des jetons ou nouveau code de statut
  prestataire interprété comme une réussite.
- **Tests / résultats :** `wallet-topup-decline.spec.ts` couvre les états non
  finaux corrélés sans preuve complète, les incohérences toujours refusées et la
  réponse portefeuille sans crédit ni écriture ledger. 164 tests réussis dans
  9 suites ciblées paiements/portefeuille/reçus cash/avant-arrivée. Compilation
  TypeScript de production sans émission et `git diff --check` réussis. Le lint
  du helper est vert ; les 119 erreurs du service et les 8 erreurs de sa fixture
  sont déjà présentes dans HEAD, aucun diagnostic supplémentaire après correctif.
- **Limites :** tests unitaires simulés, aucune base réelle ni API de paiement
  contactée. Aucun déploiement ou migration. La version backend doit être
  déployée pour corriger les réponses servies au mobile. Le paiement mixte
  jetons/espèces n'est pas ajouté : cash reste un choix pour tout le trajet.
  Les vraies erreurs de vérification restent bloquantes pour éviter un double
  paiement. Changements mobiles documentés dans leur journal technique.

## 22 octobre 2026 — Demandes entrantes : délais fixes et synchronisation

- **Problème :** la reprise d'une notification pouvait prolonger son délai ; les
  invitations n'utilisaient pas le socket existant et Firebase n'avait pas de
  contrat APNs interactif pour un token iOS natif.
- **Solution :** suppression de `notifications/recover-driver-offer.ts` et de son
  appel ; échéance sonore ancrée à la création. `dispatch.service.ts` durcit la
  lecture de l'actionnabilité et signale la décision après commit. Ajout de
  `ride-alert-realtime.service.ts`, `ride-alert-changes.ts`, raccordement au gateway
  `/chat` et à `NotificationsModule`. L'annulation sauvegarde la demande déjà
  verrouillée pour permettre le signal de changement après transaction.
  Les signaux sont regroupés dans une file de 200 clés maximum et un worker,
  sans attendre une seconde connexion SQL depuis le callback de commit. Une
  invitation socket part après `SENT`, conservant la comptabilisation des refus
  et absences. Un prix absent n'est plus renvoyé comme zéro par la fiche dispatch.
  `ios-driver-push.ts`, capacité v5 et `notifications.service.ts` préparent le
  transport APNs via Firebase sans VoIP/Critical Alerts.
- **Conservé :** décisions transactionnelles/idempotentes, premier accepté gagnant,
  exclusion de l'auteur, pause de 24 h, demandes programmées/partagées, anciens
  transports Android et Expo. Les signaux Socket.io ne constituent pas des décisions.
- **Vérifié :** exécution finale : 55 tests de politique/dispatch PostgreSQL/PostGIS
  sur cluster local jetable, puis 81 tests de notifications (cinq suites) réussis ;
  compilation TypeScript production réussie. Le subscriber est vérifié après
  commit réel. Deux tentatives précédentes ont subi des délais de préparation locale
  dépassés ; l'exécution finale utilise `--testTimeout=20000`, sans modifier les
  délais métier, les assertions de concurrence ni les données de production.
- **Limites :** aucune migration nouvelle, aucun déploiement, aucune base de
  production touchée. Les migrations préexistantes du compteur de proximité restent
  nécessaires. Aucun envoi APNs/FCM réel ni essai physique. Suivi complet et résultats
  finaux dans [le journal des boucles mobile](../../zwanga/docs/DEMANDES_ENTRANTES_LOOPS_2026-10-22.md).

## 22 octobre 2026 — Pause de 24 heures après quatre demandes proches ignorées ou refusées

- **Problème / périmètre :** la proximité seule continuait à solliciter un
  conducteur ne répondant pas aux demandes. Règle limitée à `trip_request_nearby`
  et `driver_dispatch_offer`, jamais aux réservations publiées ou aux retours
  passagers. Quatre demandes distinctes, refus et absences cumulés, déclenchent
  une pause non extensible de 24 heures ; le compteur repart à zéro ensuite.
- **Solution appliquée :** nouvelle politique `src/notifications/nearby-request-cooldown.ts`,
  migration additive `1780000087000-NearbyRequestRingingCooldown.ts` enregistrée
  dans `src/database/migrations/index.ts`, deux tables avec contrainte unique
  conducteur/demande. Le guide PostgreSQL a guidé l'index partiel, les types de
  dates, les mises à jour groupées et les transactions courtes état → événements,
  sans réseau sous verrou. Le contrôle de livraison de `notifications.service.ts`
  et `dispatch/nearby-driver-policy.ts` filtrent les conducteurs en pause.
  Un cron minute traite des lots bornés et ne se chevauche pas dans une instance.
- **Refus :** `dispatch.controller.ts` / `dispatch.service.ts` exposent
  `PUT /driver-dispatch/nearby-requests/:id/decline`, authentifié, réservé aux
  conducteurs, UUID validé, limité en fréquence et dédupliqué. Il ne modifie pas
  la commande du passager. Les réponses dispatch existantes sont également
  reconnues avant tout nouvel envoi. Les anciens payloads avec `offerId` seul et
  les nouvelles tentatives d'envoi restent compatibles.
- **Précautions :** aucun changement de rayon, de présence ou de statut du
  conducteur. Notifications de proximité suspendues, demandes toujours
  consultables manuellement. Réservations, événements de trajet et réponses aux
  passagers inchangés. Un envoi `failed` ou `pending` ne pénalise pas le conducteur ;
  une absence suppose un envoi `sent`, une échéance dépassée, aucune réponse et
  une demande encore disponible. Fenêtre plafonnée à 60 secondes et aux échéances
  existantes. Les anciens événements ne prolongent pas la pause ni ne relancent
  immédiatement une nouvelle pause après expiration.
- **Vérifications :** suites nouvelles `nearby-request-cooldown.spec.ts` et
  `nearby-request-cooldown.postgres.spec.ts`, adaptation du mock de
  `driver-request-policy.spec.ts` et des migrations des fixtures dispatch/partage.
  54 tests ciblés réussis, dont 9 PostgreSQL 17 isolés, puis 119 tests unitaires
  complémentaires réussis. Le journal mobile associé détaille les contrôles et
  l'intégration des refus dans `zwanga/docs/CHANGEMENTS_TECHNIQUES.md` au 22 octobre.
  Les suites dispatch/partage PostgreSQL 18/PostGIS passent aussi : **75 tests**
  (dont les tests de politique purs), avec exclusion puis réintégration effective
  du conducteur en pause. TypeScript production sans émission et ESLint des
  nouveaux fichiers de politique/migration validés ; le
  contrôle global incluant les anciennes fixtures conserve des erreurs de types
  hors périmètre et n'est pas présenté comme validé.
- **Limites / déploiement :** migration préparée mais jamais exécutée sur une
  base applicative ; aucun déploiement, envoi réel ou modification de configuration.
  Appliquer la migration avant le nouveau backend, puis distribuer le mobile.
  Aucun historique antérieur recompté. `sent` n'atteste pas une réception audible ;
  les erreurs de reçus Expo tardives ne défont pas le compteur et les push déjà
  en vol ne sont pas rappelés. Sans liaison mobile, un refus local reste constaté
  à l'échéance comme absence de réponse. Tests physiques iOS/Android et charge
  production non réalisés ; aucune promesse de disparition de crash ou de chauffe.

## 20 octobre 2026 — Correction UUID des confirmations de demande acceptée

- **Cause confirmée :** `ride-response-delivery.ts` comparait `trips.id` (UUID) à `trip_requests.tripId` (varchar), puis cette référence texte à un paramètre UUID. PostgreSQL refusait la requête avec `42883`, avant tout envoi du push `trip_request_accepted`, même pour une demande dont le trajet n'était pas encore créé. Les tests unitaires simulant la requête ne détectaient pas cette incompatibilité.
- **Correctif :** conversion explicite et protégée de la référence vers UUID pour la jointure ; comparaison du paramètre UUID avec `trips.id`. Le guide PostgreSQL a conduit à conserver la clé primaire non convertie, pour maintenir son index utilisable. Une ancienne référence mal formée ou pointant vers un trajet absent rend le message obsolète sans erreur SQL. Les contrôles du destinataire, du conducteur sélectionné, de l'état du trajet et de `selectedAt` restent actifs.
- **Reprise :** le worker existant peut reprendre les notifications encore actives dont la prise en charge a expiré (120 secondes), après vérification de l'état métier courant. Pas de remise en attente globale ni de replay des messages déjà envoyés. Aucune notification réelle déclenchée par les tests.
- **Validation :** trois nouveaux scénarios PostgreSQL ont d'abord reproduit l'erreur sur l'ancien code (sans trajet, trajet à venir, trajet en cours). Après correction : **46 tests PostgreSQL réels réussis**, **67 tests unitaires ciblés réussis**, compilation TypeScript sans émission validée. La suite PostgreSQL existante a été enrichie avec le vrai type varchar de la référence, les reprises, les décisions obsolètes, les références invalides, les réservations et l'absence de doublons ; aucun nouveau paramétrage CI/CD nécessaire.
- **Vérification locale en lecture seule :** la requête corrigée réussit également pour la notification signalée, dont l'état métier permet toujours la livraison. Son dernier échec enregistré est désormais « Aucun token push actif pour cet utilisateur » : la correction SQL ne remplace pas l'enregistrement du jeton de l'appareil par l'application. Aucun envoi ni réarmement manuel de cette notification n'a été exécuté pendant la vérification.
- **Périmètre :** modification locale du code et des tests uniquement, aucune migration supplémentaire pour ce correctif, aucun changement des données applicatives, de `.env`, Terraform, AWS ou GitHub. Ce résultat corrige le défaut identifié ; il ne constitue pas une validation de l'état actuel des migrations AWS ni une garantie générale de déploiement.

## 20 octobre 2026 — Passage immédiat au conducteur suivant après refus

- **Commandes immédiates :** `DriverDispatchService` propose désormais une demande à un seul conducteur éligible à la fois, par distance croissante dans le rayon existant de 5 km. Le refus et l'invitation du suivant (avec sa notification persistante) sont enregistrés dans la même transaction, sans attendre le cron global ni son lot de 25 demandes. Chaque conducteur n'est sollicité qu'une fois pour une même demande.
- **Fin du délai :** le délai de réponse reste configurable par `DRIVER_DISPATCH_RESPONSE_SECONDS` (30 secondes par défaut). Le cycle existant, toutes les 5 secondes, poursuit la recherche après expiration ; sous charge, plusieurs cycles peuvent être nécessaires. La recherche s'arrête après acceptation, annulation ou expiration de la demande. Sans candidat, la demande reste ouverte et peut trouver un nouveau conducteur disponible à un cycle ultérieur.
- **Fiabilité :** le guide PostgreSQL a orienté la transaction courte et l'ordre de verrouillage demande → offre → présence. Les refus répétés ne sautent pas de conducteur, deux workers ne créent pas deux propositions pour la même demande et les appels push restent hors transaction. Un ancien push ne peut plus réactiver une offre expirée ; la prolongation bornée d'une offre encore valide en attente d'envoi est conservée.
- **Compatibilité :** mêmes routes, DTO, réponses et protocole de sonnerie mobile. L'application appelle déjà `PUT /driver-dispatch/offers/:id/respond` avec `decision: decline`. Les invitations déjà émises par l'ancien broadcast restent valides jusqu'à leur réponse/expiration, sans nouvelle diffusion ajoutée en parallèle. Les alertes de demandes programmées et de partage d'un trajet en cours restent inchangées, avec consentement du passager pour le partage.
- **Livraison :** déclenchement de la voie push urgente après commit ; la réception et la sonnerie physique dépendent toujours du transport push, des permissions et du téléphone. Pas de promesse de sonnerie instantanée si le téléphone est hors ligne. Le passage séquentiel est effectif une fois toutes les instances de l'ancien backend remplacées.
- **Vérifications :** 53 tests réussis dans `dispatch-postgres.spec.ts` sur PostgreSQL/PostGIS local jetable, dont chaîne de refus, première acceptation, concurrence, délai dépassé, anciens pushes, compatibilité broadcast et plus de 50 candidats. Compilation TypeScript validée. Aucun appel push réel ni test sur téléphone.
- **Non-régression générale :** première exécution : 2 505 réussites, 361 tests d'intégration non activés et quatre échecs dans `trip-request-price.spec.ts`. Ces quatre échecs provenaient du simulateur de base qui ne fournissait pas `manager.transaction`, déjà utilisé par l'acceptation avec notification persistante. Seul le simulateur de ce test a été adapté, avec assertions supplémentaires sur la transaction et la notification, sans modification du code métier de prix. Relance de ce fichier et de `dispatch-handoff.spec.ts` : 21 tests réussis.
- **Relance finale ciblée :** `npm test -- --runInBand --testPathPatterns 'trip-requests|notifications|driver-action'` : 435 tests réussis dans 31 suites, 95 tests PostgreSQL non activés dans cette commande (la suite dispatch a été exécutée séparément ci-dessus). Pas de seconde exécution intégrale après la correction du seul simulateur de prix.
- **Périmètre local :** aucune nouvelle migration requise pour ce changement ; réutilisation du schéma et des index de dispatch existants. Aucun changement AWS, Terraform, CI/CD, `.env` réel ou publication GitHub.

## 20 octobre 2026 — Correctifs de fiabilité financière, sans Terraform

- **Périmètre :** achats Pro en jetons atomiques, protection des succès FlexPay contre les réponses tardives, reprise durable des règlements FlexPay/PawaPay, récupération des réservations de parrainage jamais envoyées, contrôle des callbacks périmés, assiette finale des commissions et allègement des GET de parrainage.
- **Base :** migration `1780000083000-FinancialRecovery`, nouvelle file versionnée pour compatibilité avec les anciens workers, garde SQL contre l'envoi après libération, index ciblés. Le guide PostgreSQL a conduit à garder les transactions courtes, les verrous dans l'ordre utilisateur → retrait → paiement, et les appels prestataires hors transaction.
- **Non-régression :** mêmes endpoints et contrats mobiles, montants/historiques conservés. Pas de libération d'un paiement prestataire incertain, pas de replay global. Les anciens historiques non paginés restent un risque de volume documenté jusqu'à migration des clients.
- **Exploitation :** appliquer les migrations avant le backend ; `/health` contrôle la présence du nouveau schéma. Aucune modification Terraform, CI/CD, AWS, secrets ni publication GitHub. Procédure et limites dans le [journal financier](finance/CHANGELOG.md).

## 20 octobre 2026 — Parrainage abonnement à 1 % uniquement

- **Demande :** réduire le pourcentage du parrain sur un abonnement éligible de 5 % à 1 %, sans modifier les autres règles financières.
- **Appliqué :** `src/referrals/referrals.service.ts` utilise 1 % par défaut et plafonne également les anciennes variables à 1 %. `.env.example`, le guide du parrainage et son exemple chiffré sont alignés ; le résumé API utilise le même calcul. Les variables réelles et l'application mobile ne sont pas modifiées.
- **Préservé :** récompenses historiques non recalculées, déduplication des callbacks, exclusions des abonnements gratuits/en jetons, absence de bonus au rattachement, 1 % trajet et 5 % commission plateforme. Aucun changement de schéma ni migration supplémentaire.
- **Vérifications :** tests des configurations anciennes/invalides/absentes, prestataires FlexPay/PawaPay et récompenses historiques dans `referrals.service.spec.ts` ; résultats dans le [journal financier](finance/CHANGELOG.md). Aucun appel prestataire réel, aucune modification AWS, Terraform, CI/CD ou GitHub.

## 20 octobre 2026 — Plus de bonus au rattachement d'un filleul

- **Demande :** le parrain gagne uniquement un pourcentage des abonnements et trajets éligibles du filleul, plus de crédit à l'inscription ou au rattachement.
- **Appliqué :** `referrals.service.ts` supprime `creditAttributionBonus` et sa configuration ; réponse compatible `attributionBonusTokens: 0`. Les inscriptions par code/lien, le rattachement authentifié et l'action admin partagent ce chemin sans crédit. Le push de nouveau filleul n'annonce aucun gain immédiat. `.env.example` marque la variable obsolète ; `.env` réel inchangé.
- **Audit préservé :** migration additive `1780000082000-ReferralAttributionAudit`, entité `ReferralProfile` et documentation Swagger admin. L'identifiant et le motif admin, auparavant dans le bonus financier, sont désormais enregistrés dans la transaction du premier rattachement et ne sont pas sélectionnés par défaut. Répétitions et retours arrière ne peuvent pas écraser une trace. Aucun ancien solde ni journal modifié.
- **Conservé :** 5 % abonnement, 1 % trajet terminé/payé, exclusions des paiements gratuits/Pro en jetons, retenue sept jours, fenêtre douze mois, taux 10 FC et minimum de retrait 1 000 jetons disponibles. Le bonus de bienvenue 500 reste indépendant.
- **Mobile :** texte explicatif dans `app/referrals.tsx`, assertion de rendu dans `tests/referralScreenPerformance.test.js`, [journal mobile](../../zwanga/docs/CHANGEMENTS_TECHNIQUES.md). Le contrôle financier reste serveur.
- **Vérifications :** 29 tests PostgreSQL réels et 77 tests mobiles ciblés réussis ; détails finaux backend/TypeScript dans le [journal financier](finance/CHANGELOG.md). Prestataires simulés, pas de test sur téléphone.
- **Activation :** appliquer la migration 82 via la tâche existante avant le nouveau backend, puis remplacer toutes les instances qui attribuaient encore cinq jetons. Rien n'est déployé ici ; CI/CD, Terraform, AWS et GitHub inchangés.

## 20 octobre 2026 — Jeton à 10 FC, bienvenue à 500 et retraits du parrainage disponible

- **Périmètre et décisions :** nouveau taux de 10 FC pour tous les jetons, futurs bonus de 500 jetons pour maintenir les 5 000 FC, retrait dès 1 000 jetons disponibles. Réseau du tableur abandonné sur instruction explicite ; système de parrainage existant conservé.
- **Backend :** `wallet/token-value.policy.ts` devient la référence à 10, utilisée par les conversions existantes. `referral-withdrawal-balance.ts` vérifie le minimum, les décimales et le disponible puis réserve en centièmes sous le verrou existant ; aucun jeton en attente, réservé ou promotionnel ne finance le retrait. `referrals.service.ts` exclut explicitement les abonnements Pro en jetons des récompenses de parrainage, même avec un callback prestataire incohérent.
- **Base :** migrations `1780000080000-TokenValue10Cdf` et `1780000081000-WelcomeBonus500Tokens` enregistrées, transactions et délais bornés selon le guide PostgreSQL. Nouveau défaut des réservations et future attribution de bienvenue uniquement ; anciens nombres de jetons, bonus 50/200, historiques et opérations engagées conservés. Pas de distribution dans la migration. Retour arrière de 81 refusé : correction en avant nécessaire.
- **Mobile :** messages de refus, contrôle du disponible actualisé et double clic, lecture du taux serveur pour les recharges et du taux de réservation pour les paiements. Détails et vérifications dans le [journal mobile](../../zwanga/docs/CHANGEMENTS_TECHNIQUES.md).
- **Validation :** 634 tests backend ciblés, puis 2 426 tests réussis dans la suite générale (337 tests d'intégration non activés par défaut). 25 tests PostgreSQL financiers exécutés séparément sur clusters locaux jetables et 203 tests mobiles ciblés réussis ; TypeScript backend et mobile validés. Prestataires simulés ; aucun test Mobile Money réel ni essai sur téléphone.
- **Déploiement non réalisé :** aucun AWS, CI/CD, Terraform, `.env` réel ou GitHub modifié. Les deux migrations et une livraison backend sont nécessaires ; le nouvel affichage exige aussi une livraison mobile. Coordonnez la bascule : les anciennes instances calculent à 25, les nouvelles à 10, et le bonus SQL passe à 500 dès sa migration. [Règles et procédure financière](finance/purchased-token-withdrawals.md).

## 20 octobre 2026 — Prix par place dans les notifications natives conducteur

- **Problème :** les cartes Android Notifee disposaient de la destination,
  mais le prix manquait dans les métadonnées des réservations et commandes
  programmées. Le mobile ne doit pas effectuer une lecture réseau additionnelle
  en veille pour le deviner.
- **Solution préparée :** `src/notifications/ride-speech-data.ts` transporte
  facultativement `ridePricePerSeat` et `ridePriceKind` (`fare` ou `budget`),
  uniquement pour un nombre décimal valide, non négatif et borné. Un tarif
  absent reste absent, un vrai zéro reste représentable.
  `transactional-notifications.subscriber.ts` fournit le tarif publié par place ;
  `dispatch.service.ts`, `scheduled-request-alert.ts` et `shared-trip-alert.ts`
  fournissent le budget demandé par place. Les champs restent des chaînes
  compatibles FCM. Aucun contenu privé supplémentaire autre que ce tarif.
- **Conservé :** ciblage, SQL et transactions existants, consentement de partage,
  délais, destinataires, contrôles d’accès et endpoints de décision inchangés.
  Les travaux de partage en cours ne sont pas remplacés. Pas de migration ni de
  lecture supplémentaire par conducteur.
- **Vérifications :** 40 tests réussis dans quatre suites Jest : formateur
  `ride-speech-data`, subscriber transactionnel, `scheduled-request-alert` et
  `dispatch-speech`. Les assertions vérifient les vrais champs des producteurs,
  les montants absents/invalides et le zéro explicite, sans base réelle.
  L’intégration mobile est documentée dans le
  [journal mobile](../../zwanga/docs/CHANGEMENTS_TECHNIQUES.md), entrée du même
  jour « Actions Notifee et fiche de notification avec tarif et destination ».
- **Limites :** changements locaux uniquement, aucun déploiement, accès à la
  base ou envoi réel FCM/APNs. Les anciens clients ignorent les champs facultatifs.
  Les cartes déjà envoyées ne sont pas réécrites.

## 20 octobre 2026 — Partager un trajet en cours avec accord du nouveau passager

Le dispatch des courses indépendantes continue d’exclure les conducteurs
occupés. Un circuit distinct les avertit désormais d’une commande compatible
avec leurs places libres, puis exige la proposition du conducteur et l’accord
explicite du passager avant de créer sa réservation.

- **Éligibilité :** trajet `ongoing`, véhicule actif du type demandé, places déjà
  déclarées libres, conducteur actif avec dernier KYC approuvé, prise en charge
  dans un rayon de 5 km et créneau commençant dans les dix prochaines minutes
  au plus, non dépassé. La position du trajet en cours est prioritaire ; la
  dernière position de découverte sert de repli, sans limite d’ancienneté.
  Le refus explicite des notifications de proximité est conservé.
- **Prix :** tarif par place du trajet existant, au plus égal au budget du
  demandeur ; mode de paiement demandé accepté par le trajet. Les remises,
  paiements, commissions et points suivent le service de réservation existant.
  Aucune augmentation automatique du nombre de places déclarées et aucune
  facturation au moment de la proposition. Le conducteur vérifie les adresses
  et le détour avant de proposer : pas de calcul automatique de compatibilité
  d’itinéraire ni de garantie de temps de détour.
- **Consentement :** `DriverOffer.existingTripId` désigne le trajet partagé ;
  `sharedTripConsentAt` et `sharedBookingId` conservent la preuve et la
  réservation. L’ancien endpoint `accept-offer` refuse une telle offre. Seul
  `POST /trip-requests/:id/shared-offers/:offerId/accept` avec `consent: true`,
  appelé par le propriétaire de la commande, l’accepte.
  La conversion implicite globale des DTO est neutralisée pour ce champ :
  les chaînes `"true"` et `"false"` ne constituent pas un consentement.
- **Atomicité :** verrou de commande puis verrou de trajet, revalidation du
  véhicule, du KYC, du prix et des places. Réservation acceptée, consommation
  des places, affectation et notifications sont persistées ensemble. Les
  autres offres/invitations perdent leur validité ; une répétition retourne
  la réservation déjà enregistrée. Un refus conserve la commande ouverte,
  y compris la recherche immédiate de conducteurs indépendants.
- **API complémentaire :** `GET /trip-requests/:id/shared-offers/context`,
  `POST /trip-requests/:id/shared-offers` avec `tripId`, et
  `POST /trip-requests/:id/shared-offers/:offerId/decline`. Les offres restent
  consultables via la liste existante et les nouveaux endpoints sont Swagger.
- **Annulation :** la réservation ajoutée peut être annulée avant embarquement
  via la commande. La fermeture d’un trajet privé vérifie sous verrou qu’aucune
  autre réservation active ne reste, pour protéger les autres passagers.
  La libération du conducteur par le passager de la commande d’origine garde
  également le trajet ouvert si d’autres passagers y sont encore inscrits.
  L’annulation d’une commande non affectée est sérialisée avec son acceptation.
- **Fichiers :** `src/trip-requests/shared-trip-*`,
  `dispatch/shared-trip-alert.ts`, `bookings/bookable-trip-transaction.ts`,
  `bookings/private-trip-cancellation.ts`, services de commandes/réservations,
  entité `DriverOffer` et migration `SharedTripOffers1780000079000`.
- **Mise en service ultérieure :** appliquer les migrations du backend avant
  d’exécuter le nouveau code, puis distribuer le mobile compatible pour proposer
  et accepter le partage. Aucun nouveau secret ou variable d’environnement :
  les alertes utilisent l’activation existante du dispatch. Le rollback de la
  migration est possible avant usage ; après consentement enregistré, il refuse
  de supprimer silencieusement ces preuves. Rien n’est déployé sur AWS et le
  CI/CD reste inchangé.

Les tests `shared-trip-policy.spec.ts` et `shared-trip-postgres.spec.ts` couvrent
notamment les limites, refus, changement d’état, concurrence sur la dernière
place, double acceptation, retour arrière transactionnel et conservation du
trajet des autres passagers. Les tests PostgreSQL utilisent un cluster jetable
avec données fictives. La réception réelle FCM/APNs et le parcours embarqué
Android/iOS restent à valider sur appareils.

Vérifications locales : suite générale de 210 suites et 2 384 tests réussis,
328 tests ignorés dans ce lancement selon leurs prérequis ; 92 tests ciblés
avec PostgreSQL/PostGIS puis 21 tests de partage PostgreSQL après ajout des
derniers scénarios ; dernière vérification ciblée de 165 tests backend réussis ;
24 tests JavaScript mobiles réussis. Les compilations
applicatives se vérifient avec `tsc -p tsconfig.build.json --noEmit` côté backend
et `tsc --noEmit` côté mobile : les deux passent. Aucun test ne lance un paiement
ou un push réel.

## 20 octobre 2026 — Exclure l’auteur des alertes de sa propre commande

- **Périmètre et constat :** un conducteur peut être passager lorsqu’il commande.
  Des tests terrain signalent une sonnerie sur son propre appareil. Les trois
  sélections locales de destinataires excluaient déjà l’auteur, mais les
  messages ne portaient pas toujours son identifiant et la livraison ne
  contrôlait pas cette exclusion. La cause du push réellement reçu n’a pas été
  reproduite ni attribuée à un serveur déployé ; les correctifs renforcent les
  contrôles aux frontières où ils manquaient.
- **Production des messages :** ajout de `passengerId` dans
  `src/trip-requests/dispatch/scheduled-request-alert.ts`, `dispatch.service.ts`
  et `src/trip-requests/trip-requests.service.ts`. Le rayon, le nombre de
  destinataires, les exclusions SQL existantes, les droits et la capacité de
  sonnerie restent inchangés.
- **Livraison et reprise :** `src/notifications/driver-request-owner.ts` réutilise
  l’auteur porté par les nouveaux messages ; pour les anciens, lecture
  paramétrée par l’identifiant de demande ou d’offre. Dans
  `notifications.service.ts`, une alerte conducteur sans auteur déterminable ou
  dont l’auteur est le destinataire est rendue inactive sans envoi. Une erreur
  de lecture reste un échec temporaire reprenable, avec diagnostic générique
  sans données personnelles. Les validations SQL existantes des alertes
  programmées et offres immédiates excluent l’auteur réel avant renvoi et
  enrichissent l’ancien message avec son identifiant. Aucun aller-retour
  supplémentaire par conducteur pour les messages nouvellement produits ;
  aucune migration, aucun index ajouté ni changement de données exécuté.
- **Compatibilité :** les notifications destinées au passager (acceptation,
  refus, offre d’un conducteur) restent autorisées pour un compte conducteur
  commandant comme passager. Un jeton push partagé par plusieurs comptes reste
  bloqué par le contrôle d’unicité préexistant. Le mobile reçoit l’auteur pour
  refuser aussi les alertes personnelles à la réception/restauration.
- **Tests :** `driver-request-policy.spec.ts` couvre les quatre types de demande,
  un auteur conducteur, les anciens messages sans auteur, une offre sans
  identifiant de demande, les erreurs transitoires, les commandes disparues et
  les réponses légitimes au passager. `scheduled-request-alert.spec.ts`,
  `dispatch-speech.spec.ts` et `driver-action-notifications.spec.ts` vérifient
  les exclusions, paramètres et métadonnées. Commande Jest `--runInBand
  --no-cache --silent --testPathPatterns 'notifications|scheduled-request-alert.spec|
  dispatch-speech.spec|trip-request-privacy.spec|trip-request-alert-routing.spec'` :
  **15 suites réussies, 226 tests réussis, 27 ignorés** dans la suite
  `transactional-notifications-postgres.spec.ts` non configurée. TypeScript
  `tsc --project tsconfig.build.json --noEmit --incremental false` réussi.
  Les transports et requêtes sont simulés : aucune mesure EXPLAIN, aucun essai
  FCM/APNs réel et aucune validation PostgreSQL de cette modification.
- **Précautions et limites :** modifications locales préexistantes préservées.
  Aucun déploiement, accès en écriture à une base, envoi de notification,
  changement de configuration ou de secrets. Déployer ce correctif serveur et
  le mobile avant la recette à deux comptes, premier plan/veille/relance :
  l’auteur ne sonne pas, les autres conducteurs reçoivent la demande, puis leur
  réponse notifie l’auteur en tant que passager. Aucune disparition de crash
  ou amélioration de consommation native annoncée.

## 19 octobre 2026 — Gestion des véhicules de la plateforme par l'admin

- **Demande et périmètre :** fournir au back-office une liste globale filtrable
  par type, puis la possibilité de consulter, modifier et désactiver un véhicule.
  Implémentation backend uniquement ; les routes propriétaire `/vehicles`
  et les filtres `/admin/users` ajoutés précédemment restent inchangés.
- **Endpoints (préfixe habituel `/api/v1`) :**
  - `GET /admin/vehicles?vehicleType=car&isActive=true&page=1&limit=25` :
    renvoie `{ vehicles, total, page, limit }`. `vehicleType` accepte `car`,
    `motorcycle_2_wheels`, `motorcycle_3_wheels`. Sans ce paramètre, tous les
    types sont inclus. Sans `isActive`, actifs et désactivés sont inclus ;
    `isActive=true` ou `false` filtre leur état. Pagination : 25 lignes par
    défaut, 200 maximum, pages entières positives. Filtres appliqués en base
    avant comptage/pagination ; tri `createdAt DESC, id DESC` stable à dates égales.
  - `GET /admin/vehicles/:vehicleId` : détail, y compris pour un véhicule inactif.
  - `PUT /admin/vehicles/:vehicleId` : modification partielle de `brand`, `model`,
    `color`, `type`, `licensePlate`, `photoUrl`, `isActive`. Corps vide refusé.
    Exemple : `{ "color": "Noir", "licensePlate": "1234AB01" }`. Les champs texte
    sont bornés et nettoyés ; les valeurs nulles/non conformes sont refusées.
    `isActive` attend un booléen JSON, jamais une chaîne `"false"`/`"true"`.
    `true` utilise la réactivation existante, sans contourner l'éligibilité du
    compte conducteur ; `false` applique les mêmes vérifications que ci-dessous.
  - `PUT /admin/vehicles/:vehicleId/deactivate` : aucune suppression physique ;
    renvoie `{ id, isActive: false, message }`. Une répétition sur un véhicule
    déjà inactif reste possible. L'identifiant doit être un UUID valide.
- **Réponses et accès :** chaque véhicule contient ses propriétés et un objet
  `owner` limité à l'identité/contact, rôle et état du propriétaire. Photos
  converties par le service d'URL existant, sans accès aux pièces KYC. Pas de
  mot de passe, jeton de session ou jeton push. Authentification JWT et rôles
  admin/super-admin requis, contrôle du compte administrateur actif également
  dans le service ; marketeurs, conducteurs et passagers refusés. Limites
  existantes de fréquence : 30 lectures/minute, 10 écritures/minute.
- **Règles conservées :** `AdminVehiclesService` récupère le propriétaire en
  base, jamais dans le corps reçu. Liste blanche de champs éditables : impossible
  de changer `ownerId`, `id` ou les dates. Les écritures délèguent à
  `VehiclesService.update/remove` : normalisation/unicité des plaques, capacité
  du type face aux trajets, invalidation des caches et règles d'activation
  conducteur existantes. Désactivation refusée avec HTTP 400 et le code
  `VEHICLE_HAS_ACTIVE_TRIPS` pour les trajets `ongoing`/`upcoming`, ou
  `VEHICLE_HAS_ACTIVE_RECURRING_TRIPS` pour un modèle récurrent actif non terminé.
  Les trajets terminés/annulés et l'historique sont conservés. Actions réussies
  journalisées avec l'admin, le véhicule et les noms des champs, sans leurs
  valeurs ; il ne s'agit pas d'une nouvelle table d'audit immuable.
- **Implémentation :** nouveaux `src/admin/admin-vehicles.controller.ts`,
  `admin-vehicles.service.ts`, `dto/admin-vehicles.dto.ts` ; branchement dans
  `admin.module.ts` avec le `VehiclesModule` existant. Lecture TypeORM avec
  jointure many-to-one et sélection bornée du propriétaire, sans requête en
  base par véhicule. Aucun changement de schéma, migration, `.env`, dépendance,
  Terraform, CI/CD ou environnement AWS.
- **Vérifications :** 141 tests admin/véhicules unitaires et HTTP réussis ;
  16 tests PostgreSQL 18/PostGIS isolés réussis (dont les six de non-régression
  du filtre utilisateurs). Nouveaux tests dans `admin-vehicles.spec.ts`,
  `admin-vehicles.http.spec.ts`, `admin-vehicles-postgres.spec.ts`. Validation
  des rôles et DTO via HTTP local, filtres/totaux/jointures, modifications
  persistées, unicité des plaques, capacité, refus de désactivation par les
  deux chemins, récurrence, historique et invalidation des caches. Compilation
  TypeScript `tsconfig.build.json --noEmit --incremental false` validée.
  PostgreSQL jetable arrêté et supprimé après les tests ; aucune base réelle,
  lecture de `.env` ni utilisation de S3/Redis. L'authentification des tests HTTP
  est synthétique ; les règles de rôle et les pipes Nest sont réels. Pas de
  simulation de publications concurrentes, test de charge ou validation du
  front admin. Le modèle de concurrence du service véhicule existant est inchangé.

## 19 octobre 2026 — Filtre admin par type de véhicule actif

- **Demande :** filtrer `GET /admin/users` et `GET /admin/users/export` sur
  le véhicule actif, avec un champ utilisable par le filtre défensif du front.
- **Contrat :** paramètre facultatif `vehicleType=car`,
  `vehicleType=motorcycle_2_wheels` ou `vehicleType=motorcycle_3_wheels`.
  Absence ou chaîne vide : aucun filtre supplémentaire. Toute autre valeur
  est refusée avec HTTP 400 avant une requête en base. Les paramètres existants
  `role`, `search`, `registeredFrom`, `registeredTo`, `page` et `limit` gardent
  leur sens ; l'export reste non paginé. Exemple :
  `/api/v1/admin/users?role=driver&vehicleType=motorcycle_2_wheels` ; mêmes
  filtres sur `/api/v1/admin/users/export`.
- **Sélection :** au moins un véhicule du propriétaire doit avoir
  `isActive=true` et le type demandé. Un ancien véhicule désactivé ne suffit
  pas. Le modèle autorisant plusieurs véhicules actifs, la sous-requête
  `EXISTS` construite avec TypeORM filtre avant pagination et comptage, sans
  dupliquer les utilisateurs. Les valeurs sont liées comme paramètres SQL.
- **Réponse :** chaque utilisateur de la liste expose `activeVehicleType`
  (une des trois valeurs ou `null` sans véhicule actif). Avec un filtre, le
  type actif correspondant est privilégié pour que le front ne rejette pas
  un utilisateur possédant plusieurs types de véhicules. Sans filtre, on
  retient le véhicule actif le plus récemment créé, puis l'UUID décroissant
  en cas d'égalité. Le détail utilisateur, qui partage ce sérialiseur,
  reçoit également ce champ. Les colonnes et le nom du fichier XLS ne changent
  pas ; seul son jeu d'utilisateurs est filtré.
- **Fichiers et précautions :** `src/admin/admin.controller.ts` expose et
  documente le paramètre Swagger ; `dto/admin-users.dto.ts` le valide ;
  `admin.service.ts` mutualise liste/export et enrichit le chargement groupé
  des véhicules existant, sans requête par utilisateur. Droits admin,
  limitations de fréquence, règles KYC/rôle et suppression des secrets dans
  les réponses conservés. Aucune migration, dépendance, variable d'environnement,
  modification Terraform/CI/CD, intervention ou déploiement AWS.
- **Vérification :** 75 tests du module admin réussis et six tests sur
  PostgreSQL 18 local jetable dans `admin-users-vehicle-postgres.spec.ts`.
  Couverture des trois types, véhicules désactivés, propriétaires multiples,
  champ retourné, pagination/total, export et combinaison rôle/KYC/recherche/
  dates. Test SQL activé avec `AUDIT_TEST_POSTGRES_BIN`, sans lecture de `.env`
  ni accès à une base applicative ; cluster arrêté et supprimé après les tests.
  Les noms synthétiques du test combiné sont ASCII pour rester indépendants
  de la locale C de ce cluster. TypeScript `tsconfig.build.json --noEmit
  --incremental false` validé. Pas de test de charge ni mesure en production.

## 19 octobre 2026 — Détails des trajets pour les annonces vocales mobiles

- **Problème / demande :** les alertes conducteurs n'exposaient pas de description
  structurée utilisable par une annonce vocale courte. La nouvelle annonce doit
  être lue uniquement au premier plan ; en arrière-plan, le mobile conserve le
  vocal réservé au trajet en cours et la sonnerie des nouvelles alertes.
- **Solution appliquée :** `src/notifications/ride-speech-data.ts` produit
  `rideSpeechVersion`, `rideDeparture`, `rideArrival`, `rideSeats` et
  `rideDepartureAt`, tous scalaires, optionnels et bornés. Pas de nom, téléphone,
  coordonnées ou message libre ajouté à ces métadonnées. Le subscriber
  `transactional-notifications.subscriber.ts` utilise les points de réservation
  du passager, avec repli sur le trajet. Les producteurs
  `src/trip-requests/dispatch/dispatch.service.ts` et `scheduled-request-alert.ts`
  fournissent les points, places et date prévus pour les commandes immédiates
  et programmées. Aucun appel à un service distant de synthèse vocale.
  `src/notifications/notifications.service.ts` inclut aussi la limite `ringUntil`
  dans les commandes programmées APNs/FCM v2 (déjà présente en FCM v3) pour
  permettre une reprise au premier plan seulement pendant la fenêtre fraîche.
  La durée de sonnerie et l'expiration métier ne sont pas prolongées.
- **Conservé :** mêmes transactions, contrôles d'accès, rayon/destinataires,
  délais d'offre, événements dédupliqués, compatibilité anciens clients et
  transports FCM/APNs ; champs supplémentaires ignorables par un ancien mobile.
  Pas de requête supplémentaire, changement de SQL, schéma ou migration.
- **Tests :** 141 tests passent dans `ride-speech-data.spec.ts`,
  `transactional-notifications.subscriber.spec.ts`, `scheduled-request-alert.spec.ts`,
  `dispatch-speech.spec.ts`, `driver-action-notifications.spec.ts`,
  `passenger-ride-sound.spec.ts`, `bookings.service.spec.ts`. Vérifications des
  descriptions, des replis, des valeurs invalides, de tous les producteurs et
  de la conservation des champs dans les transports FCM/APNs. TypeScript
  `tsconfig.build.json --noEmit` réussi. Tests synthétiques, sans base réelle.
- **Limites :** aucun déploiement AWS, notification réelle ou validation sonore
  sur téléphone. Le comportement de lecture appartient au mobile et doit être
  livré/testé avec lui ; détails et recette dans le
  [journal mobile](../../zwanga/docs/CHANGEMENTS_TECHNIQUES.md).

## 19 octobre 2026 — Sonnerie des réponses de réservation côté passager

- **Constat :** seule l’acceptation d’une commande (`trip_request_accepted`)
  demandait le son embarqué côté passager. Les réponses aux réservations publiées
  utilisaient `booking_response` ou un payload sans type, donc un son ordinaire.
- **Solution appliquée :** `src/bookings/bookings.service.ts` fournit type,
  statut et rôle passager pour les acceptations/refus, y compris dans la file
  transactionnelle des invitations. `src/notifications/notifications.service.ts`
  ajoute le son `driver_ring` / `driver_ring.wav`, le destinataire passager et
  `ringUntil` aux réponses compatibles ; tag Android stable par réservation.
  Ces métadonnées permettent au mobile d’arrêter son lecteur lorsque le passager
  ouvre le trajet concerné, sans lui attribuer les boutons du conducteur.
- **Conservé :** validation du token de notification et de sa capacité, client
  ancien recevant toujours un push visible, expiration des offres conducteurs,
  transactions de réservation, rayon de diffusion et contrôles d’acceptation.
  Les statuts terminé/annulé ne deviennent pas des réponses sonores. Aucun
  changement de schéma, migration, SQL de sélection ou configuration AWS.
- **Vérification :** 101 tests Jest passent dans `passenger-ride-sound.spec.ts`,
  `driver-action-notifications.spec.ts`, `bookings.service.spec.ts`. Vérification
  TypeScript `tsconfig.build.json --noEmit` réussie. Tests synthétiques ; aucun
  push réel envoyé et aucune preuve de lecture audio sur téléphone physique.
- **Livraison :** correctif local à déployer avec le mobile décrit dans le
  [journal mobile](../../zwanga/docs/CHANGEMENTS_TECHNIQUES.md). Le son système
  reste borné à 29–30 s en arrière-plan ; le lecteur au premier plan relève du
  mobile. Aucun déploiement ou changement de données de production effectué.

## 18 octobre 2026 — Vérification du contrat Apple email / App Review

- **Périmètre :** nouvelle présentation du refus App Review du 12 octobre,
  avec `property email should not exist` à la fin de l’inscription Apple.
  Le correctif `RegistrationCompatibilityDto` est déjà présent : transformation
  de l’ancien champ `email` en `undefined` et héritage pour les DTO téléphone,
  Google et Apple. Les autres champs inconnus restent refusés et l’adresse Apple
  utilisée par le service provient du jeton vérifié, pas du corps client.
- **Vérification réelle de l’API AWS actuelle :** deux requêtes synthétiques à
  `/auth/apple/mobile`, avec jeton volontairement invalide : l’une contenant
  `email` obtient `401` sans erreur sur ce champ ; l’autre contenant un champ
  inconnu obtient `400` avec rejet explicite. Aucune authentification réussie,
  aucun compte créé, aucun jeton valide ou secret utilisé, aucune modification
  AWS/RDS. Cela ne prouve pas quelle API était appelée par l’ancien binaire.
- **Vérification locale :** `node node_modules/jest/bin/jest.js --runInBand
  --silent --runTestsByPath src/auth/registration-compatibility.spec.ts
  src/auth/apple-keys-resilience.spec.ts src/auth/driver-signup.spec.ts` :
  **58 tests réussis**. Contrôle de la suppression de `email` avant la logique
  applicative, du rejet des champs inconnus/privilégiés, de la provenance de
  l’adresse, de la vérification Apple et des inscriptions conducteur.
- **Corrections complémentaires mobiles :** adresse de secours encore Render
  remplacée par AWS, destination du profil de production EAS explicitée,
  possibilité de compléter le nom Apple absent dans le formulaire et suppression
  de `email` résiduel de l’inscription par téléphone. Voir le
  [journal mobile](../../zwanga/docs/CHANGEMENTS_TECHNIQUES.md#2026-10-18--connexion-apple--finalisation-du-profil-et-api-de-production).
  Le code fonctionnel serveur n’a pas été modifié par cette vérification.
- **Limites :** aucune preuve de connexion avec un véritable compte Apple sur
  iPhone/iPad, aucune nouvelle soumission ou promesse d’acceptation App Review.
  Les essais natifs du nouveau build, neuf et après mise à jour, restent requis.

## 18 octobre 2026 — Dernière position conducteur durable et analyse GPS mobile

- **Demande et périmètre :** accepter une localisation ancienne et utiliser la
  dernière position connue pour les demandes immédiates et programmées ; analyser
  les envois mobiles en arrière-plan. Modifications backend locales uniquement :
  aucun déploiement, aucune modification AWS, Terraform, CI/CD, `.env` ou mobile.
- **Implémentation :** `src/trip-requests/dispatch/dispatch.service.ts` ne refuse
  plus un GPS pour son ancienneté. Les dates invalides ou de plus de cinq secondes
  dans le futur restent refusées, avec le code explicite
  `DRIVER_POSITION_TIMESTAMP_INVALID`. Un envoi retardé ne remplace pas une position
  horodatée plus récemment. Une position peut être enregistrée pendant une prise
  en charge, mais le conducteur reste exclu des nouvelles propositions tant qu'il
  est occupé. La précision et les coordonnées restent validées par le DTO.
- **Sélection et acceptation :** `driver-location-policy.ts` centralise le critère
  de position utilisable, partagé par les demandes immédiates, programmées et le
  contrôle d'acceptation. Une position durable reste utilisable même si son ancien
  `expiresAt` est passé. Suppression du cron qui effaçait les positions âgées de
  plus d'un jour. Une seule position par conducteur est conservée, pas un historique.
  Les suppressions utilisateur/véhicule continuent d'appliquer leurs clés étrangères.
  Les réponses de statut conservent leurs anciens champs et ajoutent
  `locationPolicy: last_known`, `positionExpires` et les métadonnées de position.
  `positionFreshSeconds` et `expiresAt` restent des informations de compatibilité,
  pas un délai d'exclusion pour les positions durables.
- **Migration additive :** `1780000076000-RetainDriverLastLocation.ts`, enregistrée
  dans `src/database/migrations/index.ts`, ajoute `discoveryEnabled` nullable.
  `true` autorise la sélection sans limite d'âge ; `false` mémorise une
  désactivation explicite par l'API de présence ; `NULL` conserve la règle des
  anciennes lignes. Pas de backfill ni réécriture des coordonnées. Les anciens
  `expiresAt` ne permettent pas de distinguer une expiration d'un arrêt volontaire :
  une ligne historique expirée attend donc une nouvelle remontée GPS acceptée pour
  devenir durable. Cette remontée peut elle-même être ancienne, mais ne doit pas
  remplacer un point plus récent. Les positions déjà purgées ne sont pas recréées.
  Un heartbeat retardé ou un nouveau GPS ne réactive pas un `false` explicite ; une
  nouvelle activation volontaire via l'API de présence est nécessaire.
- **Garanties conservées :** rayon 5 km basé sur le point connu, KYC approuvé,
  compte conducteur actif, jeton push, véhicule/type/places compatibles, exclusions
  des engagements en cours, diffusion par lots de 50 et déduplication. La durée
  de validité des invitations et alertes push est inchangée : seule la localisation
  cesse d'expirer. Le rappel GPS après six heures reste informatif, avec un texte
  adapté ; il n'est plus créé pour une présence explicitement désactivée.
  Les règles PostgreSQL ont conduit à garder la migration additive, les transactions
  courtes et l'index spatial existant, sans index booléen ni appel réseau sous verrou.

### Analyse de l'application mobile actuelle, sans modification

Les sources examinées sont dans le dépôt voisin `zwanga`, pas nécessairement le
binaire actuellement distribué sur les stores.

1. `components/DriverPresenceCoordinator.tsx` démarre le suivi quand un conducteur
   authentifié ouvre l'app et que le dispatch est actif. Il tente le service natif
   ou, à défaut, un relevé au premier plan toutes les 180 secondes. Si le service
   natif est déclaré démarré, le coordinateur ne force pas de premier relevé HTTP :
   il attend le prochain callback natif.
2. `services/nearbyDriverLocation.ts` utilise `expo-location` et une tâche
   `TaskManager` déclarée au niveau du module. Autorisation arrière-plan, GPS actif
   et compte correspondant sont requis. Profil équilibré, `timeInterval` et
   `deferredUpdatesInterval` à 180 000 ms, distance minimale nulle. Les callbacks
   peuvent envoyer en veille ; le démarrage du service exige l'app au premier plan.
3. Android utilise une notification de service persistante mais configure
   `killServiceOnDestroy: true` pour la proximité. iOS a le mode natif `location`
   et demande l'autorisation « Toujours ». Manifest Android et Info.plist déclarent
   les permissions nécessaires. Déclaration native ne signifie pas autorisation
   effectivement accordée sur le téléphone. Le système peut retarder les relevés ;
   une app terminée ne garantit pas la poursuite du suivi
   ([documentation Expo Location](https://docs.expo.dev/versions/latest/sdk/location/#background-location)).
4. **Restriction mobile encore présente :** `nearbyDriverLocationPolicy.ts` rejette
   avant envoi les points de plus de 30 secondes, de précision supérieure à 250 m,
   simulés, invalides ou datés de plus de cinq secondes dans le futur. Le callback
   ne conserve que le point le plus récent d'un lot. Le correctif serveur ne peut
   pas récupérer les points éliminés côté mobile. Une harmonisation de cette
   règle nécessite une modification mobile distincte, non réalisée ici.
5. `nearbyDriverPositionDelivery.ts` envoie latitude, longitude, précision et date
   par `PUT /driver-dispatch/position`, avec transport authentifié, renouvellement
   de session et délai HTTP de dix secondes. Un seul envoi à la fois ; aucune file
   persistante de GPS. Échec réseau/429 : attente croissante de 30 secondes à cinq
   minutes, puis nouvel essai sur un prochain point. 401/403/404 : arrêt du suivi
   natif jusqu'à une réconciliation ultérieure. Les erreurs GPS sont peu visibles.
6. Un trajet actif suspend cette tâche de proximité. Le suivi de trajet utilise
   une autre tâche et un autre endpoint, environ toutes les huit secondes, avec
   `killServiceOnDestroy: false` sur Android. Il n'alimente pas directement la
   présence de proximité : après un trajet, la dernière position de découverte
   peut rester celle d'avant le départ jusqu'à la reprise des relevés de proximité.
7. Le bouton mobile « Désactiver la localisation en veille » arrête la collecte
   native et mémorise le choix localement ; il n'appelle pas l'API de désactivation
   des propositions. Le premier plan peut encore fournir un GPS. Avec la nouvelle
   règle, arrêter cette collecte ne retire donc pas la dernière position déjà connue
   du serveur. Refuser les alertes et refuser la collecte en veille sont deux choix
   différents ; la désactivation explicite de présence backend reste respectée.

### Vérification et déploiement restant

- Compilation de production : `tsc --project tsconfig.build.json --noEmit
  --incremental false` réussie.
- Backend : **70 tests** dans les quatre suites dispatch ciblées, dont une base
  PostgreSQL 18/PostGIS jetable sur loopback ; **96 tests** supplémentaires de
  notifications et demandes de trajet. Cas couverts : position de 90 jours,
  sélection immédiate/programmée, acceptation, ordre des GPS, refus volontaire,
  conducteur occupé, transition legacy, migration aller/retour et concurrence.
- Mobile : **42 tests JavaScript existants** réussis (`nearbyDriverLocation`,
  `nearbyDriverDelivery`, `nearbyDriverPermission`, `driverAvailability`). Ces tests
  confirment les règles actuelles ; ce ne sont pas des essais natifs sur téléphone.
- Le premier essai PostgreSQL a été bloqué au démarrage par le sandbox ; la relance
  avec l'autorisation locale adaptée a réussi, avec arrêt/nettoyage du cluster jetable.
  Aucun accès à une base applicative ni envoi de push réel pendant ces tests.
- Avant mise en service : exécuter la migration enregistrée avec le mécanisme
  habituel **avant** de lancer le nouveau backend. Aucun nouveau paramètre AWS
  nécessaire. Vérifier ensuite un conducteur de test, une position reçue et une
  alerte réellement affichée sur Android/iOS. Ne pas interpréter ces tests locaux
  comme une preuve de correction des incidents de production précédents.
- Risque produit accepté : un conducteur ayant quitté la zone peut être sollicité
  selon son ancienne position. L'ancienneté du GPS ne bloque plus la sélection,
  mais ne constitue toujours pas une preuve de sa présence réelle ni de la
  disponibilité de son téléphone.

## 18 octobre 2026 — Diffusion à tous les conducteurs proches et push de secours

- **Périmètre et problème :** une nouvelle commande peut ne produire aucun push
  chez un conducteur. La demande est de notifier tous les conducteurs éligibles
  à 5 km, pour les départs immédiats comme programmés. Le backend possédait déjà
  une diffusion par lots de 50, continuée aux cycles suivants, mais les deux
  sélections exigeaient un enregistrement `driver_notification_clients` lié au
  jeton courant. Une inscription incomplète, un ancien client ou une rotation de
  jeton pouvait donc exclure le conducteur avant même la préparation d’un push.
  Le cas programmé exigeait même une capacité de sonnerie v2/v3. Ce défaut est
  établi dans le code ; son lien avec un essai utilisateur particulier n’a pas
  été prouvé par une trace de livraison.
- **Solution appliquée :** `dispatch/scheduled-request-alert.ts` et
  `dispatch/dispatch.service.ts` sélectionnent désormais les destinataires sans
  filtre de capacité sonore. Le générateur SQL devenu inutilisé est retiré de
  `dispatch/nearby-driver-policy.ts` (chemins sous `src/trip-requests/`). La
  capacité sert seulement à choisir le transport dans
  `src/notifications/notifications.service.ts` : Android v3 conserve le message
  de données traité par Notifee, les versions compatibles conservent leur son
  existant ; sans capacité suffisante, le serveur envoie un push visible avec
  titre/corps, priorité élevée et canal `zwanga_default` avec son standard. Ce
  secours utilise aussi un délai de livraison borné à l’échéance de l’alerte,
  au plus 30 secondes. Sur iOS, le push ordinaire reste visible quand la capacité
  manque et reçoit désormais cette même durée de validité bornée.
- **Comportements conservés :** rayon géographique de 5 km, position récente,
  conducteur actif avec KYC approuvé et jeton push, véhicule et places adaptés,
  exclusions des trajets/prises en charge en cours et du demandeur. La limite
  de 50 borne un lot, pas le nombre total de destinataires. Clés de déduplication,
  reprise des lots, outbox transactionnelle, contrôle du destinataire et de
  l’état de la commande avant livraison conservés. Pour l’immédiat, la première
  acceptation gagne et invalide les autres offres ; une commande programmée ne
  réserve pas les conducteurs. Aucun nouveau canal de sonnerie, consentement
  contourné, volume forcé, dépendance ou schéma ajouté. Les migrations de
  diffusion déjà présentes restent un prérequis du déploiement habituel.
- **Vérifications AWS en lecture seule :** service ECS actif/stable lors du
  contrôle, activation du dispatch confirmée, référence des identifiants FCM
  présente. Aucun secret d’authentification, token ou contenu utilisateur affiché
  ou copié ici. Sur 1 042 lignes du flux courant, dans une fenêtre maximale de
  six heures, aucun des marqueurs recherchés de création de commande/envoi push
  n’apparaissait. Cet échantillon ne démontre ni la réception d’un téléphone,
  ni un échec FCM, ni la cause de l’essai signalé. Aucune modification AWS/RDS,
  exécution de tâche distante, notification réelle ou migration n’a été lancée.
- **Tests :** `scheduled-request-alert.spec.ts`, `scheduled-request-delivery.spec.ts`
  et `driver-action-notifications.spec.ts` : **52 tests réussis**, avec transport
  ordinaire de secours pour capacités absentes/anciennes et durée de validité.
  `notifications.service.spec.ts`, `driver-request-policy.spec.ts` et
  `automatic-notification.spec.ts` : **47 tests réussis**, dont protection des
  passagers, propriété des jetons, erreurs transport et reprises. Compilation
  `tsc -p tsconfig.build.json --noEmit --incremental false` réussie. La suite
  PostgreSQL/PostGIS comporte deux nouveaux cas immédiat/programmé : cinq
  conducteurs de capacités différentes, absence d’inscription, jeton renouvelé,
  véhicule incompatible, position périmée/hors rayon et appels concurrents.
  **39 tests réussis sur PostgreSQL 18/PostGIS local jetable** (environ 43 s),
  dont diffusion à 52 conducteurs en plusieurs lots et première acceptation
  concurrente unique. Premier lancement dans le bac à sable : démarrage local
  de PostgreSQL impossible, avant tout test SQL. La relance autorisée a permis
  de vérifier le SQL réel ; les assertions de l’ancien cas excluant le client
  historique ont été adaptées au nouveau comportement et la capacité de places
  de la moto de test corrigée. Le cluster temporaire est arrêté et nettoyé par
  la suite ; aucune base applicative n’a été utilisée. `git diff --check` validé.
- **Précautions et limites :** le guide PostgreSQL a orienté la conservation de
  `ST_DWithin`, des lots bornés sans `OFFSET`, des transactions et verrous
  existants. Aucun gain de performance chiffré n’est revendiqué. Modifications
  locales uniquement, sans fusion de `master`, commit/push ou déploiement. La
  réception FCM/APNs et la sonnerie réelle restent à vérifier sur appareil après
  livraison du backend, avec plusieurs conducteurs géolocalisés à proximité.

## 18 octobre 2026 — Synchronisation du test PostgreSQL de dispatch

- Le déploiement GitHub Actions #61 s'est arrêté sur un unique `deadlock detected`
  dans le `beforeEach` de `dispatch-postgres.spec.ts`, avant les étapes AWS.
  `respond()` lance intentionnellement un cycle avec `void this.tick()` ; le
  nettoyage `TRUNCATE users CASCADE` pouvait commencer pendant ce cycle.
- Correction limitée au test : espion Jest avec implémentation réelle conservée,
  suivi des promesses retournées par `tick()`, attente avec `Promise.allSettled`
  après chaque cas, avant le nettoyage et avant la fermeture de la connexion.
  Une éventuelle promesse rejetée reste un échec après attente des autres cycles.
  Relancer simplement `tick()` ne suffirait pas : son garde anti-chevauchement
  retourne immédiatement lorsqu'un cycle est déjà actif.
- Régression ajoutée : une allocation est retenue par une barrière explicite,
  la réponse au conducteur reste immédiate, et la préparation du nettoyage doit
  attendre la fin du cycle d'arrière-plan. Pas de délai arbitraire, de retry du
  `TRUNCATE`, de test désactivé ni de changement du service applicatif.
- Vérification : **37 tests réussis lors de chacun des trois passages** sur
  PostgreSQL 18/PostGIS local jetable (environ 66 s, 44 s et 49 s). Rapports :
  `tmp/dispatch-sync-1.json`, `tmp/dispatch-sync-2.json`, `tmp/dispatch-sync-3.json`.
  Le contrôle `tsc -p tsconfig.build.json --noEmit --incremental false` passe.
  Le contrôle TypeScript global, incluant toutes les suites de tests, échoue
  sur des erreurs dans d'autres fichiers de tests non modifiés ; aucune erreur
  signalée dans le fichier corrigé. Aucun succès global de typage n'est revendiqué.
- Le guide PostgreSQL a orienté la correction vers la séparation du nettoyage
  et des transactions actives, sans modifier les verrous métier. Aucun changement
  CI/CD, Terraform ou AWS, aucun push ni redéploiement ; la validation distante
  PostgreSQL 16/Linux ARM64 reste à effectuer après publication du correctif.

## 18 octobre 2026 — Diagnostic mémoire RDS en lecture seule

Complément au précontrôle ci-dessous, sans lancer le test de charge ni changer
AWS, Terraform, le CI/CD, le backend ou les paramètres PostgreSQL. Aucun secret
récupéré, aucune connexion SQL ouverte, aucune requête HTTP applicative envoyée.

- **Périmètre mesuré :** sept jours de métriques CloudWatch jusqu'au 18 octobre
  vers 11 h 38, heure de Kinshasa, par périodes de dix minutes ; 360 mesures
  Enhanced Monitoring à la minute sur les six dernières heures ; compteurs
  agrégés sur 11 888 événements PostgreSQL exportés, environ 2,73 Mo analysés.
  Les séries CloudWatch sont complètes et la pagination des journaux système
  a été épuisée. Rapport local filtré, sans messages SQL ni noms de processus
  applicatifs : `tmp/rds-memory-diagnosis/2026-10-18T10-38-27-216Z/report.json`.
- **Mémoire disponible CloudWatch :** moyenne d'environ **64,2 Mio**, minimum
  **22,6 Mio**, dernière moyenne sur dix minutes **70,3 Mio**. Les moyennes
  journalières restent entre environ 59 et 68 Mio : faible marge durable, sans
  diminution continue démontrée sur cette semaine.
- **Swap :** les maxima par période culminent à **170,5 Mio** sur la semaine,
  dernier maximum **116,8 Mio**. Les mesures système distinctes sur six heures
  passent d'environ **128,3 à 122,5 Mio** de swap utilisé. Les compteurs système
  montrent des échanges non nuls, mais l'attente d'I/O CPU reste en moyenne à
  **0,97 %**, au maximum **2,7 %**, sans tâche bloquée dans les échantillons.
  Ce n'est pas une preuve de saturation disque ni de swap complètement inactif.
- **Autres ressources :** CPU RDS maximal **27,4 %** sur sept jours, connexions
  réseau clientes généralement **10**, pics ponctuels à **20**. Crédits CPU
  au minimum **287,2**, stockage libre au minimum **16,81 Gio**, profondeur de
  file disque maximale **0,30**. Les moyennes de latence disque par période
  sont d'environ **0,72 ms en lecture / 0,67 ms en écriture** sur la semaine ;
  elles ne mesurent pas les temps des requêtes SQL ou de l'application.
- **Pas d'incident mémoire identifié dans les journaux examinés :** aucun des
  motifs recherchés pour OOM, échec d'allocation, signal 9, épuisement des
  connexions, réinitialisation, deadlock ou statement timeout. Cela ne garantit
  pas l'absence de tout incident : la portée dépend des journaux exportés et
  des motifs recherchés. Les événements RDS consultés ne montrent que des
  sauvegardes sur sept jours, pas de redémarrage signalé.
- **Répartition système :** environ **921 Mio** visibles par l'OS ; groupe
  agrégé « RDS processes » entre **406 et 444 Mio** de RSS ; cache de fichiers
  entre **170 et 235 Mio**. Ces mesures ne forment pas une comptabilité additive
  (pages partagées, agrégats). `memory.free` système et `FreeableMemory`
  CloudWatch ne sont pas interchangeables : cette dernière reflète
  `MemAvailable`. Ne pas ajouter arbitrairement le cache à la marge disponible.
- **Configuration :** instance `db.t4g.micro`, PostgreSQL 18.3, `available`,
  Single-AZ, groupe `default.postgres18` synchronisé, aucune modification en
  attente. Enhanced Monitoring est déjà actif à 60 secondes ; Performance
  Insights n'est pas activé. Les paramètres du groupe exposent les formules
  AWS par défaut, pas nécessairement les valeurs effectives de `pg_settings`.
  Le code local plafonne le pool API à 10 par défaut, mais sa configuration
  effectivement déployée n'a pas été certifiée par une connexion SQL.

**Conclusion :** marge mémoire structurellement faible, sans fuite ni panne
mémoire démontrée. Le refus de charge reste une précaution du banc (128 Mio),
pas la preuve d'une interruption imminente. L'attribution exacte aux requêtes
nécessiterait des statistiques SQL supplémentaires via un accès autorisé.
Le guide PostgreSQL a orienté le contrôle du pool et l'interprétation prudente
des mesures ; aucune augmentation aveugle des connexions ou de `work_mem`.

**Suite recommandée, non appliquée :** fiabiliser les alarmes mémoire et Redis,
envisager `db.t4g.small` (2 Gio au lieu de 1 Gio) pour davantage de réserve,
puis remesurer avant toute charge. Le redimensionnement doit être approuvé et
planifié avec une interruption potentielle, particulièrement en Single-AZ ;
ni le gain de capacité ni une absence de coupure ne sont garantis par cet audit.

Références : [définitions des métriques RDS](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/rds-metrics.html),
[interprétation de la mémoire PostgreSQL par AWS](https://aws.amazon.com/blogs/database/understand-memory-management-in-amazon-rds-for-postgresql-to-avoid-out-of-memory/),
[caractéristiques des classes RDS](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/Concepts.DBInstanceClass.Summary.html).

## 18 octobre 2026 — Précontrôle du test de charge en production : charge non lancée

- Autorisation : test bref et plafonné sur les lectures, sans changement AWS.
  Vérifications vers **11 h 26–11 h 30, heure de Kinshasa (UTC+1)**. Deux passages
  de précontrôle AWS seulement ; **zéro requête HTTP applicative de test envoyée**.
  Le second rapport indique `preflight_refused`, pas un test réussi ou une capacité
  mesurée : `tmp/production-load-results/2026-10-18T10-29-49-048Z/report.json`.
- **Motif de refus préventif :** RDS `db.t4g.micro`, PostgreSQL 18.3, présente
  environ **60–78 Mio de mémoire disponible** sur les quinze minutes précédentes
  (70 Mio au dernier point), avec **116–118 Mio de swap utilisé**. Le seuil local
  de sécurité du banc est 128 Mio ; ce n'est pas un seuil universel imposé par AWS.
  La lecture complémentaire sur une heure confirme une faible marge persistante.
  Un niveau de swap non nul ne prouve pas à lui seul une panne ni des échanges
  disque actifs ; aucun diagnostic de fuite mémoire n'est établi ici.
- La base est `available`, CPU maximal **5,84 %**, **10 connexions**, environ
  **16,8 Gio de stockage disponible**, crédits CPU non épuisés. ECS a une tâche
  active et stable, cible ALB `healthy`, CPU maximal **10,41 %**, mémoire maximale
  **18,95 %** sur la fenêtre. Redis est disponible, CPU moteur inférieur à 0,49 %,
  mémoire autour de 3,64 %. Ces observations ne prouvent pas une tenue sous charge.
- **Supervision à corriger ultérieurement :** aucune alarme retournée pour
  `AWS/RDS / FreeableMemory` avec la dimension de cette base. Les alarmes Redis
  CPU/mémoire sont `INSUFFICIENT_DATA` avec la dimension `ReplicationGroupId` ; les
  métriques existent bien avec `CacheClusterId` + `CacheNodeId`. Les dimensions des
  alarmes sont donc à vérifier. Aucun correctif d'alarme/Terraform appliqué.
- Version observée : définition ECS `zwanga-api-production-api:20`, image API
  `sha256:20d44b95608708ddef28595ce3458d0bfa0f3d32adac37d1217eb5325cad25bc`,
  tag ECR `30ef4d254c96e0fca198abd69272b7867d4b9c40`, publiée le 15 octobre.
  Le checkout local est `d5e3268c9c6992ea0e87d108392f8f6d7146947e` ; le commit du
  tag de production n'est pas disponible localement pour une comparaison source.
  Les performances du code local ne sont pas une mesure de cette image déployée.
- Banc séparé ajouté dans `test/load/production-readonly.cjs` : cible HTTPS fixe,
  liste blanche de trois GET (health, liste et recherche de trajets), rafales de
  1/2/4 lectures, 42 lectures métier prévues, au plus 24/minute pour le même handler,
  arrêt dur avant cinq minutes. Pas de JWT, de faux `X-Forwarded-For`, de retry,
  de redirection automatique ni de réponse utilisateur enregistrée. Les quotas,
  erreurs, latences, états ECS/ALB et métriques peuvent arrêter le test. CloudWatch
  étant différé, ses alertes ne garantissent pas une réaction instantanée à toute
  dégradation. Les seuils du banc n'ont pas été abaissés pour forcer son exécution.
- Réexécuter **uniquement les lectures AWS** :
  `node test/load/production-readonly.cjs --preflight`.
  Le mode actif exige un argument explicite et une autorisation opérateur ; il
  n'a **pas été exécuté** pendant cette intervention. Six tests hors réseau du
  banc et deux tests de l'isolation locale passent ; aucun changement backend,
  secret, CI/CD, infrastructure, migration ou ressource distante créée.
- Suite proposée : examiner la consommation et le dimensionnement mémoire RDS,
  fiabiliser les alarmes, puis refaire le précontrôle avant toute montée en charge.
  Le guide PostgreSQL a conduit à mesurer cette marge sans augmenter le pool.
  Voir les définitions de [FreeableMemory et SwapUsage](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/rds-metrics.html)
  et les [recommandations AWS sur la mémoire RDS](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/CHAP_Troubleshooting.html#CHAP_Troubleshooting.FreeableMemory).

## 18 octobre 2026 — Pagination des commandes et transferts rejoués : préparation mobile

Ajout d’endpoints paginés authentifiés (commandes disponibles/personnelles et offres),
sélection bornée avant hydratation, recherche paramétrée et curseurs précis.
Référence optionnelle de transfert : un rejeu identique est reconnu sous les
verrous des portefeuilles sans refaire le débit. Les anciens clients et les
règles de solde restent compatibles. Migration 1780000075000 préparée pour les
index de pagination et l’unicité comptable, avec budgets DDL transactionnels.

64 tests ciblés réussis et typage validé ; repositories/DDL simulés, pas de test
de concurrence PostgreSQL réelle. Aucune migration exécutée, aucun déploiement
ou changement AWS. Livraison backend avant mobile ; les anciennes lectures de
l’accueil/recherche/compteurs restent un travail séparé pour ne pas tronquer les
actions prioritaires. Détails et précautions :
[Correctifs backend de l’audit mobile](operations/mobile-audit-fixes-2026-10-18.md).

## 18 octobre 2026 — Correctifs locaux après le test de charge

- **Périmètre :** code backend, tests et documentation uniquement. Aucun changement
  AWS, Terraform, CI/CD, `.env`, fournisseur OTP/KYC ou base existante durant cette
  intervention. Les autres modifications déjà présentes dans le dépôt sont conservées.
- **Cache public des trajets :** les propriétés `undefined` du DTO ES2023 ne sont
  plus considérées comme des filtres. `GET /trips` sans query utilise le cache
  existant ; `false`, `0`, un tri ou une pagination explicites continuent à passer
  par la recherche. Les départs devenus passés sont exclus aussi lors d'un cache hit.
  Sur un cache miss, `findAll` réutilise `search({})` : la limite de 30, la priorité
  Pro avant pagination et le tableau JSON restent identiques au parcours public
  observé avant correction. La clé existante est conservée pour les invalidations.
  Un test PostgreSQL avec 31 trajets et un conducteur Pro placé en dernière date
  vérifie cette équivalence, puis une deuxième lecture sans SQL.
- **Recherche géographique :** le plan réel montrait 5 000 passages dans les
  jointures conducteur/véhicule avant le `LIMIT`. Une CTE matérialisée TypeORM
  sélectionne maintenant les identifiants et clés de tri de la page avant de
  joindre les relations (au plus `limit + 1`, soit 51). Une seule instruction SQL,
  donc un seul instantané ; pas de requête supplémentaire par trajet. Aucun nouvel
  index ni réglage du pool/JIT. Le rayon PostGIS, le GPS frais de moins de 90 secondes,
  son repli sur le départ, les trajets privés et le classement Pro sont conservés.
  Un premier essai séparant les branches géographiques n'a pas amélioré les mesures
  et a été retiré ; le prédicat géographique initial reste en place.
- **Pagination :** les nouveaux curseurs opaques conservent le timestamp PostgreSQL
  exact, microsecondes comprises. Les anciens curseurs ISO restent acceptés avec
  conversion en `Date`, pour éviter de comparer un horaire UTC comme un timestamp
  local sans fuseau. Les tests reproduisent le doublon de frontière puis vérifient
  les pages suivantes/précédentes, le tri Pro et les anciens curseurs.
- **Démarrage compilé :** déplacement de l'import de la migration 75 avant le
  registre qui la référence ; évite une erreur d'initialisation CommonJS. Contenu
  et ordre des migrations inchangés. Un test transpile et évalue le registre sans
  exécuter les migrations. Les migrations de fonctionnalités déjà ajoutées par
  ailleurs ne font pas partie de cette optimisation.
- **Reproduction isolée (PowerShell) :** utiliser une sortie dédiée pour ne pas
  interférer avec `dist` et un éventuel serveur en mode watch. Ces variables sont
  propres au banc local et ne doivent pas être ajoutées à AWS.

  ```powershell
  node node_modules/typescript/bin/tsc -p test/load/tsconfig.json
  node --test test/load/isolation.test.cjs
  $env:LOAD_TEST_BUILD_DIR = Join-Path (Get-Location) 'node_modules/.cache/zwanga-load-build'
  $env:LOAD_TEST_DIAGNOSTICS_ONLY = '0'
  node test/load/run.cjs
  ```

  `LOAD_TEST_DIAGNOSTICS_ONLY=1` permet seulement un EXPLAIN sur les trajets fictifs,
  sans charge ni fixtures de réservations/notifications. Le mode complet capture
  les plans après les mesures, dans une transaction en lecture seule avec timeout.
  Il vérifie aussi trois lectures consécutives de la liste avec **zéro requête SQL**.
  Les analyses EXPLAIN ont guidé la correction conformément au skill PostgreSQL,
  sans augmentation spéculative du pool. Les fichiers de compilation temporaires
  initialement créés sous `tmp/load-build` ont été supprimés ; ils sont régénérables
  dans la sortie dédiée ci-dessus. Les rapports restent conservés.
- Vérification finale : compilation TypeScript isolée réussie, **162 tests ciblés
  dans huit suites réussis**, dont six tests PostgreSQL/PostGIS réels ; deux tests
  supplémentaires du garde réseau et de l'environnement isolé réussis. Il ne s'agit
  pas d'une exécution de toute la suite du projet. Les identifiants des comptes,
  véhicules et trajets des tests sont exclusivement synthétiques.

### Mesures après correction

- Référence : `tmp/load-results/2026-10-18T01-25-41-406Z/report.json`.
  Mesure finale : `tmp/load-results/2026-10-18T09-03-11-186Z/report.json`.
  Même PC, même volume de fixtures et mêmes paliers ; pas des exécutions simultanées
  ni un benchmark contrôlé de production. La liste conserve ses 30 trajets et la
  recherche géographique sa limite de 20 pour ce scénario. Le banc vérifie ces
  deux tailles sur chaque réponse. Le rapport intermédiaire
  `2026-10-18T08-50-05-392Z` utilisait encore la liste historique de 50 ; la mesure
  finale ci-dessus le remplace pour la comparaison.

| Scénario | p95 avant → après | Débit avant → après (req/s) |
| --- | ---: | ---: |
| Liste publique, concurrence 10 | 352 → 33 ms | 49,3 → 383,8 |
| Géographie, concurrence 10 | 1 258 → 422 ms | 13,4 → 44,4 |
| Mixte, concurrence 1 | 348 → 128 ms | 8,9 → 25,9 |
| Mixte, concurrence 10 | 767 → 243 ms | 37,7 → 107,1 |
| Mixte, concurrence 30 | 1 327 → 527 ms | 40,6 → 104,6 |
| Mixte, concurrence 60 | 1 867 → 1 148 ms | 42,6 → 99,3 |
| Profil, concurrence 10 | 121 → 97 ms | 128,0 → 144,3 |
| Notifications, concurrence 10 | 102 → 59 ms | 165,3 → 243,8 |

- **14 468 requêtes mesurées**, toutes HTTP 200 et contenu valide, en 105,3 secondes
  de charge cumulée. Zéro SQL sur les 4 615 lectures de liste chaude ; recherche
  géographique toujours à trois SQL par réponse, profil huit et notifications quatre.
  Les 429/401 des vérifications de sécurité sont attendus et séparés des mesures.
- EXPLAIN normal : environ **431 → 91 ms**, jointures utilisateurs/véhicules
  **5 000 → 21 itérations**, désormais via index. Plan avant dans
  `tmp/load-results/2026-10-18T08-38-27-829Z/report.json` (diagnostic trajets seuls),
  plan après inclus dans le nouveau rapport complet. Aucun changement JIT retenu.
- Cache validé sur trois lectures consécutives ; quota réel 30 succès puis 5 refus
  429 ; dix refresh simultanés donnent un succès et neuf refus 401, ancien access
  token rejeté, nouveau accepté. Aucune tentative de connexion externe enregistrée.
- **Limites restantes :** à concurrence 60, jusqu'à 95 acquisitions du pool en
  attente, malgré le meilleur débit. Le profil reste coûteux (huit SQL). RSS maximal
  d'environ 335 Mo ; retour à faible charge p95 134 ms, pool sans attente. Il reste
  nécessaire de tester la durée, les pannes et un environnement représentatif avant
  toute conclusion de capacité AWS. Les gains du profil/notifications ne sont pas
  attribuables aux seuls correctifs trajets sur ce PC partagé.
- Backend de charge et Redis arrêtés, cluster PostgreSQL et données temporaires
  supprimés automatiquement ; seuls les rapports/logs et fichiers de compilation
  régénérables restent sur disque. Aucune ressource de production touchée.

## 18 octobre 2026 — Banc de charge HTTP local isolé

- Exécution reproductible : `npm.cmd run build`, puis
  `node --test test/load/isolation.test.cjs` et `node test/load/run.cjs`.
  PostgreSQL avec PostGIS est requis (Windows : PostgreSQL 18 par défaut,
  surcharge possible avec `LOAD_TEST_PG_BIN`) ainsi que Redis (Windows : Ubuntu
  WSL). Aucune nouvelle dépendance npm. Ne pas lancer contre un serveur existant.
- Le banc ne propose volontairement aucune URL cible : il crée PostgreSQL,
  Redis et un backend éphémères sur des ports loopback, sans charger `.env` ni
  hériter des secrets. Un garde réseau bloque les connexions TCP du backend
  sauf vers ses deux dépendances de test. Les processus et données temporaires
  sont nettoyés dans le bloc de fin, y compris en cas d'échec.
- Données fictives : 1 000 comptes, 200 véhicules, 10 000 trajets,
  20 000 réservations et 50 000 notifications, insérées par lots.
  Les vrais contrôles JWT et le limiteur Redis restent actifs ; les adresses
  proxy simulées sont acceptées uniquement par le serveur loopback de ce banc.
  Vérification séparée du quota et de dix refresh concurrents sur une session.
- Paliers mixtes de 1, 10, 30 et 60 requêtes simultanées, puis mesures par route
  (liste des trajets, recherche géographique, profil et notifications) et retour
  à faible charge. Chaque palier dure 12 secondes, configurable entre 2 et 30
  avec `LOAD_TEST_STAGE_SECONDS`. Rapports JSON et logs dans `tmp/load-results/`.
  Il s'agit d'une charge en boucle fermée, pas d'un nombre d'utilisateurs actifs
  ni d'un débit imposé. Les latences comprennent l'attente des réponses complètes.
- Limites : générateur et services partagent le PC ; schéma de test issu des
  entités et index de lecture, sans triggers financiers ni contrôle readiness
  du schéma financier. Cron, trafic WebSocket, OTP, KYC, paiements, push externes,
  ALB/TLS, panne de dépendance et haute disponibilité ne sont pas évalués.
  Ces mesures ne donnent pas la capacité de l'infrastructure AWS.
- Aucun changement du code métier, de Terraform, du CI/CD ou d'AWS pour ce test.

### Résultat de l'exécution locale du 18 octobre

- Rapport brut : `tmp/load-results/2026-10-18T01-25-41-406Z/report.json`.
  6 078 requêtes mesurées en 107,3 secondes de charge cumulée, toutes HTTP 200
  avec contrôle du contenu. Les 429/401 des vérifications de protection sont
  attendus et comptés séparément. Deux premiers essais ont échoué pendant la
  préparation des fixtures (alias SQL ambigu, puis insertion trop volumineuse),
  avant les mesures ; leurs ressources ont également été nettoyées.
- Charge mixte : concurrence 1 / 10 / 30 / 60, débit respectif
  8,9 / 37,7 / 40,6 / 42,6 requêtes/s, p95 348 / 767 / 1 327 / 1 867 ms.
  La hausse de concurrence améliore peu le débit au-delà de 10 : le pool de
  10 connexions atteint 79 acquisitions en attente au palier 60. Ce sont des
  attentes de connexion, pas 79 connexions supplémentaires ni 79 utilisateurs.
- Routes isolées, concurrence 10 : liste 49,3 req/s (p95 352 ms), recherche
  géographique 13,4 req/s (p95 1 258 ms), profil 128,0 req/s (p95 121 ms),
  notifications 165,3 req/s (p95 102 ms). Le profil exécute huit requêtes SQL
  par réponse, les notifications quatre et chaque lecture des trajets trois.
- Défaut confirmé sans correction métier : `TripsController.findAll` teste
  `Object.keys(searchTripsDto).length`. Le DTO compilé ES2023 contient quinze
  propriétés même quand la query est vide ; la route appelle donc `search`,
  non `findAll`, et ne bénéficie pas du cache prévu pour la liste. Reproduction
  avec `plainToInstance(SearchTripsDto, {})` et observation de 3 SQL par requête.
  Le libellé historique `trips_cached` du rapport désigne cette liste sans
  filtre, **pas une preuve de cache hit** ; le banc utilise désormais le nom
  neutre `trips_list`. La recherche géographique est la route la plus lente de
  cet échantillon ; identifier sa cause exacte nécessite des plans SQL et des
  mesures supplémentaires, pas une augmentation aveugle du pool.
- Protections : 30 requêtes acceptées puis 5 réponses 429 pour une même IP ;
  dix refresh concurrents donnent un succès et neuf refus 401 ; ancien access
  token refusé, nouveau accepté. Aucun essai de connexion externe observé.
- Retour à faible charge : p95 459 ms contre 485 ms lors de l'échauffement,
  sans attente du pool. Mémoire RSS du backend : pic d'environ 340 Mo ; un test
  aussi court ne permet pas de conclure à l'absence de fuite mémoire.
- Contexte : Windows, i7-1185G7, 8 processeurs logiques, 15,7 Gio de RAM,
  Node 24.11, PostgreSQL 18/PostGIS 3.6 et Redis 7.0.15 via WSL, sur le même PC
  que le générateur et les autres applications. Aucune projection de capacité
  ECS/RDS. Build et deux tests de l'isolation réussis. Backend/Redis arrêtés,
  cluster PostgreSQL et répertoire temporaire supprimés ; rapports conservés.

## 18 octobre 2026 — Activation du mode Didit natif en production AWS

- **Demande et constat :** utiliser le SDK Didit sur mobile. Le paramètre
  `/zwanga-api/production/env/DIDIT_KYC_LAUNCH_MODE` était encore `hosted` en
  production ; `/zwanga-api/production/env/KYC_PROVIDER` valait déjà `didit`.
- **Action exécutée :** passage du seul mode de lancement à `native` dans SSM,
  version 2, le 18 octobre à 01:16:55 (Africa/Kinshasa). Type `SecureString`,
  clé KMS et niveau Standard conservés. Fournisseur Didit inchangé ; aucune
  clé API, aucun workflow ni paramètre OTP modifié.
- **Prise en compte :** renouvellement progressif du service
  `zwanga-api-production-api`, cluster `zwanga-api-production-cluster`, région
  `eu-central-1`. Même définition de tâche `:20` et même image backend immuable
  `sha256:20d44b95608708ddef28595ce3458d0bfa0f3d32adac37d1217eb5325cad25bc`.
  Aucun nouveau code, migration SQL, plan/apply Terraform ou changement CI/CD.
- **Vérifications réelles :** relecture SSM des deux valeurs et références de
  la définition ECS ; nouvelle tâche `HEALTHY` et cible ALB `healthy` ; réponses
  HTTP 200 de `/health/live` et `/health`. Déploiement `COMPLETED` à 01:20:07,
  service stable avec une tâche active, aucune tâche en attente. ECS Exec est
  désactivé : pas d'inspection directe de l'environnement à l'intérieur du
  conteneur ; les paramètres sont référencés sans version figée et la tâche a
  été créée après leur mise à jour.
- **Limites :** aucun KYC réel/SDK sur téléphone exécuté. Les apps déjà
  installées utilisent leur logique existante quand elles reçoivent un jeton
  SDK ; les correctifs mobiles locaux ne sont pas distribués par cette action.
  Le fichier Terraform local prévoit déjà `didit_kyc_launch_mode = "native"` ;
  il n'a pas été modifié. Les constats « aucune action AWS » de l'intervention
  précédente ci-dessous concernaient les correctifs locaux avant cette demande.
- **Retour arrière si nécessaire :** remettre uniquement le mode SSM à `hosted`
  puis renouveler ECS avec la même image. Non exécuté.

## 18 octobre 2026 — Correctifs d'audit locaux et maintien du KYC Didit natif

- Sessions : rotation conditionnelle des empreintes de jetons pour ne pas rétablir
  une session révoquée pendant un refresh concurrent. Formats JWT et durées conservés.
- Fiabilité/performance : envois OTP non rejoués aveuglément, quotas atomiques Redis,
  outbox transactionnelle pour les expirations/retards, lots bornés d'expiration,
  écritures groupées de diffusion conducteur et traitement urgent borné à cinq envois
  simultanés. Masquage des liens de suivi dans les journaux et délais DDL de la nouvelle
  migration de diffusion. Détails et limites dans
  [le suivi de l'audit](operations/audit-2026-10-18.md#suivi-des-correctifs-locaux).
- Identité : retraits contrôlés avec le dernier dossier KYC. Pour AWS seulement,
  analyse automatique conservée mais revue humaine finale tant que l'authenticité
  documentaire n'est pas établie ; aucun déclassement des approbations existantes.
- **Didit reste le parcours actuel.** Le mode backend natif exige un jeton SDK réel,
  sans substituer un identifiant ou un lien web. Côté dépôt mobile `zwanga`, le SDK
  est utilisé sur Android/iOS ; pas de repli navigateur après erreur et protection
  contre les doubles appuis. Le parcours Web reste disponible pour la cible Web.
- Aucun fichier Terraform ou CI/CD modifié pour ces correctifs, aucune action sur AWS,
  aucune modification des secrets ni des fournisseurs configurés. Les valeurs optionnelles
  des quotas et le mode Didit natif sont illustrés dans `.env.example` uniquement.
- Contrôles : compilation backend de production et typage mobile réussis ; 14 tests
  mobiles ciblés réussis ; tests PostgreSQL temporaires de session/KYC et PostGIS de
  dispatch/expiration réussis. Aucun SMS, appel KYC réel ou test sur téléphone effectué.
  Suite globale finale : 2 156 tests réussis, 266 ignorés, aucun échec ; réserves
  et suites PostgreSQL activées séparément consignées dans le suivi d'audit.

## 18 octobre 2026 — Démarrage après pause et tentatives répétées

- **Problème et périmètre :** `pauseTrip` remet un trajet à `upcoming` sans
  effacer `startedAt`, alors que `startTrip` exigeait `startedAt IS NULL`.
  Une reprise après pause avant embarquement était donc refusée avec le message
  « Le statut du trajet a changé ». Ce chemin a été reproduit par test de service ;
  aucune consultation de l'historique du compte ayant signalé l'erreur.
- **Solution :** `src/trips/trips.service.ts` distingue premier démarrage et
  reprise simple. Le premier initialise le suivi ; la reprise garde l'heure de
  début et la position, et recalcule l'arrivée depuis l'heure de reprise. La mise
  à jour atomique garde les critères trajet/conducteur/état et vérifie NULL ou
  NOT NULL selon le cas, sans égalité fragile sur le timestamp. Une tentative
  répétée ou perdante face à un autre démarrage renvoie l'état actif actualisé
  du même conducteur, sans rejouer la transition ni les notifications. Les
  autres conflits reçoivent `TRIP_START_STATE_CHANGED` avec le texte existant.
- **Conservé :** autorisation du conducteur, KYC, exclusion d'un autre trajet
  actif, index d'unicité existant, prix/places/paiements, aucun redémarrage d'un
  trajet annulé ou terminé. Le workflow d'interruption reste prioritaire et
  conserve les choix des passagers ; une reprise simple avec un passager encore
  à bord est refusée. Les appels externes restent hors de la mise à jour courte,
  conformément aux précautions du skill PostgreSQL. Pas de nouveau verrou long.
- **Tests :** `src/trips/trip-start-restart.spec.ts` ajouté. Avec
  `src/trips/trips.service.spec.ts` et `src/trips/driver-interruption.workflow.spec.ts`,
  **61 tests réussis** : pause/reprise, premiers démarrages, appels répétés et
  concurrents, annulation concurrente, états terminaux et contrôles de conducteur
  et d'interruption. Repositories/services simulés, pas de validation de
  concurrence PostgreSQL réelle. `tsc --noEmit --incremental false -p
  tsconfig.build.json` et `git diff --check` réussis.
- **Mobile associé :** lecture fraîche et unique des conflits connus, sans
  renvoyer automatiquement le démarrage ; affichage de navigation seulement si
  le serveur confirme le bon trajet en cours. Loader voiture/itinéraire partagé
  et accessible. 121 tests mobiles ciblés réussis, aperçu Web seulement.
  Détails dans `docs/DEMARRAGE_TRAJET_ET_CHARGEMENT_NAVIGATION.md` du dépôt mobile.
- **Livraison/limites :** correctif non déployé ; déploiement backend nécessaire
  et code mobile à livrer séparément. Aucune nouvelle migration, dépendance ou
  variable pour ce correctif, aucune donnée modifiée. Les autres changements
  préexistants restent distincts. Recette physique Android/iOS à effectuer ;
  aucun crash natif ou gain de performance déclaré validé.

## 17 octobre 2026 — Tous les conducteurs admissibles à 5 km et rappel de position

- **Périmètre/problème :** les commandes proches étaient proposées à un seul
  conducteur ; le mobile doit envoyer sa position hors course toutes les
  3 minutes et un rappel est demandé après plus de 6 heures sans position.
- **Solution :** dispatch.service.ts, nearby-driver-policy.ts et
  scheduled-request-alert.ts diffusent par lots de 50 à tous les conducteurs
  admissibles à 5 km. Sélection filtrée avant LIMIT, dédoublonnage par destinataire,
  poursuite par le cron existant. Les invitations immédiates verrouillent la
  commande à l'acceptation : premier gagnant, autres invitations annulées.
  trip-requests.service.ts retire le secours non géographique lorsque ce
  dispatch est activé. Les commandes programmées ouvrent toujours les détails.
- **Rappel :** stale-location-reminder.ts et le cron de dispatch.service.ts
  vérifient toutes les 5 minutes les présences de plus de 6 heures, par lots de
  100, sans rappel répété avant une nouvelle position. Outbox et marqueur sont
  transactionnels avec SKIP LOCKED. notifications.service.ts revalide avant
  livraison/réessai ; pas de sonnerie urgente ni de coordonnées dans le rappel.
- **Schéma :** migration 1780000074000-BroadcastDriverRequests.ts enregistrée
  dans migrations/index.ts ; retrait de l'unicité par commande, maintien des
  unicités par conducteur/paire, index de lecture/cron, colonne de rappel.
  Retour arrière refusé si des invitations multiples sont encore pending :
  attendre leur passage effectif au statut expired avec le nouveau worker.
  Déploiement contrôlé nécessaire, migrations non automatiques, verrous DDL
  à surveiller. Aucun changement de base applicative ou de configuration AWS ici.
- **Conservé :** droits/KYC, disponibilité, compatibilité véhicule/places,
  cinq envois urgents simultanés maximum, token courant et livraison hors
  transaction métier, limites de réessai. Fenêtre de position par défaut de
  5 minutes ; un ancien réglage inférieur utilise ce défaut. Suivi en course
  inchangé. Les changements portefeuille préexistants ne font pas partie de ceci.
- **Tests :** 115 réussis dans dispatch-postgres.spec.ts,
  scheduled-request-alert.spec.ts, scheduled-request-delivery.spec.ts,
  trip-request-alert-routing.spec.ts, driver-action-notifications.spec.ts et
  notifications.service.spec.ts. PostgreSQL 18/PostGIS temporaire réel pour
  les lots de 52, la concurrence, les seuils 4 999/5 001 m, le rappel et la
  migration aller/retour. Typage production sans émission réussi.
- **Limites :** push simulés, aucun téléphone réel ni mesure de charge globale.
  APNs/FCM et les tâches mobiles peuvent être retardés. Un rappel nécessite une
  position déjà connue ; rétention historique d'un jour inchangée. Une désactivation
  locale peut encore déclencher un rappel unique côté serveur. Pas de garantie
  de livraison simultanée ou de résolution de crash. Le mobile associé comporte
  81 tests GPS/navigation réussis et sa documentation détaillée dans
  docs/ALERTES_PROXIMITE_LOCALISATION.md du dépôt zwanga.

## 15 octobre 2026 — Réception interrompue du profil : diagnostic HTTP fiable

- **Problème constaté :** une interruption de `PUT /users/me` était journalisée
  comme une erreur serveur 500 par `LoggingInterceptor`, alors que le filtre
  global connaissait déjà certaines erreurs de réception. Cet événement isolé
  ne démontre pas la cause des fermetures Android après connexion.
- **Solution appliquée :** `src/common/http-request-abort.ts` centralise la
  reconnaissance de ces interruptions, y compris `ECONNRESET` + `aborted`.
  `src/common/interceptors/logging.interceptor.ts` laisse le filtre produire
  l'avertissement regroupé, sans doublon ni faux 500. Les statuts HTTP 4xx
  identifiés sont des avertissements ; les 5xx restent des erreurs. Les erreurs
  non standard ne font plus échouer le logger lors de leur lecture.
  `src/common/filters/api-exception.filter.ts` utilise le même classificateur.
- **Comportements conservés :** message français `REQUEST_ABORTED`/400 si la
  réponse est encore possible, absence de réponse sur connexion fermée,
  authentification, droits, validation et limites d'images, arrêt avant le
  gestionnaire métier en cas de multipart incomplet. Un `ECONNRESET` générique
  d'un service externe n'est pas assimilé à une réception interrompue. Aucun
  changement de schéma, de dépendance, de délai serveur ou de configuration AWS.
- **Tests :** `logging.interceptor.spec.ts`, `api-exception.filter.spec.ts`,
  `profile-upload-abort.spec.ts` et `auth/session-error.spec.ts` : **34 tests
  réussis**. Le test multipart ouvre un vrai serveur Nest HTTP local, envoie
  des données synthétiques incomplètes et coupe le client ; le gestionnaire ne
  s'exécute pas. Un envoi complet suivant réussit. Ni compte réel ni DB utilisés.
- **Vérifications :** `tsc -p tsconfig.build.json --noEmit --incremental false`
  et `git diff --check` réussis. `tsc` incluant toutes les specs reste en échec
  dans des tests hors périmètre non modifiés ; ne pas assimiler le build valide
  à une suite globale de tests entièrement validée.
- **Livraison et limites :** code prêt à intégrer au déploiement habituel, pas
  encore déployé ici. Aucune migration ou nouvelle variable requise. La correction
  supprime le diagnostic erroné, elle ne répare pas une connexion interrompue et
  ne démontre pas la résolution du crash natif Android. Le client mobile reçoit
  séparément un budget d'envoi du profil de 60 s, une session à propriétaire
  unique et des rapports de diagnostic complémentaires.
