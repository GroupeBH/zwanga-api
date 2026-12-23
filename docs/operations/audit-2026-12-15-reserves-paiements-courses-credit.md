# Suite d’audit — paiements, courses, crédit et notifications — 15 décembre 2026

## Suivi courant — N39 : interface admin raccordée localement

Rubrique `Gestion du crédit → Retours et revue financière` dans `zwanga-admin`,
avec file des dossiers (approbations non exécutées incluses), anciens retours sans
dossier, détail et historique paginés. Les propositions utilisent des FC explicites
convertis sans flottants ; les décisions portent sur la révision et la proposition
consultées. La cloche ouvre le dossier par UUID validé ; aucun CSS modifié.

Le backend ajoute `refundRead/refundWrite` à l'accès et des permissions par dossier :
auditeur en lecture seule, bénéficiaire exclu, seconde décision indépendante,
approbation impossible si le proposant est désactivé ou les données obsolètes.
Les gardes serveur sous verrou restent l'autorité. Double clic, confirmation
devenue périmée, refus 403/409 et réponse réseau perdue sont couverts. Une réponse
ambiguë conserve le même identifiant/contenu en mémoire ; aucun nouvel essai automatique.

Vérifications de ce lot : **36 tests backend** (22 PostgreSQL/HTTP isolés,
9 règles de montants, 5 architecture financière), **32 contrôles d'architecture
globaux**, TypeScript backend et admin réussis. Contrôle TypeScript incluant
les tests et ESLint avec types ciblé : aucune erreur ni alerte. Tests admin
dédiés : **23 réussis**, comprenant interactions simulées et échappement au rendu React.
Suite admin étendue finale : **430 tests réussis sur 58 fichiers** (`tests` et
`lib`, exécution séquentielle), sans tests ignorés.

**Réserves :** pas de recette visuelle avec deux sessions administrateurs réelles,
pas de livraison push réelle ni de déploiement. `approved_pending_execution` reste
explicitement sans effet financier. L'exécuteur compensatoire, le contrôle détaillé
de provenance/moyen de restitution et les règlements partenaires restent ouverts ;
aucune mise à jour directe des soldes n'a été ajoutée. Migration `1780000168000`
toujours requise avant déploiement du backend, sans nouvelle migration dans ce lot.
[Parcours et recette](../finance/credit-refund-reviews.md).

## Lot précédent — N39 : revue backend implémentée, exécution financière encore réservée

Le module dédié `financing/refunds` crée désormais un dossier unique et durable
avec chaque retour/refus, dans la transaction de livraison. Il ajoute une file
et un historique paginés, des alertes via l'outbox existante et une reprise
contrôlée des anciens cas sans dossier. Les habilitations financières sont
relues en base, y compris sur rejeu et après attente des verrous.

Une proposition contient des montants explicites en centimes CDF et une
justification. Un second responsable, distinct du proposant, de l'auteur du
retour/ouverture et du conducteur bénéficiaire, décide. Les propositions et
décisions sont immuables ; une nouvelle proposition invalide l'approbation
courante sans effacer l'historique. Les montants ne peuvent dépasser les fonds
provenant du conducteur et la dette restante ; subventions et remises ne sont
pas assimilées à des fonds payés par lui. Une modification des écritures ou du
contrat impose une nouvelle proposition.

**Limite volontaire et visible :** `approved_pending_execution` ne rembourse
rien et n'efface aucune dette. La suspension reste active. L'interface admin et
l'exécution compensatoire idempotente restent à raccorder ; les virements
fournisseurs externes ne sont pas implémentés ici. N39 n'est donc pas déclaré
entièrement clos. L'alerte est vérifiée en outbox, pas sur un téléphone réel.

Le retour prend les verrous dans le même ordre que le recouvrement. Le worker
recontrôle aussi le statut et la livraison après verrouillage du contrat, pour
ne pas prélever à partir d'une sélection périmée. Un prélèvement validé avant
le retour est conservé, puis pris en compte dans le dossier de revue.

Vérifications locales : **108 tests PostgreSQL isolés** (20 nouveaux tests de
revue, 46 de financement et 42 de recouvrement), **30 tests de règles et
d'architecture financière**, **32 contrôles d'architecture globaux** réussis.
TypeScript build sans émission réussi ; contrôle ciblé incluant les nouveaux
tests et ESLint avec types ciblé réussis (aucune erreur ni alerte). La première
compilation plafonnée à 850 Mio a manqué de mémoire ;
la reprise séquentielle à 1000 Mio a réussi. Aucun test de charge ni appel
prestataire, aucun démarrage de l'application habituelle, aucun déploiement AWS.

Migration additive **1780000168000** appliquée uniquement aux bases jetables,
à appliquer avant le nouveau backend. Pas de nouvelle variable d'environnement.
Les anciens cas et ceux produits par une ancienne API durant un déploiement
progressif doivent être repris via le backlog, pas par une mise à jour de masse.
[Procédure, contrat API et réserves](../finance/credit-refund-reviews.md).

## Lot précédent — N46 corrigé localement ; revue complémentaire N39

### Journaux HTTP et WebSocket

- `src/common/interceptors/logging.interceptor.ts` transmet désormais un objet
  d'événement en premier argument de `log/warn/error`. Nest conserve son contexte
  textuel ; Winston conserve les champs au niveau de l'événement au lieu de les
  prendre pour un contexte ou une trace. Le chemin WebSocket du même intercepteur
  emploie la même convention.
- `src/common/logger/logger.formats.ts` contient les formats console et JSON
  auparavant déclarés directement dans le module. La configuration réelle les
  utilise ; niveau de filtrage, destinations, rotation des fichiers et structure
  de ligne restent inchangés. Ce n'est pas une migration de tous les journaux
  du projet en JSON intégral, ni la correction globale de tous les autres appels
  de log à arguments multiples.
