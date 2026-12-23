# Compatibilité du backend Zwanga avec la production — 23 décembre 2026

## Mise à jour après correctifs locaux du 23 décembre

**Le candidat corrigé reste à valider avant livraison.** Les contrôles locaux couvrent le chevauchement des versions sur des données synthétiques. Aucun changement de production. Les références ECS et Git plus bas décrivent le contrôle initial. Le lot corrigé ajoute une dix-neuvième migration et une route authentifiée.

| Constat | Correctif ou contrôle | Point à vérifier lors de la livraison |
| --- | --- | --- |
| C1 | `1780000183000-TripExpiryTransition.ts` initialise uniquement l’horloge d’expiration absente des courses en cours et des pauses déjà commencées. Une pause ou une reprise écrite par une ancienne API réinitialise cette horloge. Les dates de départ et les preuves de trajet restent intactes. | Les anciennes courses sans heure de reprise fiable reçoivent une seule fenêtre complète à compter de la migration, y compris celles réellement anciennes. Compter les courses concernées et vérifier les délais sur une restauration. |
| C1, coexistence | Le déclencheur annule les baux antérieurs des courses suivies. Il refuse les prises de bail de l’ancien traitement à 30 km. Le dépôt commun au cron et au worker pose un marqueur local à la transaction, lié à chaque nouveau bail. Les règles restent 5 h pour les trajets vides et 24 h sous 25 km routiers pour les autres dossiers éligibles, avec contrôle des paiements et de l’embarquement. | Déployer le worker compatible juste après les migrations. Tant que seuls d’anciens exécutants tournent, le balayage ne prend plus de nouveaux dossiers. Vérifier les compteurs d’expiration sur deux cycles. Un retour à l’ancien worker seul laisserait cette protection active. Privilégier la reprise avec le worker corrigé. |
| C2 | Une estimation de sortie expirée, absente ou incohérente donne le code `DESTINATION_EXIT_QUOTE_REFRESH_REQUIRED`. Le mobile efface le prix refusé et le consentement, tient compte de `quoteExpiresAt` si présent et exige une confirmation distincte. Un ancien devis de pause rejeté ne peut plus être soumis en boucle. | Une interruption sans preuve GPS au moment de la pause reste à traiter par attente, reprise ou assistance. Vérifier les dossiers ouverts avant de remplacer les API. Aucune position reconstituée, aucun paiement automatique. |
| C3 | Le code admin local prend déjà en charge les confirmations financières et la reconnexion. Tests des parcours de session et d’OTP rejoués sans réduire les exigences serveur. | Vérifier que cette version de l’admin est réellement en ligne avant la bascule. |
| C4 | `GET /guest-rides/capabilities` répond uniquement avec `canCreate`, selon le même réglage que la création. Le mobile masque l’invitation sur réponse absente, négative, en erreur ou en attente, dans les demandes, le pied de page du trajet et la réservation. Un brouillon invité ne devient jamais personnel sans choix explicite. | Garder la création désactivée jusqu’à validation de la page web, du lien et des canaux de remise. Les anciennes applications ne connaissent pas ce contrôle. |
| C5 | Dans l’admin, « Charger les messages précédents » transmet le curseur opaque, écarte les doublons et isole les tickets. En cas de rupture entre deux pages, la lecture repart du lot récent. Le client mobile accepte encore un simple identifiant et peut transmettre `before`. Les saisies sont bornées. | Tester une conversation de plus de 50 messages avec une note interne et une réponse simultanée. Le mobile n’a pas d’écran de détail consommant cette requête dans les sources examinées. |
| C6 | Le profil mobile oriente vers le support sans envoyer le numéro au changement de profil. Le conflit de liaison sociale oriente vers le PIN. La recherche partenaire vérifie deux fragments distincts, six caractères cumulés et trois pages maximum, même si une ancienne API annonce une suite. | Vérifier les parcours sur appareils et le portail déployé. Les restrictions OTP, chat, paiement et retrait de publication restent applicables. |

