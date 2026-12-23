# Relance de l'audit sécurité, fiabilité et robustesse — 16 décembre 2026

## Suivi des correctifs locaux — Codex, 17 décembre 2026

Ce suivi est distinct de l'audit en lecture seule reproduit ci-dessous. Aucun
déploiement, appel de paiement, SMS réel, push ni modification AWS effectué.

- **N47/F1, garde-fous ajoutés** : vérification SQL de fraîcheur et continuité
  des positions (90 s, avance maximale 5 s, marge GPS 100 m + 60 m/s) ; arrivée
  automatique exigeant aussi le passager à 40 m de sa destination, recontrôlée
  dans l'écriture conditionnelle. Les confirmations du conducteur restent
  opérationnelles, mais ne constituent plus seules une autorité de débit.
  Les jetons nécessitent une action de paiement du passager, une déclaration
  passager enregistrée, une dépose anticipée acceptée, un tarif d'interruption
  accepté, ou des positions concordantes récentes des deux participants.
  Sans ces preuves, le paiement reste à confirmer ; un retry ne crée pas de
  débit historique sans autorisation. Aucun ancien booléen « confirmé passager »
  écrit par le conducteur ne suffit à lui seul. Les écritures sont sous verrou.
- **Limite N47** : GPS déclaratif, pas d'attestation matérielle ; la collusion,
  la falsification coordonnée et la preuve de distance réellement parcourue
  restent ouvertes. Les calculs N3/N32 restent des calculs sur télémétrie client
  conservée côté serveur, pas une preuve indépendante du trajet effectué.
- **N48** : tolérance d'horloge cohérente jusqu'à +5 s pour les devis d'arrêt ;
  au-delà, refus de l'évidence. Le contrôle général de fraîcheur rejette aussi
  les horodatages futurs hors tolérance.
- **Durcissement complémentaire de migration** : 166000 exige une transaction
  et ne supprime plus la preuve financière par un retour arrière destructeur.
- **N50** : l'OTP dédié est consommé avant la comparaison de l'ancien PIN ; une
  session seule ne permet plus de sonder les combinaisons via cette route.
- **N53** : précontrôle de la définition ECS candidate avant enregistrement et
  migrations ; `TRUSTED_PROXY_CIDRS` obligatoire, explicite et non global.
  La correspondance avec les sous-réseaux ALB reste une vérification de déploiement.
- **N55** : une proposition ne remplace plus une décision approuvée, contrôle
  sous verrou et permissions de lecture alignées. Réouverture explicite à concevoir.
- **N56** : contrainte ajoutée sans scan des anciennes lignes dans 167000,
  validation dans une nouvelle migration **169000**, transaction séparée (`each`).
  Cela porte ce lot de migrations non livrées à quatre : 166000–169000.

Validations finales de ce lot : **180 tests ciblés** (10 suites), **101 tests
PostgreSQL isolés** (4 suites), **40 contrôles architecture/infra/CI** réussis.
`tsc --noEmit --incremental false -p tsconfig.build.json` et `git diff --check`
réussis. Les tests PostgreSQL couvrent notamment les doubles validations,
la relecture du GPS passager, le refus du débit conducteur, le paiement passager
concurrent et la création de paiements pendant la validation de contrainte.
L'adaptateur portefeuille du nouveau test de capture est simulé ; les verrous,
états de réservation et gains conducteur utilisent réellement PostgreSQL.
La suite globale, les appareils et la production n'ont pas été retestés.

### Complément authentification — 17 décembre 2026

- **N51, correctif local** : retrait du quota brut de 60 appels par 24 h ;
  maintien des quotas IP, du quota court 20/15 min et du compteur progressif
  d'échecs vérifiés. La confirmation d'un reset PIN avec preuve OTP valide et
  non rejouée efface les seules clés de connexion du numéro canonique, y compris
  l'ancienne clé journalière pendant un déploiement progressif. Les demandes
  de code seules, comptes non admissibles, preuves invalides et rejouées ne
  débloquent rien. Les vérificateurs de connexion antérieurs sont neutralisés.
  Un échec Redis pendant ce déblocage borné annule la transaction de changement
  de PIN et conserve la preuve pour réessai. SQL et Redis ne sont pas une même
  transaction : un rollback peut laisser des compteurs déjà effacés, mais
  uniquement pour le compte dont le propriétaire avait prouvé la récupération.
- **N52, messages et raccourci temporel corrigés** : compte absent, sans mot
  de passe, suspendu, inactif ou mauvais secret suivent les mêmes deux lectures
  et une comparaison bcrypt, avec une erreur publique identique par route.
  Un rôle client ne produit plus un message révélateur sur la connexion admin.
  Aucun JWT pour un compte inadmissible, même avec son bon secret.
  **Réserve** : pas de garantie de temps constant entre hashes historiques de
  coûts différents, ni de mesure statistique réseau en production.
- **N60, correctif local** : identifiant Google vide refusé avant SQL, email
  vide/absent refusé avant la recherche par email ; un sujet Google déjà lié
  peut toujours se connecter sans email. Aucune liaison implicite réintroduite.