- La politique de sécurité conserve le masquage existant des URL sensibles et
  des paramètres, l'exclusion des corps HTTP/chat et des en-têtes d'autorisation,
  l'absence de double erreur sur upload interrompu, les niveaux 4xx/5xx et
  l'échantillonnage des positions GPS. Aucun log du corps n'a été ajouté pour
  remplacer les métadonnées perdues. Les tests ne prétendent pas établir un
  masquage universel de tout secret arbitraire dans chaque service du projet.

Preuves : **63 tests Jest ciblés**, dont 12 sur la chaîne réelle
`LoggingInterceptor → Logger Nest → WinstonLogger → formats de transport`, avec
des flux en mémoire, sans créer de fichier journal ni joindre de service externe.
Tests de 201/409/401/503/500, chemin d'erreur et trace, conservation des objets
retournés/levés, seuil `warn`, contrôles anti-injection de ligne et événements WS.
**32 contrôles d'architecture et TypeScript sans émission passent également.**
ESLint syntaxique/formatage est contrôlé séparément ; ESLint avec analyse de types
n'a pas été relancé après la limite mémoire rencontrée au lot précédent
(environ 1,1 Gio libres lors de ce lot). Aucune validation CloudWatch, AWS ou
appareil n'est revendiquée. Aucune nouvelle variable ni migration.

Le script `audit-open-reserves-20261215.cjs` ne conserve plus une reproduction
du mauvais appel `warn` comme s'il décrivait encore l'intercepteur courant.
N46 est désormais couvert par les tests de transport ; les 15 autres contrôles
synthétiques du script restent distincts des tests PostgreSQL et de production.

### N39 — état revérifié, non corrigé par ce lot

- `CreditDeliveryService.execution` relit le contrat sous verrou, autorise le
  fournisseur/opérateur habilité, passe la livraison à `returned/rejected`,
  écrit `execution_updated` et notifie le conducteur. La réponse contient
  `financialReviewRequired`, mais cela n'ouvre aucun dossier de revue durable.
- La collecte (`trip-credit-repayment.worker.ts:105`) et le paiement portefeuille
  (`credit-wallet-payments.service.ts:37`) continuent d'exclure ces états. Aucune
  dette n'est effacée ; la suspension peut toutefois rester sans arbitrage.
- Le reporting `CreditReportingService.overview` expose agrégats, rapprochement
  et retards, mais pas de file dédiée aux retours/refus. Il ne faut donc pas
  considérer le seul booléen HTTP comme une prise en charge par la finance.

Le prochain lot doit respecter les décisions déjà documentées dans
`docs/zwanga-pro-integration.md` : module `refunds` dédié, dossier créé de façon
idempotente dans la transaction de retour/refus, visibilité et alerte pour les
responsables habilités, proposition motivée avec montant explicite, validation
par une personne distincte et écritures compensatoires sous contrôle. Les
virements fournisseurs restent externes avec preuve/rapprochement, dans
`partner-settlements`. Ni retour fournisseur, ni expiration de délai, ni simple
clic de revue ne doit déclencher seul un remboursement ou effacer la dette.
Les cas déjà retournés doivent faire l'objet d'une reprise contrôlée et les
concurrences retour/recouvrement/arbitrage de tests PostgreSQL isolés. Aucun de
ces nouveaux parcours financiers n'a été activé ou simulé comme étant terminé.

## Suivi courant — N44/N45 corrigés localement, sans déploiement

### Activation financière d'un document retourné (N44)

`credit-activation.policy.ts` limite l'exception d'avance documentaire aux états
`pending/processing`, avec autorisation booléenne explicite. `delivered` conserve
son comportement normal ; `returned`, `rejected` et les états inconnus ne passent
pas par cette exception. Les autres garde-fous (rôles, acompte, mandat, KYC)
restent inchangés. Le service applique la règle après la relecture verrouillée
du contrat, avant échéancier, journaux financiers et notifications.

Les tests vérifient livraison → retour → activation refusée, refus documentaire,
équipement non livré/retourné, rejeu des mutations et absence d'effets financiers
sur refus. Le retour qui détient le verrou en premier gagne contre une activation
ayant déjà lu l'ancien état livré : après attente, cette activation répond 409.
Les avances documentaires encore valides restent possibles et idempotentes.

**N39 reste ouvert** : un retour après activation demande son propre arbitrage
financier et sa file de revue. Ce lot ne modifie pas cette décision produit,
ne régularise pas d'anciens contrats et ne déclenche aucun remboursement.

### Suivi de livraison Expo après expiration d'une invitation (N45)

La sélection des reçus ne dépend plus de `isActive`. Les limites existantes
restent : notifications suivies par clé d'événement ou type critique, statut
`sent`, ticket Expo, attente de 15 minutes depuis la dernière modification,
fenêtre de création de 24 h, lot de 100 et sélection `SKIP LOCKED`.

Chaque prise en charge reçoit un identifiant unique dans le marqueur existant.
Les anciennes prises en charge `EXPO_RECEIPT_CHECKING` restent récupérables après
le délai. Les résultats sont enregistrés par mise à jour conditionnelle liée
à l'identifiant, au ticket, au statut et au marqueur courant. Seuls les champs
de transport/reprise changent : ni `isActive`, ni `isRead/readAt`, ni le contenu,
ni le jeton enregistré dans la notification ne sont réécrits par une copie ancienne.
Timeout ou reçu absent relâchent uniquement cette prise en charge. Une réponse
obsolète n'écrase pas un ticket plus récent ni un résultat déjà enregistré.

Un reçu `DeviceNotRegistered` conserve un échec permanent ; la suppression du
jeton de compte est conditionnée au jeton effectivement refusé et à la prise
en charge encore détenue. Les reprises habituelles restent limitées aux
notifications actives et pertinentes : aucun renvoi d'une invitation expirée.
La requête HTTP reste hors transaction SQL. La règle des 40 secondes et les
contrôles d'acceptation des offres ne changent pas.

### Preuves locales de ce lot