### Vérifications des correctifs

**948 contrôles et tests ciblés réussis**, en ne comptant qu’une fois les relances des mêmes scénarios. Le bilan initial de 513 contrôles plus bas correspond à l’audit précédent et ne s’ajoute pas à ce total.

- **Backend** — 474 tests Jest ciblés dans 22 suites, dont PostgreSQL isolé, et 68 contrôles d’architecture, dépendances, prévol HTTP et infrastructure BullMQ. Les 31 tests d’interruption rejoués après la dernière modification sont inclus une seule fois.
- **BullMQ** — 10 scénarios sur 10 avec le nouveau déclencheur SQL, Redis et PostgreSQL isolés, worker recompilé, bundle admin reconstruit et profil Chrome temporaire. Le test du processus autonome vérifie ses sept files, sa sonde et son arrêt. Le scénario d’expiration vérifie les seuils et la protection des passagers embarqués, sans dépose, paiement ni double notification. Chrome a servi au scénario de campagne SMS simulée. La pagination du support a été vérifiée séparément en test de composant et de client HTTP.
- **Migrations** — 19 migrations appliquées avec `runLockedMigrations` sur un schéma réduit, zéro à la relance et zéro index invalide. Deux anciennes courses ont reçu leur délai de grâce et une réservation au format historique a conservé `isGuestRide=false`. Le test du registre vérifie qu’une relance conserve l’horloge déjà initialisée.
- **Clients** — 253 tests mobiles, 135 tests admin et 8 tests partenaire. Les 26 tests mobiles rejoués après le dernier ajustement de pause sont déjà inclus. TypeScript vérifié dans les quatre dépôts.
- **Limites** — aucun essai natif ni appel à un prestataire réel. La durée sur RDS, les sessions Vercel, les applications installées et le déploiement des différents dépôts restent à vérifier. Les tests mobiles utilisent des doubles et un serveur HTTP local. Aucun réglage de paiement ni de synchronisation des stores modifié.

## Comparaison initiale avant correctifs

**Décision recommandée — différer la bascule en l’état.** Le candidat compile et le modèle ECS préparé passe le contrôle du proxy. Le risque principal concerne les courses déjà engagées lorsque le worker change de version. Les sessions admin, les invitations et les historiques longs exigent aussi une coordination avec les clients.

Le backend peut précéder la nouvelle application mobile si les conditions suivantes sont remplies.

1. Mesurer les pauses, les reprises et les interruptions existantes sur la base de production puis sécuriser la transition décrite en C1 et C2. Ne pas traiter une reprise ancienne comme un nouvel incident sans vérification.
2. Vérifier la révision effectivement utilisée par l’admin et préparer le changement de session et les OTP financiers (C3). Conserver le parcours personnel sur le mobile. Garder les boutons invités masqués tant que le parcours complet est indisponible (C4).
3. Répéter la migration sur une restauration isolée représentative, vérifier les temps de verrouillage et déployer depuis la définition API préparée. Contrôler le worker puis les API avec le même digest. Les contrôles locaux ne mesurent pas la durée réelle sur RDS.

## Référence établie en lecture seule