Vérifications du complément : **373 tests ciblés** (18 suites auth, garde et
changement de PIN), **52 tests Redis/OTP isolés** (3 suites) et **14 tests
PostgreSQL isolés** réussis. Les scripts Redis sont exécutés sur un serveur
jetable ; les tests de transaction SQL simulent Redis. Ces deux validations
ne constituent pas une recette mobile/admin ni une validation de production.
Les **32 contrôles d'architecture**, `tsc --noEmit --incremental false -p
tsconfig.build.json` et `git diff --check` passent également.
Ce complément n'ajoute ni migration, ni dépendance, ni variable d'environnement.
Politique détaillée : [Protection des connexions](../auth/login-protection.md).

### Complément mot de passe admin et sortie anticipée — 17 décembre 2026

- **N64, correctif local** : la vérification de l'ancien mot de passe admin
  utilise le compteur progressif et le bail Redis communs à la connexion.
  Identité lue en base, protection des comptes historiques sans téléphone,
  aucune comparaison bcrypt pendant le délai, aucun changement en cas de
  panne Redis/bail périmé. Le contrôle conditionnel SQL et la révocation
  des sessions sont conservés ; il contrôle aussi le numéro du compte.
- **N49, correctif local** : l'aperçu demandé après un refus de destination
  conserve la position serveur et le devis dans un repository dédié, pour
  **60 secondes à partir du début de la demande d'aperçu**. Le calcul routier
  reste hors transaction. La confirmation relit ce devis sous les verrous
  du trajet et de la réservation : elle ne refait pas d'appel routier et ne
  refacture pas le mouvement ultérieur du conducteur. Une modification du
  tarif, des frais d'attente, de la destination, du conducteur ou de l'état
  métier invalide toujours l'opération. Les doubles validations restent
  idempotentes, sans paiement ni dépose conducteur inventés.
- Les aperçus concurrents conservent le même devis et ne prolongent pas son
  échéance. Sans devis valide, réponse 409 et nouvel aperçu requis, jamais
  de recalcul silencieux au moment de confirmer. Le montant confirmé reste
  obligatoire. Un devis expiré peut être remplacé, toujours dans la même
  ligne par changement de destination. La durée de validité n'est pas une
  suppression automatique des preuves ; elles suivent le dossier parent.
- **Plafond N49 vérifié** : le calcul existant borne le montant à celui de
  la réservation initiale, conserve une course gratuite à zéro et ne réduit
  pas les frais d'attente déjà facturés. Les coordonnées du passager ne fixent
  toujours pas le prix. La réserve N47 sur le GPS déclaratif reste ouverte.

**Livraison** : nouvelle migration **1780000170000-DestinationExitQuotes**,
table additive avec clés étrangères et durée bornée ; aucun backfill ni scan
de paiements. Migration testée en aller/retour/aller sur PostgreSQL jetable.
Ce lot local comprend désormais **cinq migrations, 166000–170000**. Appliquer
les migrations avant la nouvelle image et conserver l'ordre Terraform/précontrôle
`TRUSTED_PROXY_CIDRS` décrit pour N53. Aucun apply exécuté ici.

L'URL et le corps du preview mobile sont conservés ; seul `quoteExpiresAt`
est ajouté à la réponse. Pas de nouvelle variable ni dépendance. Pendant une
flotte mixte, un aperçu issu d'une ancienne API peut nécessiter un rafraîchissement
sur la nouvelle ; une ancienne API de confirmation conserve le défaut N49.
La fermeture en production exige donc la mise à jour de tous les réplicas.

Vérifications de ce complément : **494 tests ciblés dans 28 suites** (auth,
sorties, réservations, contrats d'entrée et migrations), **54 tests Redis/OTP
isolés**, **34 tests PostgreSQL isolés**, **32 contrôles d'architecture** réussis.
TypeScript (`tsc --noEmit --incremental false -p tsconfig.build.json`) et
`git diff --check` réussis. PostgreSQL vérifie notamment les doubles validations,
le mouvement du conducteur pendant/après le devis, l'absence d'appel routier
à la confirmation, le devis périmé, le tarif modifié, les aperçus concurrents
sans prolongation, le calcul routier trop long et les opérations ordinaires.
Les calculs d'itinéraire et les services de paiement/notifications externes
sont simulés ; les transactions, verrous et écritures d'outbox sont réels dans
la base jetable. Ni recette des téléphones ni test de production dans ce lot.
Le dernier passage des 34 scénarios PostgreSQL et 8 contrôles de migrations
est également vert après ajout du refus d'exécuter 170000 hors transaction.
La RAM libre est ensuite descendue à environ 350 Mio ; aucun autre test lourd
n'a été lancé et aucun programme utilisateur n'a été fermé.

### Complément retrait de publication et cycle de vie N4/N14 — 17 décembre 2026

- **N4, correctif local** : `DELETE /trips/:id` devient un retrait logique de
  publication (`cancelled`), jamais une suppression du trajet ni de ses
  réservations. Seul le propriétaire peut retirer un trajet `upcoming`, non
  démarré, sans demande passager liée. Une réservation active, incertaine,
  terminée, portant une preuve d'embarquement/dépose, un paiement en attente,
  un paiement capturé ou une référence de règlement bloque ce retrait.
  Une réservation rejetée/annulée/expirée sans ces engagements est conservée.
  Les trajets avec passagers doivent passer par l'annulation métier explicite.
  Aucun remboursement, encaissement, libération de commission ou notification
  d'annulation silencieuse n'est introduit dans `DELETE`.
- **Historique et quota** : la publication retirée reste consultable dans
  l'historique et comptée dans le quota journalier existant, qui compte les
  créations indépendamment de leur statut. Pour un trajet terminé ou expiré,
  la reprogrammation reste la création d'un nouveau trajet, pas une réouverture.
- **N14, correctif local** : les détails d'un trajet terminé, annulé ou expiré
  sont non modifiables, y compris lors d'une requête sans changement de statut.
  Le repository recontrôle cet état après son verrou SQL. `status` est retiré
  de la liste des champs éditables ; les anciennes requêtes de changement
  de statut délèguent aux commandes de démarrage/pause/fin/annulation.
  `null`, les valeurs inconnues et l'expiration manuelle restent refusés.
- **Pause sécurisée** : relecture verrouillée du trajet et des embarquements,
  prise en compte des anciens horodatages et de l'embarquement incertain,
  écriture du seul statut. Une pause tardive ne peut plus rouvrir un trajet
  terminé en parallèle. `startedAt`, position GPS, demande liée et paiements
  sont conservés. Les notifications restent destinées aux seuls passagers
  acceptés, après succès de la transaction, jamais après un échec SQL.
- **Transactions courtes** : repositories dédiés, verrou de création des
  réservations puis verrou du trajet ; retrait avec nouvelle lecture des
  réservations après attente d'une insertion concurrente. Pas d'appel externe
  sous verrou ; limites locales de 3 s sur l'attente de verrou et 10 s par
  instruction. Aucun changement de schéma, dépendance ou variable d'environnement.

Vérifications de ce complément : **140 tests ciblés, 5 suites**, et **32
contrôles d'architecture** réussis. La vérification syntaxique des fichiers
modifiés et `git diff --check` passent. Les tests existants qui autorisaient
la destruction de réservations terminées ou la réouverture ont été corrigés.
Les **31 scénarios PostgreSQL isolés passent également** : réservation/retrait
concurrents (avec le verrou applicatif ou avec la seule clé étrangère),
pause/modification après fin concurrente, rollback, double pause et conservation
d'un paiement capturé et de sa réservation. Schéma créé depuis les entités sur
un cluster jetable, sans base applicative, paiement, SMS, push ou accès externe.
Ce n'est pas une validation de toutes les migrations et triggers financiers.
Les tests ont été exécutés séquentiellement avec un tas Node plafonné ; après
un passage à 0,4–0,8 Gio libres, la RAM est remontée à environ 1,2 Gio, permettant
la suite SQL isolée. Aucun programme utilisateur n'a été fermé.
**La vérification TypeScript complète reste non validée** :
`tsc --noEmit --incremental false -p tsconfig.build.json`, lancé seul avec un
tas Node limité à 768 Mio, s'est arrêté avec `heap out of memory` (code 134).
Il faut le relancer avec davantage de mémoire disponible ; aucun diagnostic
TypeScript exploitable n'a été produit avant l'arrêt. La vérification syntaxique
et Jest ne remplacent pas ce contrôle. Aucun serveur applicatif n'a été arrêté.

**Réserves de ce lot** : pas de recette mobile/admin ni de déploiement ;
un ancien réplica conserve les anciennes routes tant qu'il n'est pas remplacé.
La réserve d'atomicité du parcours distinct d'annulation globale
`cancelTripAfterDriverAbandonment` est traitée dans le complément ci-dessous,
sans le confondre avec le retrait désormais protégé. La livraison durable des notifications de pause
après un crash n'est pas améliorée par ce lot (pas de nouvelle outbox).

### Complément annulation globale d'une publication — 17 décembre 2026

- La façade délègue maintenant à `cancel-published-trip.repository.ts` : une
  transaction SQL pour le trajet, toutes ses réservations en attente/acceptées,
  leurs remboursements éventuels en jetons et les événements de notification.
  Elle n'appelle plus successivement les annulations individuelles ni une
  sauvegarde du trajet chargé avant la transaction.
- Propriétaire, statut, demande liée, embarquements incertains et déclarations
  manuelles cachées sont relus sous verrou. Une demande liée conserve son
  parcours d'arrêt dédié. Une course terminée/expirée n'est pas réouverte ; les
  réservations historiques restent conservées.
- Verrou de création puis trajet puis réservations ordonnées. Les portefeuilles
  concernés, y compris celui du conducteur pour les réserves cash, sont pris
  dans l'ordre des identifiants utilisateur utilisé par les transferts. Pas
  d'appel réseau sous verrou. Limites d'attente de verrou de 3 s et d'instruction
  de 10 s ; ce ne sont pas une limite globale de durée de transaction.
- Les jetons remboursés proviennent du débit du grand livre, pas du prix courant.
  Le service portefeuille existant reçoit le même `EntityManager` : solde,
  provenance des jetons et écriture de remboursement font partie du même commit.
  Les subventions réservées sont libérées dans cette transaction.
- Le conducteur et les passagers des réservations concernées ont des événements
  persistés dans l'outbox existante, à clé stable. Un rollback les retire aussi.
  Les caches de trajet/réservation/passager sont invalidés après commit.
- Un règlement externe référencé, en cours ou capturé, un encaissement cash,
  un paiement mixte ou un gain conducteur déjà enregistré bloque l'opération
  avec `TRIP_CANCELLATION_PAYMENT_REVIEW_REQUIRED`. Ce lot **ne met pas en place
  de remboursement prestataire** et ne clôt pas M6. Un débit en jetons annoncé
  mais absent du grand livre bloque aussi toute l'annulation.
- Limite technique : au-delà de 100 réservations à traiter ou présentant un
  embarquement non terminé, refus intégral avec
  `TRIP_CANCELLATION_TOO_MANY_BOOKINGS`, sans traitement partiel. Le support doit
  examiner ces volumes atypiques ; aucun traitement différé de masse n'est ajouté.

Vérifications : **136 tests ciblés (4 suites)** et **61 scénarios PostgreSQL
isolés (2 suites)** réussis : 30 pour ce complément, 31 pour les régressions
de retrait/pause du lot précédent. Sont notamment rejoués les remboursements
déjà effectués/partiels et les courses avec acceptation ou préparation d'un
paiement concurrentes. Les notifications transactionnelles et le service
portefeuille réels sont inclus ; aucun appel prestataire n'a été effectué.
Les **35 contrôles d'architecture** passent, dont trois nouvelles frontières
qui interdisent les transports réseau dans les helpers transactionnels de ce lot.
`git diff --check` passe également. Les essais sont restés séquentiels avec
un tas Node limité à 256 Mio ; aucun programme utilisateur n'a été fermé.

**Limites** : PostgreSQL jetable, schéma des entités et subscriber réel des
notifications, service portefeuille réel, réseau externe bloqué. Pas de replay
de toutes les migrations/triggers cash, pas de livraison push réelle, de test
mobile/admin, ni de validation AWS. Aucune migration ni variable d'environnement
ajoutée. La compilation TypeScript complète reste à relancer avec davantage de
mémoire ; Jest ne vaut pas vérification des types. Les incohérences historiques
déjà enregistrées par l'ancien parcours ne sont pas réparées rétroactivement.

### Relecture du 17 décembre 2026 — décisions et correctifs supplémentaires

Les constats d'origine sont conservés sous la rubrique « Synthèse ». Le bilan
ci-dessous porte sur le code local. L'état du service en production reste à vérifier.

#### Règles confirmées

- **N31 reste ouvert par décision métier.** La règle d'exception de commission
  cash est conservée. Un encaissement antérieur non confirmé ne provoque pas de
  nouvelle restriction dans ce lot. Le risque d'accumulation de dette subsiste
  si l'exception est active.
- **N57.** Le bonus du meilleur agent est limité au dernier mois civil clôturé
  à Kinshasa. Le 17 décembre, seul novembre 2026 est éligible. Le plafond reste
  de 50 000 FC convertis en jetons au taux de la plateforme. Le mois est revérifié
  après le verrou SQL, y compris au passage à la nouvelle année
  (`src/partners/field-performance.service.ts:131–140`). Les ajustements de son
  propre portefeuille sont refusés, même par un super-admin
  (`src/wallet/wallet.service.ts:185–218`).

#### Courses, suivi et dossiers

- **N4/N14, N16.** Pour les publications historiques sans nombre total de places,
  l'annulation conserve le nombre de places disponible. La dernière pause ou
  reprise est datée séparément du premier départ. Le balayage retient les pauses
  explicitement datées et recontrôle la date et l'état sous verrou. Les seuils
  restent strictement plus de 5 h à vide, ou plus de 24 h et moins de 25 km de
  route, avec les protections des paiements et des embarquements
  (`src/trips/ongoing-expiry/typeorm-ongoing-trip-expiry.repository.ts:35–61`).
  Les pauses historiques sans date fiable restent à examiner.
- **N18.** La désactivation admin utilise l'annulation métier. Avant attribution,
  la demande et les offres en attente, y compris le dispatch, sont annulées
  ensemble. Après attribution, la réservation est relue directement en base et
  l'absence de réservation bloquante est revérifiée sous verrou. La suppression
  logique exige un état annulé ou expiré et conserve l'historique des offres
  (`src/admin/admin.service.ts:1219–1257`, `src/trip-requests/trip-requests.service.ts:2129–2222`).
  L'annulation de la réservation attribuée et celle de la demande restent deux
  transactions. Une interruption entre les deux peut nécessiter une reprise.
- **N58/N65.** Suppression de l'ancien calcul d'arrêt qui acceptait une position
  passager. Les tests passent par la confirmation réelle. Un montant initial
  explicitement nul reste nul avec l'itinéraire vérifié. Le devis conducteur lie
  le point d'arrêt, les extrémités effectives du trajet et les éléments du tarif.
  Un changement avant l'enregistrement ou la décision impose un nouveau devis,
  sans nouvelle écriture financière. Les règlements déjà engagés restent rejouables
  (`src/trips/driver-interruption.workflow.ts:206–325`).
- **A3/D3.** La position du passager est diffusée à la salle du conducteur et
  renvoyée à l'émetteur. La lecture publique vérifie le propriétaire, le trajet,
  la réservation et la révocation. Le propriétaire peut appeler
  `DELETE /tracking/trips/:tripId/share-links/:linkId`
  (`src/tracking/tracking.gateway.ts:192,302`, `src/tracking/tracking.service.ts:100–163`).
- **N19.** L'indicateur d'acceptation et la commande vérifient les mêmes
  engagements encore ouverts, y compris la dette d'un dossier terminé.
  Le blocage du dossier complémentaire reste volontaire tant que ces engagements
  ne sont pas soldés (`src/pro-services/pro-service-commitment.ts:5`).

#### Confidentialité, KYC et fiabilité

- **N6/N26.** Une discussion directe exige une réservation commune entre
  conducteur et passager. Les invitations libres sont refusées. Un fil support
  historique avec plusieurs clients est masqué, aperçus et compteurs compris.
  Le message et les notifications à texte fixe sont écrits dans une transaction
  avant la diffusion temps réel. Les participants en sourdine ne reçoivent pas
  de push (`src/chat/chat.service.ts:126,238,678,763`, `src/chat/persist-chat-message.ts`).
- **N7/N25.** Messages support limités à 4 000 caractères. Pagination par
  curseur `before` / `nextCursor`, 50 messages par défaut et 100 au maximum.
  Les notes internes sont filtrées avant pagination. La boîte de notifications
  renvoie au plus 100 entrées sans jetons push ni diagnostics de livraison
  (`src/support/ticket-message-page.ts:6`, `src/notifications/notifications.service.ts:1638`).
  La durée de rétention des notifications reste à définir.
- **N29/N61/N62, N54 partiel.** Le dépôt hérité ne peut plus approuver
  automatiquement un KYC. Didit contrôle la session, le dossier le plus récent
  et le parcours attendu. Un signal de doublon ou une divergence de nom exige
  une revue même si la réponse suivante est moins détaillée
  (`src/users/users.service.ts:476,534`, `src/users/didit-kyc.service.ts:605`,
  `src/users/didit-decision.policy.ts`). Cela ne garantit pas l'unicité globale
  de la pièce ni la présence de toutes les données chez le prestataire.
  Vérifier la capacité d'arbitrage des dossiers en attente avant activation.
- **N28/N59.** Les erreurs BullMQ sont classées sans recopier le message brut
  du prestataire. Le format console Winston réserve le marqueur d'alerte au
  rapprochement confirmé en SQL. Le test couvre URL, agent utilisateur et
  exception. Le filtre CloudWatch existant reste textuel, donc les producteurs
  hors Winston et la réception SNS doivent encore être contrôlés
  (`src/background-jobs/job-failure.ts:28`, `src/common/logger/logger.formats.ts`).
- **N63.** Les onze routes d'export de `AdminController` partagent deux places
  dans Redis. Un téléchargement libère sa place à la fin de la réponse ou à la
  déconnexion. Le bail expire après 310 s pour couvrir le délai de 300 s du flux.
  Une libération tardive ne peut pas retirer le bail d'un autre export
  (`src/admin/export-concurrency.interceptor.ts`). Cette limite concerne les
  classeurs servis par ces routes, pas tous les PDF et rapports de l'application.
- **N66.** Avant rattachement d'un numéro de commande, le callback public peut
  lancer une vérification FlexPay par dépôt toutes les 5 s entre réplicas.
  Ce délai technique est à confirmer en recette. Les doublons rapprochés
  reçoivent 429 et une indisponibilité Redis renvoie 503. La reprise opérateur
  reste accessible et la preuve prestataire reste obligatoire
  (`src/payments/payments.service.ts:586`, `src/payments/flexpay-callback-limit.ts`).
  Vérifier les nouvelles tentatives du prestataire pour ces deux statuts.

#### Vérifications locales de la relecture

| Périmètre | Résultat |
| --- | --- |
| Jest ciblé | 976 tests réussis dans 44 suites |
| PostgreSQL 18 isolé | 396 tests réussis dans 13 suites. Trois comparaisons financières facultatives ignorées, faute de référence `DEPLOYED_BACKEND_AUDIT_COMMIT` |
| Redis isolé | 56 tests réussis dans quatre suites, dont le partage des limites entre deux clients |
| Architecture, dépendances, CI et politique d'alerte de rapprochement | 57 contrôles réussis |
| TypeScript | `tsc --noEmit --incremental false -p tsconfig.build.json` réussi |
| BullMQ de bout en bout | 10 scénarios sur 10 réussis, dont la campagne SMS et le rechargement de son brouillon dans Chrome avec les composants admin, la reprise KYC et l'arrêt du worker autonome |

Les chiffres comptent une seule fois chaque scénario en cas de relance. La
recette BullMQ utilise des données fictives, PostgreSQL et Redis jetables et un
worker recompilé dans un dossier séparé. Le jeu de test inclut la migration des
campagnes terrain et un identifiant de workflow Didit cohérent. Deux trajets de
moins de 25 km de plus de 24 h sont rejoués. Le premier expire sans embarquement.
Pour le second, le passager à bord conserve sa réservation et les deux parties
reçoivent chacune une seule demande de vérification en base, sans capture ni
dépose. Les envois aux prestataires et le SDK mobile sont simulés.

Ces tests ciblés ne couvrent ni les téléphones physiques, ni la charge, ni la
base de production. Les changements de contrat Pro en cours dans le dépôt
restent à valider indépendamment de la règle d'éligibilité N19.

#### Livraison et risques résiduels

1. Vérifier le plan d'infrastructure et fournir `TRUSTED_PROXY_CIDRS` depuis
   les sous-réseaux réels de l'ALB avant la nouvelle image.
2. Comparer le registre de migrations à la base cible. Les six migrations
   locales 1780000166000 à 1780000171000 incluent désormais
   `TripLifecycleGuards` pour `trip_requests.deletedAt` et
   `trips.ongoingExpiryAnchorAt`. Exécuter les migrations manquantes avant les
   nouveaux processus API et worker. Ne pas effacer les colonnes utilisées en
   cas de retour à une image précédente.
3. Rejouer avec les clients mobile et admin les arrêts de course, les devis
   renouvelés, les liens révoqués, le chargement des anciens messages, les
   dossiers à arbitrer et les exports. Vérifier le remplacement des anciens
   réplicas. Aucun appel réel à Didit, aux paiements, aux SMS ou aux push et
   aucune opération AWS n'ont été réalisés dans cette relecture.

L'audit reste ouvert. Les autres sujets à reprendre comprennent la preuve GPS
indépendante et la collusion (N47), le risque temporel résiduel à la connexion
(N52), l'unicité KYC (N54), le parcours OTP d'inscription (N10), la provenance
des jetons et les reprises après remboursement (M3/M6), les retraits (M4), le
routage effectif des SOS (H1), la possession des jetons push (D2) et les
contrôles d'infrastructure. Les rubriques historiques ci-dessous ne constituent
pas une nouvelle certification de ces domaines.

## Synthèse

Cet audit relance celui du 14 décembre sur la branche `LAB-8-Mettre-en-place-le-parrainage-dans-la-plateforme`, base `7416cdd`. Il inclut les correctifs locaux non commités : 107 fichiers modifiés et une soixantaine de fichiers nouveaux. Il s'agit d'une lecture seule. Aucun fichier applicatif, aucune ressource AWS et aucun paiement n'ont été touchés. Ce rapport est le seul fichier ajouté.

Les rapports de référence sont :
- [l'audit du 14 décembre](audit-2026-12-14-securite-fiabilite-robustesse.md), constats N1 à N43 et reprise des identifiants de novembre ;
- [le complément du 15 décembre](audit-2026-12-15-reserves-paiements-courses-credit.md), constats N44 à N46.

La numérotation reprend à N47.

**Bilan :**
- Sur les constats critiques et élevés du 14 décembre, presque tous ceux qui touchent l'authentification, les pouvoirs financiers des admins et les paiements bloqués sont **fermés dans le code local**. C'est le cas de A1 pour les routes de connexion, ainsi que de A2, N1, N2, N5, N8, N9, N11, N13, N15/N38, N17, N22 et R1.
- Ces correctifs sont **non commités, non déployés**. Ils demandent trois migrations (`1780000166000`, `1780000167000`, `1780000168000`) et un ordre de livraison précis (N53).
- Les revues n'y ont trouvé aucune régression grave. En revanche, elles montrent que les correctifs N3 et N32 ont **déplacé la confiance vers le flux GPS du conducteur**. Or ce flux n'est soumis à aucun contrôle de vraisemblance (N47), et le même flux termine aussi les courses et déclenche le règlement.

Trois sujets dominent désormais :

1. **Positions GPS du conducteur crues sur parole (N47, élevée).**
   - Une seule position fausse à moins de 25 m de la destination termine la réservation et capture le paiement complet, sans le passager.
   - Les mêmes positions servent de preuve aux tarifs de sortie (N3) et d'interruption (N32).
   - Avec F1, toujours ouvert, le conducteur décide seul de la fin de course et du débit.
2. **Règles métier de la course et de la dette cash toujours ouvertes.** Les fichiers concernés n'ont pas changé depuis le 14 décembre :
   - dette cash sans pénalité (N31) ;
   - suppression de trajet sans garde (N4) et réouverture d'un trajet terminé (N14) ;
   - notification à titre libre (N6) et tickets support sans borne (N7) ;
   - jetons gratuits convertibles (M3) et absence de reprise après remboursement (M6).
3. **Effets de bord des nouvelles protections.**
   - Un téléphone en avance de quelques secondes rend la tarification impossible (N48).
   - Un attaquant peut bloquer la connexion d'une victime pendant 24 h (N51).
   - L'ancien PIN reste devinable par le changement de PIN avec un jeton volé (N50).
   - Une image déployée avant le Terraform redémarre en boucle (N53).

### Vérifications exécutées

Node 24.22.1 (`tmp/toolchains`). Les contrôles ont été lancés à la suite, avec un plafond mémoire, car le poste n'avait que 739 Mo libres au départ.

| Contrôle | Résultat |
| --- | --- |
| `tsc --noEmit --incremental false -p tsconfig.build.json` (plafond 1 Gio, travail non commité inclus) | Réussi |
| Architecture, politique infra, alarme de revue des paiements (`test/architecture/*.test.cjs`, `audit-priority-infra`, `payment-review-monitoring`) | 37/37 réussis |
| Compatibilité des dépendances (`test/dependency-security.test.cjs`) | 17/17 réussis |
| `npm audit --omit=dev` | 3 alertes modérées : `protobufjs` (transitive, correctif disponible), `semver` (ReDoS dans l'analyse des plages de versions), amené par `pm2`, et `pm2` lui-même. Le correctif proposé ramène `pm2` à 6.0.11, une version majeure en arrière. Impact faible : `semver` n'y analyse pas d'entrée utilisateur. |

**Non exécuté, faute de mémoire disponible :** la suite Jest complète, ainsi que les suites PostgreSQL, Redis et e2e. Les résultats de tests de chaque lot de correctifs sont ceux que rapportent les deux rapports précédents ; ils n'ont pas été rejoués ici. Rien n'a été lancé contre une application en service, AWS ou un prestataire.

---

## Plan d'action

| Ordre | Action | Constats |
| --- | --- | --- |
| 1 — Avant de livrer les correctifs | Appliquer Terraform (`TRUSTED_PROXY_CIDRS`) avant la nouvelle image, puis les migrations 166000, 167000 et 168000 avant les nouvelles API. Ajouter `NOT VALID` à la contrainte CHECK de 167000. Tolérer le décalage d'horloge de 5 s dans les deux politiques de preuve. | N53, N56, N48 |
| 2 — Immédiat après livraison | Contrôle de vitesse et de saut à la réception des positions. Une dépose décidée par le seul conducteur ne règle pas un paiement non cash sans historique cohérent ou sans le GPS du passager. Traiter F1 avec la même règle. | N47, F1 |
| 3 — Prochain lot auth | Vérifier l'OTP avant l'ancien PIN, et appliquer le compteur progressif au changement de PIN et de mot de passe admin. Ne plus incrémenter le quota journalier par compte pendant le délai d'attente, ou permettre au « PIN oublié » de le lever. Uniformiser les erreurs de connexion. Refuser Google sans email. Rendre l'OTP à l'inscription obligatoire dans le code. | N50, N64, N51, N52, N60, N10 |
| 4 — Prochain lot financier | Pénalité cash à l'autorisation de l'exception. Contrôle de statut dans `propose()`. Borne basse de période pour le bonus terrain, et interdiction pour un super-admin d'ajuster son propre compte. Reprise après remboursement. Origine des jetons gratuits. | N31, N55, N57, M6, M3 |
| 5 — Courses | `DELETE /trips` transactionnel et limité ; `status` retiré de la mise à jour générique ; âge depuis la dernière reprise ; annulation admin des demandes par le flux métier ; prix de la sortie passager arrêté à l'instant de la demande. | N4, N14, N16, N18, N49 |
| 6 — Messagerie et support | Titre de notification fixe, conversations limitées aux co-voyageurs ; `@MaxLength` et pagination sur le support. | N6, N7 |
| 7 — Planifier | Unicité des pièces d'identité ; workflow Didit vérifié ; garde de fraîcheur dans `applyDiditState` ; suppression du code mort `completeBookingByTripInterruption`. Ensuite les sujets d'infrastructure restés ouverts. | N54, N61, N62, N58, S2, S3, S4, R2, I2 |

---

## Élevée — nouveau

### N47 — Une seule position GPS du conducteur termine la course et capture le paiement, sans contrôle de vraisemblance — vérifié

- **Réception :** `updateDriverLocation` (`src/trips/trips.service.ts:3672-3720`) vérifie seulement les limites géographiques (`isCoordinateAllowedForTrip`, `src/common/utils/tracking-coordinates.ts:182-191`) et que l'horodatage est postérieur au précédent. Aucun calcul de vitesse ou de distance n'est fait par rapport à `trip.currentLocation`. L'horodatage vient du client ; `normalizeLocationRecordedAt` (`tracking-coordinates.ts:144-161`) borne le futur à +5 s, pas le passé.
- **Décision :** `src/bookings/progression/automatic-dropoff.service.ts:61-101` termine la réservation dès que la position du conducteur est à 25 m ou moins de la destination du passager. Le GPS du passager n'est pas lu dans cette branche. Le contrôle de vitesse de `destination-passage.ts` ne protège que la branche « passage ».
- **Règlement :** `automatic-ride-effects.service.ts:127` appelle `settlePaymentAfterArrival`. La fin automatique du trajet suit le même modèle (`automatic-trip-completion.service.ts:43-82`).

**Scénario :** le conducteur dépose son passager en chemin, ou veut clore plus tôt. Il envoie une position au point d'arrivée avec une précision correcte. La réservation est terminée et réglée au plein tarif, sans action du passager, et sans passer par le tarif de sortie anticipée.

**Lien avec les correctifs :** N3 et N32 utilisent désormais `trip.currentLocation` comme seule preuve tarifaire. C'est mieux que le point fourni dans la requête, mais un conducteur qui envoie une position proche de l'arrivée juste avant une pause obtient toujours un devis proche de 100 %. Le trou de N32 est déplacé, pas fermé. Les rapports du 15 décembre mentionnaient le sujet sans l'ouvrir.

À l'inverse, la détection d'embarquement (`boarding-detection.ts`) est bien protégée. Elle exige les deux téléphones, des positions fraîches et précises, et refuse les sauts impossibles comme les horodatages futurs.

**À faire :**
- À la réception, refuser ou marquer un point qui implique une vitesse impossible depuis le précédent, et borner l'ancienneté de l'horodatage.
- Pour une dépose ou une preuve tarifaire décidée par le conducteur seul, exiger plusieurs points cohérents ou le GPS du passager avant tout règlement non cash.

---

## Moyenne — nouveaux

| Id | Constat | Preuve | À faire |
| --- | --- | --- | --- |
| N48 | **Effet de bord des correctifs N3/N32.** Le suivi accepte un horodatage jusqu'à 5 s dans le futur et le stocke tel quel. Les nouvelles preuves exigent pourtant `timestamp <= now`. Un téléphone en avance obtient donc `INTERRUPTION_DRIVER_LOCATION_UNAVAILABLE` juste après chaque position (N3). En N32, si l'accord final tombe dans cette fenêtre, la pause est figée sans preuve et aucune sortie tarifée n'est plus possible pour cette pause. Vérifié. | `tracking-coordinates.ts:16`, `155` ; `src/bookings/passenger-interruption-evidence.ts:14-19` ; `src/trips/driver-interruption-evidence.ts:30-46` | Tolérer les mêmes 5 s, ou stocker `min(recordedAt, receivedAt)`. |
| N49 | La sortie passager après refus de destination est facturée selon la position du conducteur **au moment de la confirmation**, pas au moment de la descente. Si le conducteur continue de rouler, le prix monte ; au-delà de 100 m d'écart, la confirmation échoue en boucle. **À confirmer :** plafonnement au tarif initial. | `src/bookings/destination-changes/destination-recovery.service.ts:54-67`, `99` ; `passenger-interruption-evidence.ts:97` | Figer la position serveur à l'instant de la demande de sortie, comme N32 le fait à l'accord. |
| N50 | Le changement de PIN vérifie l'ancien PIN **avant** l'OTP, avec une réponse distincte : 401 « Ancien code PIN invalide » ou 400 `PIN_CHANGE_OTP_REQUIRED`. Ce chemin n'a pas le compteur progressif A1, seulement 5 requêtes par minute. Avec un jeton volé (refresh de 90 jours), les 10 000 PIN se testent en environ 33 heures. Déjà listé en faible le 14 décembre ; relevé à moyenne puisque c'est désormais le chemin de force brute restant. Vérifié. | `src/users/users.service.ts:1014-1040`, `src/users/users.controller.ts:261` | Vérifier l'OTP d'abord, puis passer l'ancien PIN par le même compteur que la connexion. |
| N51 | **Résidu de A1.** Le quota par compte (20 par 15 min, 60 par 24 h) est incrémenté par la garde avant le service : pendant le délai progressif, après un succès, et quelle que soit l'IP. Soixante requêtes depuis quelques IP bloquent la connexion de la victime pendant 24 h, sur le mobile comme sur l'admin. Le « PIN oublié » ne lève pas ce quota. Vérifié. | `src/common/guards/throttler.guard.ts:24-31` | Ne compter que les échecs vérifiés, ou lever le quota après une réinitialisation réussie du PIN. |
| N52 | Énumération des comptes. Avant toute vérification du secret, `/auth/admin/login` répond « Ce compte n'a pas accès à l'interface admin » pour un client existant, et les deux connexions répondent « Compte suspendu ». La durée de réponse diffère aussi, car bcrypt ne s'exécute que si le compte existe. On liste ainsi numéros inscrits, admins et suspendus, et chaque sonde compte en plus comme un échec pour la victime. Vérifié. | `src/auth/auth.service.ts:339-354`, `364-383`, `646-654` | Message et durée uniformes (comparaison bcrypt factice) tant que le secret n'est pas vérifié. |
| N53 | **Ordre de livraison de N8.** Le déploiement recopie la dernière définition de tâche ECS et ne change que l'image. Si la nouvelle image part avant le `terraform apply` qui ajoute `TRUSTED_PROXY_CIDRS`, l'API refuse de démarrer en production et les tâches redémarrent en boucle. Le changelog le signale ; aucun contrôle de la CI ne l'empêche. Vérifié. | `.github/workflows/deploy.yml:173-175`, `src/common/trusted-proxy.ts:10-15`, `infra-aws/docs/CHANGELOG.md` (`INFRA-2026-12-14-001`) | Appliquer Terraform d'abord. Ajouter au workflow une vérification de la variable dans la définition de tâche avant le déploiement. |
| N54 | Aucune unicité d'identité entre comptes. `documentNumber` n'est ni unique ni comparé ; les doublons signalés par Didit ne servent qu'à l'affichage admin ; une approbation Didit active directement le compte et le conducteur. Le flux AWS ne hache que prénom et nom. Une même personne cumule ainsi les avantages par compte (bonus de bienvenue N43, subvention, crédit de six trajets cash, parrainage), et un conducteur suspendu revient avec un nouveau compte. **À confirmer :** réaction configurée chez Didit sur un doublon. | `src/users/entities/kyc-document.entity.ts:77`, `src/admin/kyc-review/didit-review.policy.ts:50`, `src/users/didit-kyc.service.ts:580-742`, `aws-kyc.policy.ts:116` | Empreinte du numéro de pièce avec index unique, ou revue obligatoire si Didit signale un doublon. |

## Faible — nouveaux

| Id | Constat | Preuve |
| --- | --- | --- |
| N55 | Revue des retours de crédit (N39) : `propose()` ne contrôle pas le statut du dossier. Un seul responsable peut faire une nouvelle proposition sur un dossier `approved_pending_execution`, ce qui annule la double validation sans décision de rejet. Une course avec l'exécution est probable une fois celle-ci codée. Vérifié. | `src/financing/refunds/credit-refund-reviews.service.ts:96-140` |
| N56 | Migrations des correctifs. Dans 167000, une contrainte `CHECK` ajoutée sans `NOT VALID` parcourt toute la table `payment_settlement_jobs` sous verrou exclusif : les créations de paiement sont bloquées pendant ce parcours, au plus 30 s. 166000 exécute `SET LOCAL` sans vérifier qu'une transaction est ouverte, et son `down()` supprime la colonne de preuve. | `src/database/migrations/1780000167000-PaymentReconciliationReview.ts`, `1780000166000-DriverInterruptionLocationEvidence.ts` |
| N57 | Séparation des pouvoirs financiers. Le bonus terrain n'a pas de borne basse de période : on peut attribuer 50 000 FC à rebours pour chaque mois passé ayant un gagnant. Rien n'empêche un super-admin d'ajuster son propre portefeuille, jusqu'à 1 000 000 de jetons par appel, avec l'OTP de son propre téléphone. | `src/partners/field-performance.service.ts:131`, `src/wallet/wallet.service.ts:205-209` |
| N58 | Code mort qui rouvrirait N3 s'il était rappelé : `completeBookingByTripInterruption` fixe encore le prix d'abord sur le GPS du passager. Aucun appelant actuel. | `src/bookings/bookings.service.ts:1038-1043` |
| N59 | L'alarme « paiement à revoir » filtre le texte brut `PAYMENT_REVIEW_REQUIRED` dans tout le groupe de journaux. Une requête authentifiée dont le chemin contient ce mot est journalisée et déclenche l'alerte SNS. **À confirmer.** | `infra-aws/payment-reconciliation-monitoring.tf:6`, `src/common/interceptors/logging.interceptor.ts:42`, `68` |
| N60 | Connexion Google web sans email : la stratégie rend l'email optionnel, et `findOne({ where: { email: undefined } })` renvoie un compte quelconque avec TypeORM 0.3. Il n'y a plus de prise de contrôle, puisque l'appel finit par un refus, mais la réponse peut révéler l'état de ce compte (suspendu, back-office). Vérifié dans le code. | `src/auth/strategies/google.strategy.ts:40`, `src/auth/auth.service.ts:1158-1167` |
| N61 | Une ancienne session Didit peut encore changer `user.status` quand le dossier le plus récent n'est pas Didit, par exemple un dossier hérité rejeté. La garde de fraîcheur ne joue que si le dernier dossier porte un `diditSessionId`. Exposition liée à la route héritée N29. | `src/users/didit-kyc.service.ts:609-617`, `717-737` |
| N62 | Une approbation Didit n'est pas vérifiée localement contre `DIDIT_WORKFLOW_ID`, et les noms extraits ne sont pas comparés au profil. **À confirmer** selon la configuration Didit. | `didit-kyc.service.ts:414-425`, `680-681` |
| N63 | La limite de deux exports admin simultanés est par instance : avec N tâches, jusqu'à 2×N exports complets de données personnelles en parallèle. | `src/admin/streaming-export.ts:7` |
| N64 | `POST /auth/admin/password/change` vérifie le mot de passe actuel sans compteur progressif (5 requêtes/min). Peu praticable avec 8 caractères minimum. | `src/auth/auth.service.ts:701-707` |
| N65 | Le devis d'interruption N32 n'est lié qu'à la position et aux montants : un changement de destination entre devis et décision ne l'invalide pas. **À confirmer.** | `src/bookings/bookings.service.ts:935-943` |
| N66 | Pour un dépôt sans numéro de commande, tout callback FlexPay public portant la bonne `reference` déclenche un `checkTransaction` sortant. Cela ne permet pas de falsifier un paiement ; le volume dépend du quota des routes de callback. **À confirmer.** | `src/payments/payments.service.ts:578-583` |

**Choix métier à confirmer, sans identifiant :**
- La commission cash est calculée sur la part passager (`paymentAmount`) et non sur le prix brut : la part subventionnée y échappe (`cash-commission-credit.ts:114-127`). Frais d'attente et changement de destination modifient `paymentAmount`, donc la commission les suit correctement.
- Aucun seuil global d'échecs de connexion : avec des IP tournantes, un attaquant peut essayer un PIN courant sur des milliers de numéros.

---

## État des constats antérieurs

« Fermé en local » signifie que le chemin est corrigé dans le code non commité, relu par une revue indépendante, et non déployé.

### Fermés ou partiellement fermés depuis le 14 décembre

| Constat | État au 16 décembre |
| --- | --- |
| A1 — Force brute du PIN | **Fermé en local sur `/auth/login` et `/auth/admin/login` :** numéro canonique équivalent en JS et SQL, compteur progressif, verrou lié à son propriétaire, refus en cas de panne Redis, JWT émis après la protection. Résidus : N50, N51, N52, N64, et l'absence de seuil global. |
| A2 — Changement de numéro | **Fermé en local :** refusé par `PUT /users/me` ; aucune autre écriture de `user.phone` hors inscription. |
| A4 / N10 — OAuth | **Fermé en local** pour la liaison par email, la réinitialisation du PIN (liens Google/Apple effacés avec les jetons) et la promotion admin. **Ouvert :** `REGISTRATION_PHONE_OTP_REQUIRED` vaut toujours `'false'` par défaut (`src/auth/auth.service.ts:1644`). |
| N1 — Prise de compte par un admin | **Fermé en local** pour la route HTTP (`existingAccountStrategy: 'reject'`). Seul l'amorçage du premier super-admin promeut encore un compte existant. Non relus : `resetAdminAccountPassword` et `findManagedAdminAccount`. |
| N2, N11 — Bonus et ajustements de jetons | **Fermés en local :** super-admin relu en base, OTP lié aux paramètres exacts, plafond de 50 000 FC pour le bonus. Résidu : N57. |
| N12 — Libération des fonds de retrait | **Partiel :** super-admin et OTP en place ; la preuve terminale vérifiée chez le prestataire manque toujours. |
| N3 — Tarif de sortie passager | **Partiel :** le point fourni dans la requête ne fixe plus le prix, et tout est revérifié sous verrou. Résidus : N47, N48, N49, N58. |
| N32 — Tarif d'interruption conducteur | **Partiel :** la position est figée sous verrou à l'accord final et liée au devis. Résidus : N47 (flux du conducteur), N48, N65. |
| N5, N17 — Dépôts FlexPay et file de rapprochement | **Fermés en local :** liaison seulement sur preuve FlexPay stricte, appel hors transaction, deux voies par prestataire, revue après 12 essais, reprise liée à la révision. Le format réel de la preuve FlexPay reste à valider. Résidu : N66. |
| N13 — Double débit d'abonnement | **Fermé en local :** réservation sous verrou utilisateur, abonnement et paiement dans le même commit ; route générique refusée pour le Pro. |
| N15, N38 — Expiration des trajets en cours | **Fermés en local :** report si un passager est embarqué ou un paiement à vérifier. Conséquence assumée : le trajet reste en cours et le conducteur bloqué jusqu'au support. |
| N21 — Budgets OTP | **Partiel**, comme déclaré : quotas séparés et réserve admin corrects ; les usages publics restent épuisables. |
| N22 — Mot de passe admin | **Fermé en local** pour la révocation. Résidu : N64. |
| N8, N9 — Proxy de confiance et sonde ALB | **Fermés dans le code et le Terraform** ; refus de démarrer sans CIDR en production ; sonde sur `/health/live` exemptée de limite. Livraison : N53. |
| N39 — Retours de crédit | **Partiel, par conception :** file, propositions et double validation ; aucune exécution financière. Résidu : N55. |
| N44, N45, N46 | **Fermés en local.** |
| R1 — Sessions WebSocket fantômes | **Fermé en local.** |
| M1 — Subvention du premier trajet | Plafond de 7 500 FC par réservation présent (rectifié le 15 décembre). L'absence de prix maximal par place reste un sujet distinct. |
| D1, B1 | Corrigés (14 décembre). |

### Inchangés : fichiers non modifiés depuis l'audit du 14 décembre, constats toujours ouverts

Vérification faite par `git diff` sur la base `196e1bc`, puis relecture ciblée des lignes décisives de N4, N14, N16, N18, N19, N29, M6, H1, D3, F1 et N10.

| Constats | Remarque |
| --- | --- |
| F1 | Débit des jetons sur la seule déclaration du conducteur. **Aggravé par N47** : le conducteur peut aussi déclencher la fin par le suivi GPS. |
| N31 | Dette cash sans pénalité, si l'exception cash est active en production. |
| N4, N14, N16, N18 | `remove()` sans garde de statut ni transaction ; `status` toujours dans les champs modifiables ; `startedAt` n'est écrit qu'au premier démarrage ; suppression et désactivation admin des demandes hors flux métier. |
| N19 | Le dossier complémentaire reste inacceptable (409) tant que le dossier parent engagé n'est pas soldé, alors que `canAccept` vaut vrai (`src/pro-services/pro-service.workflow.ts:119-134`). |
| N6, N7, N20, N23 à N28, N30 | Fichiers inchangés. |
| N29 | Approbation automatique par ressemblance faciale toujours présente (`src/users/users.service.ts:556-605`). |
| N33 à N37, N40 à N43 | Fichiers inchangés. |
| M3, M4, M6 | `reverseBookingReward` n'a toujours aucun appelant. |
| H1 | `TODO` toujours en place (`src/safety/safety.service.ts:530`, `704`). |
| A3, D2, D3 | `revokedAt` toujours jamais écrit. |
| S2, S3, S4, R2, R3, R4, I2 | `gcloud.yml` et `main.yml` toujours suivis ; pas de `stopTimeout` pour l'API. |
| Routes cartes publiques, Swagger, `no-floating-promises` | 7 routes `@Public()` ; Swagger monté sans condition (`src/main.ts:273-274`) ; règle ESLint toujours en avertissement. |

---

## Protections solides relevées dans cette passe

- **Connexion :**
  - même identité canonique pour la garde, le compteur et la base ;
  - verrou Redis lié à son propriétaire ;
  - aucun repli permissif si Redis échoue ;
  - écriture de session conditionnée au secret, au rôle et au statut réellement vérifiés.
- **Paiements :**
  - pas d'appel prestataire dans une transaction SQL ;
  - un callback n'est jamais qu'un indice ;
  - unicité du numéro FlexPay ;
  - échéance infinie posée par trigger pendant la revue, ce qui protège aussi contre un ancien réplica.
- **Financement :**
  - ordre de verrous utilisateur → portefeuille → crédit respecté partout dans le code lu ;
  - activation revérifiée sous verrou ;
  - le worker de recouvrement relit le retour et le mandat avant de prélever.
- **Webhook Didit :**
  - HMAC sur JSON canonique en temps constant ;
  - horodatage lié au corps, avec 300 s de tolérance ;
  - `vendor_data` égal à l'utilisateur ;
  - verrous pessimistes ;
  - une décision admin ne peut être écrasée que par une relecture postérieure.
- **Commission cash :**
  - calculée par déclencheur ;
  - suit les frais d'attente et les changements de destination ;
  - modifications bloquées une fois le règlement engagé.
- **SMS marketing :**
  - envoi réservé à l'admin, après approbation ;
  - désinscription vérifiée à la constitution de l'audience et à l'envoi ;
  - plafonds d'audience et journaliers.
- **Exports :**
  - réservés à l'admin ;
  - période limitée à 366 jours ;
  - cellules SpreadsheetML typées texte et échappées.
- **`store-management` :** pas de webhook ni de reçu ; actions sensibles réservées au super-admin.

---

## Méthode et limites

- **Revues :** trois revues indépendantes en lecture seule, d'environ 45 à 60 appels chacune :
  - correctifs côté argent et courses ;
  - correctifs côté authentification, common et infrastructure ;
  - zones jamais couvertes : KYC, GPS, commission cash, exports, SMS marketing, `store-management`.
- **Recontrôle :** chaque constat élevé ou moyen retenu a été recontrôlé sur ses lignes décisives (N47, N48, N50, N55, N60). L'état des constats inchangés repose sur `git diff` et sur la relecture citée plus haut.
- **Lecture statique.** Aucun scénario n'a été rejoué contre une application en service. Les suites Jest, PostgreSQL et Redis n'ont pas été relancées faute de mémoire libre.
- **Configuration de production inconnue.** Elle décide de l'exposition de N10, N29, N31, N54 et N62.
- **Non relu dans cette passe :**
  - la suite de `resetPin` ;
  - `resetAdminAccountPassword` et `findManagedAdminAccount` ;
  - le corps de `verifyOtp` et du script Lua de budget OTP ;
  - `finance-otp.service.verify` (usage unique, durée de vie) ;
  - `flexpay-deposit-evidence` et `applyFlexPayCheckResult` sur un paiement déjà `FAILED` ;
  - la bascule FlexPay → PawaPay de l'abonnement ;
  - `ongoing-trip-expiry.service.ts` ;
  - le module `kyc-evidence` ;
  - le transport Mobishastra ;
  - les requêtes de chaque export une par une ;
  - les fichiers de test ;
  - les 168 migrations une à une.