| Vérification | Résultat |
| --- | --- |
| Règles d'activation, politiques et architecture financière Jest | 41 tests réussis |
| Service de notifications, prises en charge push et résultats Expo Jest | 44 tests réussis |
| Parcours financiers sur PostgreSQL isolé | 46 tests réussis, dont 7 scénarios N44 |
| Reçus Expo sur PostgreSQL isolé | 11 tests réussis |
| Architecture du projet | 32 contrôles réussis |
| `tsc --noEmit --incremental false -p tsconfig.build.json` | Réussi |
| ESLint syntaxique et formatage des cinq nouveaux fichiers TypeScript | Réussis, sans erreur ni avertissement |
| ESLint avec analyse de types | Non validé : limite de mémoire Node de 1 000 Mio atteinte ; le contrôle syntaxique ne le remplace pas |
| Reproductions synthétiques du script d'audit | 16 contrôles réussis ; N46 y reste une reproduction de défaut, pas un correctif |

Les scénarios Expo couvrent la désactivation métier réelle par SQL, sa concurrence
avec un reçu OK/erreur/absent/timeout, le jeton remplacé, les lots concurrents,
le plafond de 100, les baux abandonnés et le refus d'une réponse d'un ancien worker.
Une fixture a d'abord échoué faute de table dispatch (gérée par migration, pas
par entité) ; elle applique maintenant la migration réelle dans la base jetable.
Les migrations et données habituelles n'ont pas été touchées. Un avertissement
de dépréciation `pg` sur des requêtes concurrentes d'un même client apparaît
pendant la suite ; il n'est pas un échec de ces tests et reste à traiter séparément.

Aucune nouvelle variable ni migration applicative dans ce lot, aucun accès
production, aucun push réel. Le statut Expo ne certifie ni l'affichage ni la
sonnerie sur un appareil. Aucun rattrapage au-delà de la fenêtre de 24 h n'est
effectué. L'exposition en production, N46 et les autres réserves de l'audit ne
sont pas clôturés par ces validations locales.

## Suivi courant — N5/N17 : récupération contrôlée et file de revue, local uniquement

Le backend propose désormais un chemin de récupération pour un dépôt FlexPay
sans commande enregistrée, ainsi qu'un état de revue durable pour les dossiers
insolubles. Les descriptions « ouvert » plus bas sont les constats historiques,
à lire avec ce suivi. Ce lot ne résout pas les autres réserves de l'audit.

### Garanties financières

- Le numéro fourni par un callback public ou un super-admin reste un **indice**.
  Le backend interroge FlexPay avec ses propres identifiants et exige un code
  de vérification réussi, la référence marchande exacte, le numéro exact, le
  montant et la devise. La variante où `reference` contient seulement le numéro
  prestataire ne permet **pas** de lier une commande inconnue : elle ne prouve
  pas à quel paiement marchand elle appartient. Aucun nouveau point d'API
  FlexPay n'est supposé ; le client `checkTransaction` existant est réutilisé.
- La preuve est revérifiée sur la ligne courante sous verrou ; la contrainte
  unique du numéro FlexPay interdit son attribution à deux paiements. L'appel
  HTTP précède la transaction SQL. La liaison seule ne modifie aucun statut
  financier ; la vérification et le règlement habituels suivent. Les retraits
  ne peuvent pas emprunter ce nouveau parcours de dépôt.
- Timeout, réponse ambiguë ou référence marchande absente : aucun crédit ni
  liaison forcée. La revue/support demeure nécessaire. Il n'y a jamais de
  réémission du débit, même si la réponse d'initiation a été perdue.

### Rapprochement borné et reprise

- Maximum de **12 tentatives par révision** ; un dossier hérité ou un traitement
  interrompu ayant déjà épuisé ce budget passe en revue sans nouvel appel.
  Sans commande, la revue intervient lors d'un passage après **15 minutes**
  d'ancienneté (le délai entre passages conserve le backoff, plafonné à 15 minutes).
  Une erreur de vérification/règlement n'est jamais assimilée à un paiement échoué.
- Le lot réclame au plus trois dossiers FlexPay et deux PawaPay, avec une voie
  séquentielle par prestataire, exécutées en parallèle. Ce sont des bornes **par
  processus/passage**, pas un limiteur global ; le passage attend encore ses deux
  voies. Les baux SQL empêchent deux processus de traiter la même ligne.
- `reviewRequiredAt`, `reviewReason`, événements SQL durables et journal
  `PAYMENT_REVIEW_REQUIRED` rendent les cas identifiables sans payload personnel.
  Aucun email/push opérateur ni nouvelle alarme CloudWatch n'a été activé.
- Un changement effectif de statut/commande/prestataire incrémente la révision
  via les triggers existants et réouvre le travail. Le nouveau trigger réinitialise
  alors le budget de tentatives et la revue. Un ancien ACK ne peut pas clôturer
  cette nouvelle révision, ni reprendre un bail déjà réattribué.
- Pour une reprise opérateur, la révision consultée doit toujours être courante
  et aucun bail actif ne doit exister. L'identité du super-admin est relue en base
  et enregistrée en transaction ; aucun changement de montant, statut ou téléphone.

### Contrat API pour le back-office

Toutes ces routes exigent un super-admin actif ; aucun nouveau privilège d'admin
simple. UUID, types, longueurs, pagination et champs inconnus sont contrôlés.

| Route (préfixe `/api/v1`) | Usage |
| --- | --- |
| `GET /admin/payments/reviews?page=1&limit=25` | Dossiers en revue, au plus 100 par page ; références, statut et motif, jamais téléphone ni réponse prestataire brute. |
| `POST /admin/payments/:id/reconcile` avec `{}` | Contrat historique conservé : vérifier/régler l'opération existante, sans nouvel envoi. |
| Même route avec `{ "orderNumber": "NUMERO_CONFIRME_PAR_LE_PRESTATAIRE" }` | Vérifier l'indice puis lier uniquement si la preuve stricte correspond. |
| `POST /admin/payments/:id/review/resume` avec `{ "revision": 3 }` | Remettre le dossier consulté en file et auditer l'acteur ; ne signifie pas « paiement réussi ». |