| Élément | Observation |
| --- | --- |
| Source en production | Le 23 décembre, les trois conteneurs métier ECS en `eu-central-1` ont le digest `sha256:0b8e22de7c45104d505a34acd9e1d125f07303a947d5d96b38e9974741c73075`. Le tag de commit ECR correspond à [be4ba0b](https://github.com/GroupeBH/zwanga-api/commit/be4ba0bf6c5df466aa969795da800ca38f566d50). GitHub confirme que `release` pointe sur ce commit. |
| Comparaison | La référence locale `origin/release` pointait sur `352ab0f`. La [comparaison GitHub de 6520221 à be4ba0b](https://github.com/GroupeBH/zwanga-api/compare/652022140ecc15268de90314fac18ee3b0cb00a9...be4ba0bf6c5df466aa969795da800ca38f566d50) montre quatre commits supplémentaires et aucun fichier différent. Base locale équivalente utilisée pour le diff et les contrats. |
| Candidat audité | `fe2c40523409dd3a5cdf40d172b02e00bea93b95` sur `LAB-8-Mettre-en-place-le-parrainage-dans-la-plateforme`, dépôt propre avant ajout du rapport. Écart de 617 fichiers, 35 195 lignes ajoutées et 3 261 retirées. |
| API et worker | Services stables au contrôle. API `zwanga-api-production-api:52` avec 2 tâches saines sur 2 et worker `zwanga-api-production-jobs:7` avec 1 sur 1. Modèles préparés respectivement 53 et 8. Déploiements progressifs configurés à 100 % minimum et 200 % maximum. Une coexistence de versions est possible. |
| Clients de référence | Sources locales du mobile `b737d97` du 9 décembre (version déclarée 1.0.20) et `cf1780f`, de l’admin `c1cb057` et `1c769b7`, du portail partenaire `5a7d2de` et du web `9fa109d` avec leurs changements locaux quand précisé. Les builds installés, les déploiements Vercel et les sessions réelles ne sont pas attestés par ces sources. |

La correspondance de version repose sur le digest et l’étiquette ECR, sans reconstruction binaire. Les indicateurs SSM indiquent les valeurs lues pour un prochain démarrage. Aucun accès aux variables en mémoire des processus en cours. Aucun accès aux lignes RDS, aucune modification AWS, aucune notification ni transaction réelle.

## C1 — Des pauses et reprises antérieures changent de traitement

**Priorité haute, sélection reproduite sur PostgreSQL.** L’ancienne logique examine les courses en cours depuis plus de 24 h selon le départ, avec un seuil routier strict de 30 km. L’ancienne pause écrit `upcoming` en conservant `startedAt`. La nouvelle logique peut expirer une course vide après 5 h quelle que soit sa longueur et utilise un seuil routier strict de 25 km après 24 h pour les autres cas éligibles. Les dossiers avec embarquement ou paiement à risque sont différés pour vérification.

La migration `1780000171000` ajoute `ongoingExpiryAnchorAt` sans reconstituer les pauses passées. Le nouveau code renseigne cet instant pour une pause et une reprise. Un ancien serveur continue à l’ignorer. La requête de sélection a été exécutée sur quatre cas synthétiques sans réservation, avec début initial 30 heures auparavant.

| Cas | Résultat du nouveau sélecteur |
| --- | --- |
| Ancienne pause en `upcoming`, sans horodatage de pause | Ignorée par ce traitement, y compris au-delà de 24 h |
| Ancienne reprise en `ongoing`, sans horodatage de reprise | Sélectionnée comme vide sur le début initial. La date de reprise réelle reste inconnue |
| Pause enregistrée par le nouveau code il y a 6 h | Sélectionnée comme vide |
| Reprise enregistrée par le nouveau code il y a une minute | Écartée |

Ces résultats portent sur la prise en charge du dossier. La transaction revérifie les conditions avant expiration. Aucun nombre de courses réelles affectées ne peut être déduit du test.

**Risque pendant la livraison.** Le nouveau worker peut traiter immédiatement la file `ongoing-trip-expiry-v1` alors que les anciennes API ont encore leur cron de cinq minutes. Les baux SQL coordonnent la réservation des lignes mais chaque version évalue sa propre règle. L’ancien traitement peut encore viser une course de 25 à moins de 30 km et ne possède pas le nouveau contrôle des paiements et embarquements. Le passage du seul indicateur API à `false` laisse les deux mécanismes actifs.

**À faire avant bascule.** Recenser et traiter les anciennes pauses avec l’exploitation. Lorsqu’une heure fiable manque, prévoir une période de grâce explicite pour les courses préexistantes et une reprise des pauses vérifiées. Prévoir une transition coordonnée pour ce traitement précis durant le chevauchement, ou une première livraison de compatibilité qui uniformise la règle sur tous les exécutants. Éviter de désactiver toutes les files ou d’attribuer arbitrairement une date de reprise à toutes les publications.

Preuves dans `6520221:src/trips/trips.service.ts:1915`, `6520221:src/trips/ongoing-expiry/typeorm-ongoing-trip-expiry.repository.ts:24-30,97-106`, puis `src/database/migrations/1780000171000-TripLifecycleGuards.ts:11-18`, `src/trips/pause-trip.repository.ts:59`, `src/trips/trips.service.ts:1726`, `src/trips/ongoing-expiry/{ongoing-trip-expiry.policy.ts:3-25,typeorm-ongoing-trip-expiry.repository.ts:18-68,107-155,ongoing-expiry-review.ts:10-42,ongoing-trip-expiry.scheduler.ts:13-16}` et `src/background-jobs/jobs.handlers.ts:22-35`.

## C2 — Le tarif d’arrêt peut devenir indisponible pendant une course

**Priorité haute, deux refus 409 reproduits localement.**

- **Interruption conducteur déjà confirmée.** La colonne `fareLocationRecordedAt` ajoutée par `1780000166000` est nulle sur une ancienne interruption. Même avec des coordonnées, le nouveau calcul refuse la preuve absente avec `INTERRUPTION_DRIVER_LOCATION_UNAVAILABLE`. Un arrêt déjà décidé bénéficie d’un chemin de reprise distinct. Un simple rafraîchissement ne peut pas créer la preuve manquante pour un arrêt encore à décider.
- **Sortie du passager après refus de destination.** Une estimation ancienne n’enregistre pas le devis serveur attendu lors de la nouvelle confirmation. Une prévisualisation sur une ancienne API suivie d’une confirmation sur une nouvelle peut donc renvoyer 409. Un devis enregistré par la nouvelle API est valable au plus 60 secondes. La nouvelle API peut afficher `quoteExpiresAt`. L’ancien mobile conserve une minuterie locale.

**Conduite recommandée.** Traiter les interruptions ouvertes avant remplacement, conserver la possibilité d’attendre ou de reprendre le trajet et orienter vers le support si nécessaire. Pour un devis manquant, refaire l’estimation après stabilisation des API et faire confirmer le prix affiché. Préserver les preuves d’origine. Ne jamais fabriquer une position ni relancer automatiquement le paiement.

Preuves dans `src/trips/driver-interruption-evidence.ts:73-95`, `src/trips/driver-interruption.workflow.ts:222-226,310-344`, `src/bookings/destination-changes/destination-exit-quotes.service.ts:10-18`, `destination-exit-quote.policy.ts:6-25`, `destination-recovery.service.ts:77-78` et `zwanga@b737d97/hooks/destination-change/useDestinationRecovery.ts:42-67`.

## C3 — L’ancien admin ne peut plus exécuter certaines actions financières

**Priorité haute si le portail en ligne est ancien.** L’admin `c1cb057` appelle les quatre routes ci-dessous sans les nouvelles confirmations. Le candidat exige un super-admin actif et un code lié à l’action. Sur un compte synthétique de ce rôle, le montant de bonus a passé la validation du corps et la vérification métier a renvoyé **403 FINANCE_OTP_REQUIRED**. Un admin simple perd volontairement cette capacité.

| Action | Identifiant requis | Écran vérifié dans `zwanga-admin@1c769b7` |
| --- | --- | --- |
| Ajustement de solde | `wallet_adjustment` | `app/(admin)/users/UserFinancialActions.tsx:426` et `tokens/page.tsx:620` |
| Bonus mensuel | `field_performance_bonus` | `terrain-agents/RankingPanel.tsx:47` |
| Libération de fonds | `driver_payout_resolve` | `payments/PayoutRecoveryDrawer.tsx:293` |
| Fermeture après succès tardif | `driver_payout_close` | Même écran |

Les nouveaux écrans existent dans le code local. Vérifier la révision Vercel et la prise en charge conjointe de l’API avant de rouvrir ces actions. Pendant le chevauchement, une ancienne API peut refuser les nouveaux identifiants OTP. Maintenir les restrictions d’accès. Les remboursements pawaPay ont également des confirmations dédiées et demeurent hors du périmètre d’activation.

Le changement du mot de passe admin révoque désormais les deux jetons. L’ancien écran recharge immédiatement le profil, opération susceptible de renvoyer 401 après un changement réussi. `1c769b7` redirige l’utilisateur vers la connexion. Tester notamment la première connexion avec mot de passe temporaire.

Preuves dans `src/otp/finance-otp.service.ts:76-100`, `src/admin/admin.controller.ts:425`, `src/partners/field-performance.controller.ts:35`, `src/driver-settlements/driver-payout-recovery.controller.ts:100,125`, `src/auth/auth.service.ts:710-730`, `zwanga-admin@c1cb057/app/(admin)/settings/page.tsx:124-134` et `zwanga-admin@1c769b7/lib/features/auth/passwordChange.ts`.

## C4 — Réserver pour un invité expose une action indisponible

**Bloquant pour la fonctionnalité invitée.** Le mobile `cf1780f` propose « Pour un invité » sur les publications éligibles d’après le type de trajet et la condition KYC. Les deux créations peuvent transmettre `guestPassenger`. L’ancienne API renvoie 400 sur ce champ inconnu. La nouvelle API le valide, puis la fonction de création renvoie **503 GUEST_RIDES_UNAVAILABLE** quand l’option est absente, comme dans la définition API 53. Le parcours sans invité passe le même contrôle.

Le modèle ECS préparé ne contient ni `GUEST_RIDES_ENABLED` ni `ZWANGA_PUBLIC_WEB_URL`. La valeur par défaut prévue pour le site est `https://zwanga-app.com`. Le dossier `zwanga-web/app/invite/` est localement non suivi par Git. Sa livraison publique reste à prouver. Masquer les deux entrées côté mobile jusqu’à ce que le backend, la page, les canaux et le code d’accès à usage unique soient testés ensemble. Éviter d’activer l’option dans cette livraison.

Preuves dans `zwanga/features/trip-detail/TripDetailActionsFooter.tsx:49,250-259`, `zwanga/hooks/trip-detail/useTripBookingSubmission.ts:300`, `src/trip-requests/guest-passenger.ts:27-39` et `src/guest-rides/guest-origin.ts:17-27`.

## C5 — Les tickets longs perdent une partie de leur historique à l’écran

**Priorité moyenne, écart présent même dans l’admin local récent.** L’ancienne API chargeait toutes les relations du ticket. Le candidat renvoie les 50 derniers messages par défaut, au maximum 100 sur une demande explicite, et un `nextCursor`. Les clients examinés demandent le détail avec l’identifiant seul. L’admin affiche directement `ticket.messages`. Les messages plus anciens restent en base et peuvent être invisibles.

Ajouter dans les écrans concernés une action « Charger les messages précédents » qui renvoie `before=nextCursor` et préserve l’ordre sans doublon. Contrôler aussi les champs de saisie. Une réponse de 4 000 caractères passe les deux validations, 4 001 passent l’ancienne et produisent un 400 sur la nouvelle.

Preuves dans `6520221:src/support/support.service.ts:602`, `src/support/ticket-message-page.ts:12-51`, `src/support/support.service.ts:656-667`, `src/support/dto/support-ticket.dto.ts:56,149`, `zwanga-admin/lib/features/support/supportApi.ts:185`, `zwanga-admin/app/(admin)/support/page.tsx:415-418` et `zwanga/store/api/supportApi.ts:82-103`.

## C6 — Changements de règles à expliquer aux clients

| Parcours | Comportement à vérifier |
| --- | --- |
| PIN, Google et Apple | Un changement réel de téléphone passe par le support. Les variations de format d’un même numéro restent acceptées. Après récupération du PIN, les identifiants sociaux sont effacés. Une correspondance par email seule peut retourner `OAUTH_ACCOUNT_LINK_REQUIRED`. Proposer la connexion habituelle ou la récupération du PIN. Voir `src/users/users.service.ts:349-372` et `src/auth/auth.service.ts:549-551,1162,1527`. |
| SMS publics | `OTP_PUBLIC_COUNTRY_CODES` absent donne uniquement +243. Les contrôles locaux ont accepté un numéro de test RDC et refusé un autre indicatif en 400. La vérification à l’inscription reste facultative par défaut. Voir `src/otp/public-otp.policy.ts:6-17` et `src/auth/auth.service.ts:1640-1654`. |
| Partenaires | Les candidats au parrainage exigent deux fragments distincts et six caractères cumulés, avec trois pages au maximum. La version Git du portail valide deux caractères par fragment. L’adaptation existe dans le fichier local modifié `zwanga-partner/components/field-requests.tsx:71-75`. Vérifier sa livraison. Voir `src/partners/field-requests.service.ts:29-48`. |
| Trajets et messagerie | Le retrait d’une publication conserve l’historique, refuse les réservations ou règlements protégés et les trajets déjà démarrés. Proposer le flux d’annulation. Le chat direct exige une réservation commune éligible. Voir `src/trips/trip-publication.repository.ts:24-50`, `src/trips/trip-lifecycle.policy.ts:15-32` et `src/chat/chat.service.ts:763-778`. |
| Notifications | Les limites 25 et 40 utilisées par le mobile historique sont acceptées. Au-delà de 100 le nouveau DTO renvoie 400. Voir `src/notifications/dto/notification.dto.ts:5-23`. |
| Paiement | FlexPay reste le canal à conserver. Le callback public renvoie désormais `{ received: true }` après traitement. Vérifier les outils qui lisaient le corps historique. La validation de format de l’URL a réussi. Le prestataire réel et son accusé de réception métier restent à tester hors production. Voir `src/payments/payments.controller.ts:44-51` et `src/config/payment.config.ts:23-45`. |

## ECS, BullMQ et migrations

- **Préparation du proxy réussie.** Le contrôle local `infra-aws/scripts/assert-http-task-environment.cjs` échoue avec la définition active 52 et réussit avec la 53. Les deux plages injectées dans la 53 correspondent aux deux sous-réseaux de l’ALB au contrôle. L’API actuelle fonctionne avec la 52. La nouvelle image refuserait de démarrer avec ce modèle (`src/common/trusted-proxy.ts:8-14`). Le workflow lit la dernière définition de la famille et contrôle le proxy avant inscription. Recontrôler ce modèle au moment de publier.
- **Sondes.** L’ALB vise `/health/live`, avec le sélecteur HTTP 200–399. Cette route ne teste ni la base ni Redis. `/health` vérifie les dépendances et certains objets financiers, sans couvrir les 18 migrations. Contrôler les deux routes et l’historique TypeORM (`src/health/health.controller.ts:18-54`).
- **Paramétrage observé.** API `BULLMQ_ENABLED=false`, worker `true`. `STORE_IMPORTS_BULLMQ_ENABLED=false` sur la définition 53, `STORE_MANAGEMENT_ENABLED=true`, `STORE_SYNC_ENABLED=false`. Le worker exécute ses sept files, y compris les tentatives de traitement des imports manuels. Les crons de repli API restent actifs. Ne pas coupler la livraison à un changement de ces drapeaux. Le mode de synchronisation automatique des stores reste arrêté. Voir `src/store-management/store.scheduler.ts:15-20`, `store.worker.ts:41-45,83-104`, `src/background-jobs/jobs.catalog.ts:2-10` et `jobs.handlers.ts:22-35`.
- **Autres indicateurs.** SMS marketing et obligation du proxy API activés, URL du proxy et clé de calcul d’itinéraires référencées dans les modèles API et jobs. Archivage KYC et arbitrage admin Didit désactivés. Dépôts, retraits et remboursements pawaPay désactivés. Conserver ces réglages. Le verrouillage npm passe d’Axios 1.20.0 à 1.23.0. Les contrôles de transport exécutés avec cette dernière version sont simulés.
- **Schéma.** Le registre du code passe de `1780000164000` à `1780000182000`. La migration `1780000168000` réutilise `zwanga_pro_immutable()` de `1780000137000`. Le premier essai sur schéma minimal sans cette fonction a échoué avec `42883`. Après inclusion de la définition historique exacte, les 18 migrations passent. La migration `1780000172000` remplace et valide la contrainte de cohérence entre rôle et conducteur dans la même transaction. Une incohérence ou une attente de verrou peut bloquer le déploiement. Les groupes d’index `1780000174000` et `1780000182000` utilisent la construction concurrente.
- **Reprise.** Le lanceur de production possède un verrou de session et une échéance globale de huit minutes. Les migrations précédentes peuvent rester validées en cas d’échec. Certaines refusent explicitement le retour arrière, dont `1780000166000` et `1780000167000`. Conserver les changements de schéma compatibles, vérifier les objets et reprendre en avant après diagnostic. Ne pas lancer un retour arrière SQL global (`src/database/migration-lock.ts:7-31`, `src/database/run-migrations.ts:6-28`).

## Contrôles de données à effectuer avant livraison du lot corrigé

SQL en lecture seule testé sur le schéma synthétique avant et après migrations. À exécuter de préférence sur une restauration récente puis à contrôler au moment de la livraison. Ces comptages donnent une borne de revue, sans conclure qu’un trajet est vide ou payable. Le nombre de migrations en attente dépend de l’historique réel. Tout résultat inattendu, y compris un délai dépassé, appelle une vérification.

```sql
BEGIN TRANSACTION READ ONLY;
SET LOCAL statement_timeout = '10s';
SET LOCAL lock_timeout = '1s';
SET LOCAL TIME ZONE 'UTC';

SELECT max("timestamp") AS derniere_migration,
       count(*) FILTER (WHERE "timestamp" BETWEEN 1780000165000 AND 1780000183000) AS deja_appliquees
FROM public.typeorm_migrations;

SELECT EXISTS (
  SELECT FROM pg_trigger WHERE tgrelid = 'public.trips'::regclass
    AND tgname = 'zwanga_trip_expiry_transition' AND tgenabled IN ('O','A')
) AS protection_expiration_active;

SELECT to_regprocedure('public.zwanga_pro_immutable()') IS NOT NULL AS fonction_credit,
       to_regclass('public.payment_settlement_jobs') IS NOT NULL AS file_paiements;

SELECT count(*) AS roles_incoherents FROM public.users
WHERE "isDriver" IS DISTINCT FROM (role::text = 'driver');

SELECT count(*) FILTER (WHERE status = 'upcoming' AND "startedAt" IS NOT NULL) AS pauses_possibles,
       count(*) FILTER (WHERE status = 'ongoing'
         AND coalesce("startedAt", "departureDate") < LOCALTIMESTAMP - interval '5 hours') AS en_cours_plus_de_5h,
       count(*) FILTER (WHERE status = 'ongoing'
         AND coalesce("startedAt", "departureDate") < LOCALTIMESTAMP - interval '24 hours') AS en_cours_plus_de_24h
FROM public.trips WHERE "expiredAt" IS NULL AND status IN ('upcoming','ongoing');

SELECT count(*) AS interruptions_a_verifier
FROM public.driver_trip_interruption_requests i
JOIN public.trips t ON t.id = i."tripId"
WHERE i.status = 'confirmed' AND t.status = 'upcoming' AND t."expiredAt" IS NULL;

SELECT count(*) AS tickets_longs FROM (
  SELECT "ticketId" FROM public.support_ticket_messages
  GROUP BY "ticketId" HAVING count(*) > 50
) AS fils;
ROLLBACK;
```

Le scénario de départ attendu si la base suit exactement la version en service est `1780000164000`, zéro migration du nouveau lot enregistrée, deux prérequis présents et zéro rôle incohérent. Après passage du lot corrigé, attendre 19 migrations du lot, un dernier horodatage de `1780000183000` et `protection_expiration_active=true`. Examiner aussi les index invalides après toute interruption de construction concurrente.

## Contrôles réalisés et limites

| Contrôle | Résultat |
| --- | --- |
| Analyse statique TypeScript des contrôleurs Nest, alias développés | 100 à 106 contrôleurs, 802 à 857 couples méthode et chemin, 55 ajouts, aucune suppression détectée. 19 différences sur les décorateurs de méthode observés. Les gardes hérités, règles métier et formats de réponse demandent un contrôle distinct. |
| Rejeu de contrats synthétiques avec le `ValidationPipe` Nest | Les deux formats de téléphone, réservation simple et négociée, demande simple et ciblée, confirmation d’interruption et corps de sortie anticipée passent les deux versions. Les refus invités, support, finance et préfixe SMS sont détaillés plus haut. Il s’agit de contrôles ciblés du DTO et de certaines fonctions métier. |
| Vérification TypeScript de production | `tsc --noEmit --incremental false -p tsconfig.build.json` réussi avec Node 24.22.1. |
| Architecture, dépendances et politiques de déploiement | 76 contrôles réussis. |
| PostgreSQL 18 et PostGIS isolés | 9 suites, 179 tests réussis après reprise hors des restrictions du premier lancement des clusters locaux. Paiements simulés, documents, marketing, interruptions, devis, expirations, baux, invités et migrations de courses. |
| Redis temporaire et BullMQ | 8 tests réussis sur une instance isolée avec `test/run-background-jobs-redis.cjs`. |
| Authentification, OTP, configuration, démarrage du worker et support | 12 suites, 242 tests réussis. |
| Proxy OTP et transport marketing simulés | 2 suites, 8 tests réussis. |
| Répétition supplémentaire sur PostgreSQL temporaire | 18 migrations du registre exécutées, zéro à la relance. Une écriture au format antérieur de réservation conserve `isGuestRide=false`. Quatre cas de sélection et les deux refus de devis ont été vérifiés. |

**Total des suites ciblées et contrôles automatisés — 513 réussites.** La répétition du lot complet repose sur un schéma réduit, les types et les dépendances nécessaires, sans données client. La volumétrie, les éventuelles dérives de schéma, les migrations hors registre et les verrous de la base réelle restent inconnus. La suite Jest complète, la construction de l’image ARM64, les tests de charge, les appareils physiques, le parcours Vercel authentifié et les appels réels aux prestataires n’ont pas été rejoués dans cette comparaison.

## Ordre de livraison proposé

1. Confirmer les contrôles de données, la stratégie de transition C1–C2 et la restauration hors production. Vérifier les versions des portails et la visibilité des actions invitées.
2. Préparer le candidat de fusion sur la véritable branche `release`. Rejouer les tests CI complets sur ce candidat. Contrôler le journal d’infrastructure et la définition API la plus récente, équivalente à la 53 pour le proxy.
3. Exécuter une seule tâche de migration avec l’image épinglée. Attendre la fin effective et vérifier l’historique. Arrêter la livraison en cas d’écart. Le workflow prévoit ensuite le worker, puis le service API (`.github/workflows/deploy.yml:181-299`).
4. Vérifier le digest du worker et des deux API, les deux sondes et la connexion de comptes de recette. Contrôler la création et la consultation des réservations personnelles, les demandes, le chiffrage d’arrêt et la reconnexion admin. Surveiller au moins deux cycles d’expiration de cinq minutes, les 400/403/409/503 par route, les paiements à revoir et les notifications en double. Comparer les erreurs au niveau antérieur.
5. En cas d’incident, suspendre les actions touchées et examiner les révisions API et worker séparément. Un retour automatique de l’API ne remet pas à lui seul l’ancien worker. Conserver les données post-migration et vérifier les écritures produites avant toute décision de reprise.