Complément local du 15 décembre : l'onglet **Paiements → Paiements à revoir** est
raccordé dans `zwanga-admin`, avec saisie de l'indice pour les seuls dépôts FlexPay
sans commande, confirmation explicite et reprise liée à la révision. 108 tests
admin ciblés et TypeScript réussis ; recette navigateur encore à faire. Le filtre
et l'alarme CloudWatch vers le SNS existant sont préparés et validés localement,
**non appliqués**. Le signal ne surveille pas le stock non résolu et n'est pas
rétroactif ; continuer la revue régulière des dossiers. Ne pas lancer des reprises
en masse à l'aveugle. [Procédure opérateur](../finance/payment-reconciliation-review.md).

### Livraison et validation

1. Migration additive **`PaymentReconciliationReview1780000167000`**, enregistrée
   dans le catalogue : colonnes de revue, journal SQL, triggers. Exécution en
   transaction avec délais de verrou 5 s et de requête 30 s. Aucune reprise des
   montants ou des paiements historiques. Le retour arrière destructif est refusé.
2. Appliquer la migration **avant les nouvelles API**, qui portent actuellement
   le cron financier `PaymentReconciliationService`. Ce lot ne déplace pas les
   règlements dans BullMQ et ne change pas son module worker.
3. Les lignes en revue ont une échéance SQL infinie ; le trigger protège cette
   échéance même contre un ancien ACK pendant le déploiement progressif. Garder
   le schéma et le journal lors d'un retour arrière applicatif. Les anciennes
   API ne proposent pas les nouvelles fonctions de revue.
4. Après livraison autorisée, vérifier la liste des revues et raccorder la
   supervision opérateur. Confirmer le format réel de `checkTransaction` avec
   une preuve prestataire expurgée ; **ne jamais relâcher la référence marchande
   requise pour faire passer un dossier**.

Validation locale : **256 tests unitaires/HTTP sur 10 suites**, **37 scénarios
PostgreSQL sur 3 suites** (15 nouveaux et 22 existants), **32 contrôles
d'architecture et 2 politiques CI**. Les anciennes fixtures SQL exécutent aussi
la nouvelle migration ; `AUDIT_TEST_POSTGRES_BIN` est déjà activé par les deux
workflows. Cas couverts : callbacks doublés, rejeu étranger, unicité, montant
modifié pendant l'appel, absence de verrou pendant HTTP, revue, budget épuisé,
bail repris, nouvelle révision, pagination et autorisations. Les anciennes
caractérisations N5/N17 ont été retirées du script de sondage au profit de ces
régressions. Le règlement de la nouvelle suite utilise un reçu SQL simulé ; les
anciennes suites financières exercent les services de domaine existants.
TypeScript applicatif sans émission, ESLint ciblé sur les sept fichiers
applicatifs/migration de ce lot et `git diff --check` réussis. Les 16 sondes
restantes du script d'audit restent des caractérisations (certaines reproduisent
un défaut), pas 16 réserves fermées.

Pas de `.env` chargé, de base habituelle modifiée, de prestataire interrogé ni
de paiement/SMS/push réel. Nouveau cluster jetable restreint au loopback et
supprimé après les essais. **Pas de certification en production, sur mobile ou
du format réel de réponse FlexPay.** Aucune nouvelle variable d'environnement.

## Suivi post-audit — correctif N32 et régression N3, local uniquement

**N32 est corrigé dans les sources locales**, pas déployé. La demande
d'interruption conducteur ne persiste plus `dto.coordinates` comme point
tarifaire. Le flux `DriverInterruptionWorkflow.respond` fige, sous verrou
du trajet, la position conducteur enregistrée côté serveur lors de l'accord
du dernier passager. Le point doit être valide, non futur et âgé d'au plus
90 secondes à cet instant. Sans preuve exploitable, la pause reste autorisée,
mais point et horodatage tarifaires restent nuls.

La politique dédiée `src/trips/driver-interruption-evidence.ts` lie chaque
devis à la demande, au conducteur, au point et à ses horodatages. La liaison
est contrôlée après le calcul d'itinéraire hors transaction, puis sous verrou
avant la nouvelle décision `stop`. Elle n'est pas ajoutée à la réponse mobile.
Les choix `wait`, la reprise, l'accord de tous les passagers, les places et
la reprise d'un règlement déjà engagé sont conservés. Les nouveaux échantillons
de suivi pendant une pause prolongée ne changent pas le point facturé.

### Compatibilité et livraison

- Migration additive **`DriverInterruptionLocationEvidence1780000166000`** :
  ajout d'un `timestamptz` nullable, sans valeur par défaut ni reprise d'historique,
  avec délais de verrou et d'exécution. Enregistrée dans le catalogue des migrations.
  Exécuter cette migration **avant** les nouvelles API et les nouveaux workers ;
  elle n'a été exécutée ici que sur PostgreSQL jetable.
- Une demande ancienne encore en attente reçoit une preuve serveur à l'accord
  final, si le suivi est exploitable. Une pause ancienne déjà confirmée n'a pas
  cette preuve : aucun ancien devis ne peut alors autoriser une **nouvelle**
  sortie financière. Le tarif existant reste inchangé ; attente/reprise ou
  assistance demeurent nécessaires. Aucun backfill à partir des coordonnées
  historiques du client n'est effectué.
- Un devis non lié, mais associé à une pause disposant d'une preuve valide,
  est remplacé à la prochaine consultation. Le nouvel identifiant doit être
  accepté explicitement : un clic sur l'ancien devis ne valide pas le nouveau.
- Les sorties déjà engagées conservent leur montant et leur reprise de règlement,
  même sans preuve historique. Aucun tarif passé n'est recalculé.
- Le retour à une ancienne version applicative réouvrirait N32. Ne pas supprimer
  la colonne de preuve en production dans un retour arrière ordinaire.
- Aucun changement de variables, de mobile/admin, d'AWS ou de prestataire.

### Tests et limites

- **142 tests unitaires / 10 suites**, incluant fraîcheur/coordonnées, plusieurs
  passagers, devis historiques, autorisations, répétitions, règlement différé
  et compatibilité des tarifs d'interruption et des changements de destination.
- **35 scénarios PostgreSQL isolés / 2 suites** : 10 interruption conducteur,
  25 sortie après refus de destination. Migration montée/descendue/remontée,
  commandes et calcul/applications de prix réels ; distances simulées et
  effets externes bloqués. Le test d'absence de verrou pendant le calcul utilise
  une transaction concurrente distincte avec un délai de verrou de 500 ms.
- **32 contrôles d'architecture réussis**. Les premiers essais SQL croisés ont
  exposé une course de concurrence N3 : la deuxième préparation pouvait lire
  une réservation déjà terminée. Le correctif relit exclusivement le résultat
  déjà validé pour le même passager/réservation/changement, sinon propage l'erreur.
  Un test déterministe vérifie une seule sortie et une seule notification.
- Contrôle TypeScript applicatif sans émission et `git diff --check` réussis
  après le correctif de concurrence.
- ESLint ciblé (politique, workflow et migration) réussi après relance avec
  un tas de 1 536 Mio : la première tentative limitée à 768 Mio avait épuisé
  ce budget. Type de retour du calcul de devis rendu explicite ; pas de
  désactivation de règle de vérification ni de modification de dépendance.

Le suivi enregistré côté serveur n'est toujours pas une attestation matérielle
du GPS ; la falsification du flux de suivi lui-même est un sujet distinct.
Le calcul historique des distances et ses replis ne changent pas. Les deux
téléphones, les écrans mobile/admin, les paiements et la production n'ont pas
été rejoués dans ce lot. **N5/N17 et N44–N46 restent ouverts**, ainsi que les
autres réserves non closes explicitement. Ce lot ne certifie pas tout le projet.

Les sections ci-dessous conservent les constats et validations antérieurs.

## Suivi post-audit — correctif N3 autorisé, local uniquement

Le texte d'audit ci-dessous décrit l'état **avant** ce lot. Le contrôle du point
tarifaire de sortie passager (N3) est maintenant corrigé dans les sources locales :

- La position envoyée dans la requête ou le GPS du passager ne détermine plus
  le prix. Le devis utilise exclusivement `trip.currentLocation`, enregistré
  côté serveur, avec un horodatage valide, non futur et âgé d'au plus 90 secondes.
- Une politique dédiée (`src/bookings/passenger-interruption-evidence.ts`)
  capture les paramètres tarifaires et la position avant le calcul d'itinéraire.
  Après verrouillage trajet → réservation, elle revérifie la fraîcheur, l'ordre
  des échantillons, les points du parcours, les montants, les frais d'attente et
  un déplacement maximal de 100 mètres depuis le devis. Sinon : 409, aucune
  nouvelle dépose, notification ou modification tarifaire enregistrée.
- Les appels d'itinéraire restent **hors transaction**. Le même contrôle couvre
  la confirmation par le conducteur d'un arrêt demandé par le passager : la
  position déclarée dans la demande d'arrêt n'est plus une preuve tarifaire.
- Aucun paiement supplémentaire ni remboursement automatique dans la sortie
  déclarée par le passager ; le montant confirmé côté passager reste requis.
  Dette, exclusion de l'ancien conducteur, recherche de remplacement, outbox,
  contrôles des paiements en cours et des doubles actions sont conservés.
- Sans suivi conducteur exploitable, l'estimation et la validation financière
  de la sortie sont refusées avec un message explicite ; le montant antérieur
  n'est pas remplacé par zéro. **La demande d'arrêt au conducteur reste ouverte**.
  Un enregistrement autonome de sortie avec prix à arbitrer hors ligne n'est
  pas ajouté par ce correctif : ce parcours nécessiterait un état métier et une
  interface spécifiques, pas une baisse arbitraire du montant.

Validation locale : **117 tests unitaires / 8 suites**, **24 scénarios
PostgreSQL jetables / 1 suite** et **32 contrôles d'architecture réussis**.
Le contrôle TypeScript applicatif (`tsc --noEmit --incremental false -p
tsconfig.build.json`) et `git diff --check` réussissent également.
La suite PostgreSQL utilise maintenant les méthodes réelles de préparation et
de calcul du devis, avec seulement les distances Google simulées. Elle rejoue
le faux point de départ, les GPS absent/ancien/futur, les modifications
concurrentes de position/destination/frais, les doubles confirmations et les
paiements en cours. Les trois anciennes caractérisations N3 ont été remplacées
par ces régressions ; le diagnostic des réserves restantes compte **19**
caractérisations, toujours distinctes d'une certification.

Limites : ce point enregistré n'est pas une attestation de GPS matériel ; un
conducteur qui falsifie son suivi relève d'un contrôle distinct. Le calcul
historique des distances et son repli géométrique ne sont pas modifiés ici.
**N32 (interruption initiée par le conducteur), N5/N17 et N44–N46 restent ouverts.**
Aucune migration, variable d'environnement, réécriture de prix historique,
modification mobile/admin, action AWS ou déploiement dans ce lot.

## Conclusion de la passe d'audit, avant le correctif N3

Cette passe confirme que **N3, N5 et N17 restent ouverts dans le code local**.
Elle ajoute **N44**, activation possible d’un financement documentaire après son
retour, et inscrit **N45/N46**, deux défauts de diagnostic des notifications.
Il ne s’agit pas d’une certification du projet ni d’un feu vert de déploiement.

Périmètre : état de travail du backend sur `7416cdd`, **avec les correctifs
locaux non commités**. Lecture de code et contrôles isolés ; aucun changement
applicatif, migration sur la base habituelle, interrogation AWS, envoi
SMS/push, paiement réel ou déploiement pendant cette passe. Les migrations et
écritures de test ci-dessous ne concernent que des bases jetables. Seuls ce rapport, son
lien dans l’audit principal et un diagnostic reproductible sont ajoutés.

Les constats historiques et le suivi des correctifs restent dans
[l’audit du 14 décembre](audit-2026-12-14-securite-fiabilite-robustesse.md).
Les numéros N44 à N46 prolongent sa numérotation ; N45/N46 reprennent des
problèmes déjà identifiés pendant le diagnostic des alertes iPhone, relus ici
dans le code, sans nouvelle interrogation de production.

## Constats vérifiés

### N3 — Élevée — sortie anticipée : le passager fournit encore le point qui détermine le tarif

**Impact :** après un refus de changement de destination, un passager embarqué
peut faire enregistrer un montant réduit en déclarant une position antérieure,
sans validation du montant par le conducteur dans ce parcours.

- `src/bookings/destination-changes/destination-recovery.service.ts:48` vérifie
  les bornes géographiques et la date fournie par le client, puis la ligne 52
  transmet `dto.coordinates` au calcul du devis.
- `src/bookings/bookings.service.ts:806` privilégie ce point sur
  `trip.currentLocation`. Le contrôle géographique de `buildInterruptionPoint`
  ne le compare pas à une position serveur fraîche. La distance routière vers
  ce point est utilisée à partir de la ligne 1172.
- `destination-recovery.service.ts:90` applique le devis. La méthode
  `bookings.service.ts:903` vérifie le paiement en cours et les montants initiaux,
  mais pas l’accord du conducteur ; elle fixe le tarif et passe la réservation
  à `COMPLETED` à la ligne 956. Le parcours conserve ensuite la distinction
  entre déclaration passager et confirmation conducteur.

**Reproduction isolée :** prix initial de 10 000 FC, distance prévue de 10 km,
point déclaré au départ alors qu’une autre position conducteur est enregistrée.
Le devis retient le point fourni et donne 1 500 FC. L’exécution de `choose`
et d’`applyDriverInterruptionFare` avec dépôts simulés enregistre ce montant,
la fin de réservation et la déclaration passager, sans confirmation conducteur.
Les distances sont simulées : aucun itinéraire Google ni paiement réel testé.

**Limites / faux positifs :** il faut être le propriétaire de la réservation,
être embarqué et avoir un changement de destination refusé. Les contrôles
financiers et d’état existants restent actifs ; il ne s’agit pas d’un accès
anonyme ni d’un remboursement automatique démontré.

**Correction recommandée :** séparer la déclaration de sortie en sécurité de
la preuve tarifaire. Utiliser une position conducteur récente enregistrée côté
serveur, vérifier sa cohérence avec le point passager, revalider les données
sous verrou et prévoir un arbitrage lorsque les positions divergent. Ne pas
empêcher un passager de déclarer qu’il est sorti pour raison de sécurité.
Corriger également le chemin symétrique conducteur N32, relu mais non rejoué ici.

### N5 — Élevée — dépôt FlexPay sans numéro de commande : aucune résolution automatique

**Impact :** un débit effectué chez le prestataire peut rester sans règlement
métier si la réponse d’initiation contenant le numéro de commande est perdue.

- `src/payments/payments.service.ts:369` conserve une livraison incertaine en
  attente via `persistFailedInitiation`, sans nouvel envoi automatique.
- `src/payments/payments.service.ts:174` retourne `false` immédiatement si
  `orderNumber` est absent : aucune vérification prestataire n’est tentée.
- `src/payments/flexpay-deposit-evidence.ts:11` refuse également le callback
  lorsque le numéro enregistré est absent, même si référence et numéro candidat
  sont présents dans le callback. Ce contrôle protège contre le rejeu.
- Le parcours opérateur acceptant un numéro candidat dans
  `payments.service.ts:766` est réservé aux retraits conducteur, pas aux dépôts.

**Reproduction isolée :** le rapprochement d’un paiement `pending` sans numéro
retourne `false` sans appeler ni le prestataire ni le règlement. Le contrôle de
callback refuse ce même dossier. Aucun débit réel ni incident client spécifique
n’est établi par ces tests.

**Correction recommandée :** file « à vérifier » et résolution opérateur avec
preuve prestataire vérifiée, référence marchande exacte, montant, devise,
identifiant de commande unique et écriture idempotente. Un numéro reçu par
callback n’est qu’un indice : **ne pas supprimer la protection contre le rejeu**.
L’API de vérification réellement disponible chez FlexPay reste à confirmer
avant de choisir une résolution automatique. Ne pas réémettre un débit ambigu.

### N17 — Moyenne — dossiers insolubles réessayés indéfiniment et mal qualifiés

- `src/payments/payment-reconciliation.service.ts:41` sélectionne les dossiers
  non terminés, sans seuil d’âge ou de tentatives ni état de revue.
- Les lignes 69–72 plafonnent le délai à 900 secondes, mais pas le nombre
  d’essais. La ligne 104 qualifie tout résultat `false` de `PROVIDER_PENDING`,
  y compris un numéro de commande manquant.
- Les deux voies concurrentes prennent leurs tâches dans le même lot : elles
  ne constituent pas un cloisonnement par prestataire.

**Reproduction isolée :** à la tentative 500, un résultat `false` est encore
reprogrammé après 900 secondes, sans clôture ni passage en revue.

**Impact / limites :** bruit d’exploitation et consommation permanente de la
capacité du rapprochement ; risque de retard si les dossiers insolubles
s’accumulent. La saturation réelle n’a pas été mesurée. Les baux SQL,
`SKIP LOCKED` et le contrôle de révision constituent des protections à conserver.

**Correction recommandée :** causes typées (`MISSING_PROVIDER_ORDER`, panne,
refus vérifié, règlement métier en attente), état de revue durable et alerté,
reprise opérateur idempotente. Un dossier non résolu ne doit pas être déclaré
payé ou échoué uniquement parce qu’un nombre d’essais est dépassé.

### N44 — Nouveau, moyenne — un document retourné peut encore être activé financièrement

**Constat historique corrigé localement par le lot N44/N45 ci-dessus ; non déployé.**

**Preuves :**

- `src/financing/fulfilment/credit-delivery.service.ts:103` autorise un retour
  depuis `delivered`, y compris pour un contrat encore `accepted`.
- `src/financing/contracts/credit-contracts.service.ts:154` accepte une livraison
  non effectuée si le produit est un document et si `allowBeforeDelivery` est
  vrai. Le seul état exclu dans cette exception est `rejected`, pas `returned`.
- L’activation met alors le crédit à `active` à la ligne 179 et crée échéancier
  et écritures comptables à partir des lignes 189 et 221.
- À l’inverse, `src/financing/repayments/trip-credit-repayment.worker.ts:105`
  exclut `returned` des prélèvements automatiques. Le paiement volontaire est
  aussi refusé dans `credit-wallet-payments.service.ts:37`.

**Reproduction isolée :** un acteur autorisé active un contrat documentaire
`accepted/returned`, acompte soldé, mandat couvrant l’échéancier et option
`allowBeforeDelivery=true`. La méthode produit `active` et les requêtes
d’écritures comptables. Les témoins `rejected`, équipement retourné et option
désactivée sont refusés ; un document réellement en attente reste activable.

**Impact :** créance active et dette fournisseur comptabilisées pour une
prestation retournée, alors que les chemins de remboursement sont bloqués.
Ce n’est pas la preuve d’un virement fournisseur exécuté : celui-ci a ses propres
contrôles. L’autorisation de l’analyste/financeur reste requise, et l’exposition
dépend de l’existence de contrats avec cette option.

**Correction recommandée :** limiter explicitement l’exception aux états
`pending/processing`, puis traiter un retour par le dossier d’arbitrage prévu
par le produit. Tester l’enchaînement livraison → retour → activation avec les
vraies contraintes SQL. Ne pas effacer de dette ou rembourser automatiquement.
N39, le passage en retour sans file de revue financière, reste distinct et ouvert.

### N45 — Nouvelle entrée, moyenne — les reçus des invitations expirées ne sont plus contrôlés

**Constat historique corrigé localement par le lot N44/N45 ci-dessus ; non déployé.**

- `src/notifications/notifications.service.ts:76` attend 15 minutes avant le
  contrôle d’un reçu Expo ; `claimExpoPushReceipts` impose encore
  `notification.isActive = true` à la ligne 1476.
- `src/trip-requests/dispatch/sequential-policy.ts:4` donne 40 secondes à une
  invitation. `retire-request-invitations.ts:10` désactive la notification quand
  il ne reste pas d’invitation valide, ou quand la demande devient terminale.

Une invitation expirée avant le délai de contrôle sort donc de la sélection des
reçus. La reproduction capture les prédicats de la vraie méthode de sélection ;
elle ne sollicite ni PostgreSQL ni Expo.

**Impact / limite :** perte de visibilité sur les erreurs de livraison et les
jetons invalides. **Ce défaut ne démontre pas à lui seul pourquoi un iPhone n’a
pas sonné.** Le statut de transport, l’affichage et le son sur l’appareil sont
des éléments distincts, non retestés physiquement ici.

**Correction recommandée :** suivre les reçus indépendamment de l’activité
métier, avec une échéance de contrôle et des écritures conditionnelles. Une
notification expirée ne doit jamais être réactivée ou renvoyée par ce traitement.

### N46 — Nouvelle entrée, moyenne — les avertissements HTTP perdent leurs champs dans la console

**Constat historique corrigé localement dans l'intercepteur par le lot N46 ci-dessus ; non déployé.**

- `src/common/interceptors/logging.interceptor.ts:94` appelle
  `logger.warn(message, logData)` ; même forme à la ligne 66.
- L’adaptateur installé `nest-winston` reçoit le deuxième argument de `warn`
  comme `context`, pas comme métadonnées de l’événement.
- `src/common/logger/logger.module.ts:35` transforme ce contexte en chaîne
  `[object Object]` dans le transport console ; les champs ne sont pas repris
  dans les métadonnées restantes. `src/main.ts:167` branche cet adaptateur.

**Reproduction isolée :** l’adaptateur réel, sans transport ni fichier, reçoit
un avertissement synthétique 409. Le champ `statusCode` n’est pas à la racine de
l’événement et le contexte s’affiche `[object Object]`.

**Impact / limite :** statut, durée et motif ne sont pas exploitables correctement
dans ce chemin de journalisation console, compliquant l’analyse d’un refus
d’offre. Cela ne signifie pas que tous les journaux, traces ou fichiers sont
vides. Le chemin `error` mérite son propre test, sa signature étant différente.

**Correction recommandée :** événements structurés compatibles avec l’adaptateur,
contexte textuel stable et tests sur le rendu console final. Conserver le
masquage des secrets et des paramètres sensibles ; ne pas journaliser les corps
des requêtes pour compenser les champs manquants.

## Contrôles positifs et limites de couverture

- **9 scénarios GPS isolés** : positions future, ancienne, imprécise ou absente,
  état incompatible, proximité sans mouvement, déplacement partagé à 50 km/h
  avec échantillons simultanés ou décalés de 4 secondes, séparation de 100 mètres.
  Les refus et confirmations attendus passent avec la configuration par défaut.
  Ce sont des données synthétiques, pas une attestation de GPS physique ni une
  preuve de résistance à deux clients complices. Le trajet manuel F1 reste hors
  de ces contrôles ; ne pas le déclarer sécurisé sur cette base.
- Lecture des achats/acompte/remboursements Zwanga Pro : montants entiers,
  contrôle du propriétaire, clés d’idempotence, contrôles de solde et ordre
  utilisateur → portefeuille → crédit présents sur les chemins examinés.
  `zwanga_asset_wallet_debit` ne débite que les fonds retirables disponibles
  après réserve cash. La première lecture n'exécutait pas PostgreSQL ; le
  complément ci-dessous vérifie ensuite les scénarios SQL existants sur une
  base jetable, sans certifier les chemins non couverts ni la production.
- Les correctifs locaux A1/A2/R1/N13 et les corrections partielles N2/N12/N21
  sont consignés dans le suivi précédent. Ils ne sont pas tous retestés ici et
  ne sont pas réputés déployés. Le plafond M1 de 7 500 FC, déjà rectifié dans le
  suivi, ne doit pas être présenté à nouveau comme absent.

## Vérifications exécutées

Node **24.22.1**, exécutions séquentielles et mémoire plafonnée. Le PC n’avait
initialement qu’environ 270 Mio libres ; les suites lourdes ont d'abord été
différées. Après confirmation de l'utilisateur et mesure de **4,8 Gio libres**,
les tests ciblés ci-dessous ont pu être repris.

| Vérification | Résultat et portée |
| --- | --- |
| Architecture + contrôles proxy/ALB locaux | **34/34 réussis** ; sources et configuration, pas l’infrastructure déployée |
| Compatibilité des dépendances corrigées | **17/17 réussis** ; inclut échanges Socket.IO, gRPC et uploads sur boucle locale ; ce n’est pas un nouveau `npm audit` |
| Diagnostic des réserves | **22/22 caractérisations conformes** ; certaines réussissent précisément parce qu’elles reproduisent un défaut ouvert |
| Hygiène du diff et diagnostic | `git diff --check` et `node --check` réussis ; avertissements Git LF/CRLF, sans erreur de diff |

Diagnostic reproductible : `scripts/security/audit-open-reserves-20261215.cjs`.
Il lit les sources courantes, extrait des méthodes TypeScript sans les réécrire,
les exécute avec dépôts/services simulés, limite les imports autorisés et émet
leurs empreintes SHA-256. Le test N46 utilise l’adaptateur installé sans transport.
Il n’est **pas inclus dans la CI de livraison** : après correction d’un défaut,
sa caractérisation doit être remplacée par un véritable test de non-régression.
Les tests de tarifs ne vérifient pas Google ; les tests de crédit n’exécutent
pas les contraintes, verrous ou déclencheurs PostgreSQL **dans ce diagnostic
de caractérisation**. Les suites SQL existantes sont distinguées ci-dessous.

```powershell
& .\tmp\toolchains\node-v24.22.1-win-x64\node.exe --max-old-space-size=128 scripts/security/audit-open-reserves-20261215.cjs
& .\tmp\toolchains\node-v24.22.1-win-x64\node.exe --max-old-space-size=192 --test --test-concurrency=1 test/architecture/*.test.cjs test/audit-priority-infra.test.cjs
& .\tmp\toolchains\node-v24.22.1-win-x64\node.exe --max-old-space-size=192 --test --test-concurrency=1 test/dependency-security.test.cjs
```

### Complément du 15 décembre — tests repris après libération de mémoire

**149 tests unitaires réussis dans 10 suites** : rapprochement, preuves de
dépôt FlexPay, reprise des recharges, réservation d'achat d'abonnement,
détection d'embarquement, tarifs d'interruption, sortie passager et politiques
de reprise de destination, de commerce et de crédit Pro.

**70 scénarios réussis dans 3 suites PostgreSQL isolées**, sous PostgreSQL
**18.0** local :

- `src/subscriptions/subscription-purchase.postgres.spec.ts` : souscription et
  paiement persistés atomiquement, achats concurrents et rejoués, concurrence
  avec le paiement en jetons, réponse perdue, interruption avant l'appel au
  prestataire, liaison historique incohérente et retour d'initiation tardif.
- `src/financing/tests/pro-credit.postgres.spec.ts` : autorisations persistées,
  migrations de la fixture Pro, consentement, immutabilité des contrats et
  journaux, acomptes, livraisons, recouvrements concurrents, compensation,
  réserve cash, reprise du worker, commerce et rééchelonnement.
- `src/bookings/destination-changes/destination-recovery-postgres.spec.ts` :
  sortie concurrente et idempotente, exclusion de l'ancien conducteur,
  demandes de remplacement, encaissement cash, autorisations et refus des
  états incompatibles. **Le devis est simulé dans cette suite** : elle ne
  prouve pas la fiabilité des coordonnées utilisées pour le calcul tarifaire.

**TypeScript applicatif réussi** : `tsc --noEmit --incremental false -p
tsconfig.build.json`, avec un plafond mémoire de 1 Gio. Ce contrôle ne produit
pas d'artefact de déploiement ; les suites Jest ont compilé leurs propres tests.

Ces exécutions utilisent un environnement de processus minimal, sans lecture
de `.env`, et des clusters créés sur `127.0.0.1` avec un port dynamique. Les
prestataires de paiement, Google, les notifications et S3 ne sont pas appelés.
Les schémas sont des fixtures dédiées ; ce n'est ni une répétition de toutes
les migrations sur une copie de production, ni une mesure de capacité.
Les clusters sont arrêtés et leurs répertoires jetables supprimés par
`IsolatedPostgres.stop()` à la fin des suites.

La première tentative SQL a échoué **avant les scénarios** : `pg_ctl` ne
pouvait pas créer son jeton Windows dans le bac à sable (erreur 87). La relance
autorisée des mêmes suites, hors de cette restriction de processus, réussit
intégralement. Ce blocage de l'environnement n'est pas un défaut métier.

**Les 219 tests de ce complément ne ferment pas N3/N5/N17/N44/N45/N46.**
En particulier, la suite de crédit couvre le rejet documentaire mais pas
l'activation après retour avec `allowBeforeDelivery=true` (N44). Une réponse
de paiement perdue reste volontairement bloquante dans les tests d'abonnement
afin d'éviter un second débit : le rapprochement manuel sécurisé reste à
compléter (N5/N17). Aucun nouveau correctif applicatif n'a été introduit.

## Suite prioritaire

1. **N3/N32** : correctifs locaux ci-dessus ; recette mobile et suivi réel à
   rejouer avant d'affirmer une validation en production.
2. **N5/N17** : backend local implémenté ci-dessus ; preuve FlexPay réelle,
   interface admin de revue et acheminement de l'alerte opérateur à valider.
3. **N44/N39** : cohérence des retours, de l’activation et de la revue financière.
4. **N45/N46** : observabilité des invitations, puis recette réelle sur iPhone.

Les réserves non couvertes dans cette passe restent à traiter, notamment M3/M6,
N31, N4/N14, N6/N7, A3/D3, H1, l’inscription avec preuve du numéro, l’arrêt des
crons et les sujets CI/migrations/rôle PostgreSQL. La revue approfondie KYC,
SMS marketing, exports financiers et fournisseurs Stores n’est pas achevée.
Aucune conclusion d’exhaustivité n’est tirée des résultats ci-dessus.
