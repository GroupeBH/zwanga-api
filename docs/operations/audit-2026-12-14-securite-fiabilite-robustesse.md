# Audit sécurité, fiabilité et robustesse — 14 décembre 2026

## Synthèse

Audit en lecture seule du backend sur la branche `LAB-8-Mettre-en-place-le-parrainage-dans-la-plateforme`, base `196e1bc`, y compris les 14 fichiers modifiés ou ajoutés non commités (`src/trips/ongoing-expiry`, `src/pro-services/document-case.*`, `src/background-jobs`). Périmètre : code NestJS (environ 150 000 lignes hors tests), Terraform `infra-aws`, workflows GitHub, image Docker. Aucun fichier applicatif, aucune ressource AWS et aucun paiement n'ont été modifiés. Ce rapport est le seul fichier ajouté.

Le socle est solide et a nettement progressé depuis les audits du 10 octobre et du 26 novembre : sessions révocables par empreinte, grand livre du portefeuille verrouillé, callbacks de paiement jamais crus sur parole, uploads ré-encodés, infrastructure privée et chiffrée. La liste complète figure en fin de document.

Cinq sujets dominent aujourd'hui :

1. **Prise de contrôle de comptes.** La force brute du PIN à 4 chiffres (A1) et le changement de numéro sans preuve (A2), signalés le 26 novembre, sont toujours ouverts. S'y ajoutent deux chemins nouveaux : un admin simple peut s'approprier n'importe quel compte client (N1), et une identité Google ou Apple survit à la réinitialisation du PIN (N10).
2. **Pouvoirs financiers des admins simples.** Bonus sans plafond vers un solde retirable (N2), ajustements de jetons (N11), libération de fonds de retrait (N12) : trois actions sans super-admin, sans OTP finance et sans second approbateur, alors que la documentation les réserve au super-admin.
3. **Argent client bloqué ou mal réglé.** Un dépôt FlexPay dont la réponse d'initiation est perdue reste en attente pour toujours (N5) ; un abonnement Pro peut être débité deux fois (N13) ; un trajet expiré laisse un passager débité sans gain conducteur (N15, code non commité) ; le passager peut fixer lui-même le tarif d'une sortie anticipée (N3), et le conducteur celui d'une interruption (N32). Si le mode d'exception cash est actif en production, un conducteur peut accumuler une dette de commission sans pénalité ni restriction (N31).
4. **Disponibilité.** Tous les clients anonymes partagent un seul quota par route parce que `TRUSTED_PROXY_CIDRS` n'est pas injecté (N8) ; la sonde de l'ALB vise le contrôle profond et limité en débit (N9) ; un seul compte peut épuiser la mémoire d'une instance avec les tickets support (N7).
5. **Vie privée et hameçonnage.** N'importe quel utilisateur peut pousser une notification à titre libre vers 50 comptes quelconques (N6) ; la position d'un passager est diffusée aux co-passagers (A3) ; les liens de suivi publics ne sont pas révocables (D3).

Les identifiants en `N` désignent les constats nouveaux. Les autres (`A1`, `S4`, `R1`…) reprennent ceux de l'audit du 26 novembre encore ouverts dans le code.

Gravité : critique / élevée / moyenne / faible. **Vérifié** signifie que le chemin de code a été relu de bout en bout, puis recontrôlé une seconde fois sur les lignes décisives. **À confirmer** signifie que le résultat dépend de la configuration de production, du trafic réel ou du format de réponse d'un prestataire.

### Vérifications exécutées

| Contrôle | Résultat |
| --- | --- |
| `tsc --noEmit -p tsconfig.build.json` (avec le travail non commité) | Réussi |
| Tests de politique : `test:dependencies`, `test:architecture` | 17/17 et 32/32 réussis |
| Jest hors PostgreSQL, Redis et e2e | 441 suites réussies sur 443 ; 5 361 tests réussis, 10 ignorés (conditionnés à PostgreSQL), 1 échec |
| Échec jest | `src/config/runtime.config.spec.ts:156` compare `c:/` à `C:/` : artefact de la lettre de lecteur Windows, sans objet sur le CI Linux |
| `npm audit --omit=dev` | 1 alerte modérée, transitive (`protobufjs`), correctif disponible ; 0 au 26 novembre |
| Fichiers `.env`, clés privées, plans et états Terraform dans l'historique Git | Aucun atteignable depuis une référence locale ou distante suivie |

Non exécuté : suites PostgreSQL, Redis et e2e ; tests de charge, d'intrusion ou de paiement ; `terraform validate`. L'état réel d'AWS, de GitHub et des prestataires n'a pas été interrogé.

---

## Plan d'action

| Ordre | Action | Constats |
| --- | --- | --- |
| 1 — Immédiat | Clé du quota de connexion calculée après validation et compteur d'échecs par compte ; injecter `TRUSTED_PROXY_CIDRS` et refuser de démarrer sans lui en production ; sonde ALB sur `/health/live` | A1, N8, N9 |
| 2 — Immédiat | Réserver la promotion d'un compte existant, le bonus terrain, les ajustements de jetons et la libération de fonds au super-admin avec OTP finance ; plafonner le bonus | N1, N2, N11, N12 |
| 3 — Avant de commiter la branche | Expiration des trajets en cours : exclure les réservations au paiement capturé et les réservations cash embarquées, dater l'âge depuis la dernière reprise ; dossier complémentaire acceptable | N15, N16, N38, N19 |
| 4 — Prochaine livraison | Changement de numéro sous PIN + OTP ; effacer `googleId`/`appleId` à la réinitialisation du PIN et à la promotion ; tarif de sortie calculé sur la position serveur ; `DELETE /trips` limité et transactionnel ; `status` retiré de la mise à jour générique ; titre de notification fixe et conversations limitées aux co-voyageurs ; bornes sur les tickets support ; en `driver_only`, pas de capture de jetons sans action du passager ou preuve GPS serveur | A2, N10, N3, N4, N14, N6, N7, F1 |
| 5 — Prochain lot financier | Vérifier si `driver_cash_exception_rollout` est actif et, si oui, appliquer la pénalité à l'autorisation ; tarifs d'interruption et frais d'attente sur des positions serveur ; rapprochement des dépôts sans numéro de commande ; verrou et idempotence sur l'abonnement ; état « à revoir » dans la file de rapprochement ; vérifier les 400/401 sur les routes de callback en production | N31, N32, N33, N5, N13, N17, N23, N24 |
| 6 — Cette semaine | Supprimer `gcloud.yml` et `main.yml`, séparer tests et déploiement, arrêt ordonné des crons, sessions WebSocket fantômes | S3, S2, R2, R1 |
| 7 — Planifier | Rôle PostgreSQL non maître, verrou et délais sur les migrations, alarmes de panne totale, journaux de crash vers la console, décision produit sur le SOS et la subvention du premier trajet | S4, N20, I2, H1, M1 |

---

## Critique

### A1 — Le quota par compte de `/auth/login` se contourne : force brute du PIN à 4 chiffres — connu, toujours ouvert, vérifié

- `src/common/guards/throttler.guard.ts:21` ne compte par compte que si `typeof req.body.phone === 'string'`, sur le corps brut.
- `src/auth/dto/auth.dto.ts:24-30` applique ensuite `String(value).trim()` : un `phone` envoyé en tableau ou en nombre échappe au compteur puis redevient un numéro valide. Les formes `+243…`, `0…` et `00243…` donnent aussi des compteurs distincts.
- `src/auth/auth.service.ts:365-389` n'a ni compteur d'échecs ni verrouillage.

Il ne reste que 10 requêtes par minute et par IP : les 10 000 PIN d'un numéro connu se testent en moins de 17 heures depuis une seule adresse, en quelques minutes avec plusieurs. `auth/admin/login` a le même défaut, et accepte encore les anciens PIN admin à 4 chiffres.

**À faire :** calculer la clé après validation, à partir du numéro canonique, et refuser un `phone` non-chaîne ; ajouter un compteur d'échecs persistant par compte avec délai progressif.

---

## Élevée — constats nouveaux

### N1 — Un admin simple peut prendre le contrôle de n'importe quel compte client — vérifié

- `POST /admin/accounts` est ouvert au rôle `ADMIN` (`src/admin/admin.controller.ts:270-272`). Seule la création d'un compte `admin` exige un super-admin (`src/admin/admin.service.ts:517`).
- La stratégie `promote_self_service` est toujours active (`admin.service.ts:534`). Si le numéro appartient déjà à un passager ou à un conducteur, `src/admin/admin-account.provisioning.ts:111-123` remplace son mot de passe, lui donne le rôle marketeur, force le statut `ACTIVE`, retire `isDriver` et efface ses sessions.

**Scénario :** l'admin crée un « marketeur » avec le numéro de la victime et un mot de passe de son choix, se connecte par `auth/admin/login`, puis appelle `POST /referrals/me/withdrawals` avec un numéro Mobile Money arbitraire (`src/referrals/referrals.service.ts:903`). Le solde de parrainage part si le KYC de la victime est approuvé. La victime ne peut pas récupérer son compte : la réinitialisation du PIN refuse les rôles back-office et il n'existe pas de rétrogradation. Une faute de frappe sur le numéro produit le même effet, et un compte suspendu est réactivé. La seule trace est un `logger.warn` qui ne distingue pas création et promotion.

**À faire :** répondre « numéro déjà utilisé » par défaut ; réserver la promotion au super-admin avec un indicateur explicite, le nettoyage du cycle de vie du compte et une ligne d'audit en base.

### N2 — Bonus « meilleur agent » sans plafond, crédité dans un solde retirable — vérifié

- `POST /partners/admin/field/performance/bonus` est ouvert à `ADMIN` (`src/partners/field-performance.controller.ts:21-31`).
- Le montant n'est borné que par `@Max(999999999999.99)` (`src/partners/field-performance.dto.ts:12`).
- Le crédit va dans `availableTokens`, le solde de parrainage retirable (`src/referrals/referrals.service.ts:1671-1688`).

Les garde-fous existants (un bonus par période, mois clos, gagnant de rang 1, `issuedBy` enregistré) ne bornent pas le montant et n'exigent ni super-admin ni OTP finance. Saisir un montant en francs à la place de jetons a le même effet qu'une fraude.

**À faire :** super-admin et `RequireFinanceOtp`, plafond configuré, classement figé à la clôture du mois.

### N3 — Le passager fixe le tarif de sa sortie anticipée — vérifié

- Après un refus de changement de destination, `POST /bookings/:id/destination-change/recovery` en mode `passenger_exit` calcule le tarif à partir de `dto.coordinates` (`src/bookings/destination-changes/destination-recovery.service.ts:48-53`).
- Le seul contrôle porte sur les bornes géographiques et un horodatage fourni par le client (`destination-recovery.policy.ts:5-12`).
- Le tarif vaut `prix × distance parcourue / distance prévue`, la distance parcourue étant mesurée jusqu'au point fourni (`src/bookings/bookings.service.ts:1174`), puis il est verrouillé et la réservation passe à `COMPLETED` sans action du conducteur.

**Scénario :** le passager à bord demande une destination que le conducteur refusera, puis déclare être descendu à son point de départ. Le tarif tombe au minimum de 1 500 FC ; le gain du conducteur et la base de commission suivent.

Le flux voisin fait correctement : `booking-destination-changes.service.ts:307-317` utilise la position du conducteur enregistrée côté serveur, avec contrôle de fraîcheur.

**À faire :** mesurer la distance depuis la dernière position serveur du conducteur, ou refuser un point trop éloigné d'elle ; envoyer le devis au conducteur.

### N4 — `DELETE /trips/:id` supprime trajet et réservations sans garde de statut — vérifié

`src/trips/trips.service.ts:1630-1711` : les seuls refus concernent un trajet issu d'une demande et un passager encore à bord. Le statut du trajet n'est jamais regardé, et les trois écritures (annulation en masse, suppression des réservations, suppression du trajet) sortent de toute transaction.

- Sur un trajet à venir ou en cours, les passagers acceptés perdent leur réservation sans notification.
- Sur un trajet terminé, les réservations payées, l'historique du passager et les gains liés disparaissent.
- Si une clé étrangère bloque la suppression, l'annulation est déjà validée : passagers annulés en silence, places non rendues, réponse 500.

**À faire :** n'autoriser la suppression que pour un trajet à venir sans réservation active ; sinon passer par le flux d'annulation, dans une transaction, avec notifications et suppression logique.

### N5 — Un dépôt FlexPay dont la réponse d'initiation est perdue reste en attente pour toujours — vérifié

- Sur timeout ou 5xx, le paiement reste `PENDING` avec `orderNumber` nul (`src/payments/payments.service.ts:332-334`, `1374-1384`) ; FlexPay n'attribue le numéro de commande que dans la réponse.
- Le callback est rejeté faute de numéro enregistré (`src/payments/flexpay-deposit-evidence.ts:11-19`).
- Le rapprochement abandonne à chaque passage (`payments.service.ts:172`) ; l'outil admin ne fait que signaler `MISSING_PROVIDER_ORDER`.

Si le client a validé la demande sur son téléphone, il est débité sans jetons, réservation ni abonnement, et sans alerte. Effets secondaires : la réservation ne peut plus recevoir de tentative électronique, et l'abonnement en jetons est refusé indéfiniment (« Un paiement Pro est déjà en cours »).

Ce trou est la contrepartie du correctif du constat M2 du 26 novembre (un callback ne lie plus jamais un numéro de commande). Les retraits ont déjà la solution : `reconcileFlexPayDriverPayout(paymentId, orderNumber?)` lie un numéro saisi par un opérateur après vérification auprès du prestataire.

**À faire :** traiter le numéro du callback ou d'un opérateur comme un indice, lié seulement si la vérification FlexPay renvoie la même référence marchande, le même montant et la même devise ; état « à revoir » avec alerte pour les dépôts sans numéro.

### N6 — N'importe quel utilisateur peut pousser une notification à titre libre vers 50 comptes quelconques — vérifié

- `POST /conversations` accepte jusqu'à 50 `participantIds` et un `title` de 200 caractères (`src/chat/dto/conversation.dto.ts:27-37`). Hors réservation, le seul contrôle est l'existence des comptes (`src/chat/chat.service.ts:81-88`).
- Ce titre devient le titre de la notification système (`chat.service.ts:808-810`), et une ligne est écrite dans la boîte de réception de chaque destinataire.

**Scénario :** conversation titrée « Zwanga Sécurité – compte suspendu » avec un message demandant le PIN. Débit possible : 20 créations par minute × 50 destinataires. Les identifiants de comptes se collectent dans les listes de trajets et de réservations.

**À faire :** titre de notification fixe ; conversations hors réservation limitées aux utilisateurs partageant une réservation, ou au support.

### N7 — Tickets support sans borne de taille ni pagination — vérifié

- `message` et `content` n'ont pas de `@MaxLength` (`src/support/dto/support-ticket.dto.ts:36-38`, `123-126`).
- Le fil entier est chargé avec ses relations à chaque lecture, et renvoyé après chaque écriture (`src/support/support.service.ts:578-582`, `597-608`).

Un compte qui poste des messages de près de 100 Ko à 30 par minute constitue un ticket de 100 Mo en une demi-heure. Chaque lecture, y compris par un admin, le matérialise plusieurs fois en mémoire ; quelques lectures concurrentes font tomber l'instance.

**À faire :** `@MaxLength(4000)`, pagination des messages, réponse limitée au nouveau message.

### N8 — Tous les clients anonymes partagent un seul quota par route — vérifié dans le code et l'IaC, valeur de production à confirmer

- Sans `TRUSTED_PROXY_CIDRS`, `trust proxy` vaut `false` et `main.ts:177-178` se contente d'un avertissement.
- La variable n'apparaît dans aucun `.tf`, `.tfvars`, profil ou workflow.
- Le traceur anonyme est alors `ip:<nœud ALB>` (`src/common/guards/throttler.guard.ts:8-13`), partagé par toutes les tâches via Redis.

**Effets :** toute la base d'utilisateurs se partage environ 10 connexions, 20 rafraîchissements de jeton et 3 OTP de réinitialisation par minute et par nœud ALB. Un pic matinal produit des 429 sans attaquant. Un seul client suffit à bloquer la connexion de tous, et les callbacks de paiement publics peuvent être forcés en 429.

**À confirmer :** un paramètre SSM créé hors Terraform sous `/env/` serait découvert automatiquement.

**À faire :** injecter les CIDR des sous-réseaux de l'ALB et refuser le démarrage en production sans eux ; ajouter un test de politique.

### N9 — La sonde de l'ALB vise le contrôle profond et limité en débit — vérifié

- `infra-aws/production.auto.tfvars:53` et `infra-aws/profiles/capacity-175.tfvars.json:26` imposent `alb_health_check_path = "/health"`, contre le défaut `/health/live`.
- `/health` interroge la base, Redis et le schéma, sous `@SensitiveThrottle(120, 60000)` (`src/health/health.controller.ts:26-50`). Le commentaire du contrôleur dit pourtant que la sonde de vie ne doit pas recycler les tâches pendant une panne partagée.

**Effets :** un redémarrage RDS mono-AZ ou une bascule Valkey marque toutes les cibles en échec ; les tâches de remplacement s'arrêtent au démarrage, qui exige Redis et le contrôle complet. Combiné à N8, deux requêtes par seconde sur `GET /health` épuisent le quota partagé avec la sonde : celle-ci reçoit 429 et la flotte est recyclée tant que le filet dure.

**À faire :** supprimer les deux surcharges ; garder `/health` pour les alarmes ; ajouter une assertion dans `test/*.test.cjs`.

### N10 — Une identité Google ou Apple survit à la réinitialisation du PIN et à la promotion admin — vérifié

- L'inscription ne prouve pas la possession du numéro par défaut : `REGISTRATION_PHONE_OTP_REQUIRED` vaut `'false'` (`src/auth/auth.service.ts:1711-1726`).
- La réinitialisation du PIN n'écrit que le mot de passe et les jetons ; la promotion admin n'efface pas `googleId`, `appleId` ni `email` (`src/admin/admin-account.provisioning.ts:111-123`).
- La connexion OAuth ne refuse pas les rôles back-office (`auth.service.ts:1099-1112`, constat A4 du 26 novembre).

**Scénario :** l'attaquant appelle `POST /auth/google/mobile` avec son propre jeton Google et le numéro de la victime. La victime récupère plus tard le compte par réinitialisation du PIN, mais l'attaquant s'y reconnecte par Google quand il veut : portefeuille, trajets, pièces d'identité. Si ce numéro est ensuite promu marketeur ou admin, la connexion Google délivre un JWT back-office sans mot de passe.

**À faire :** preuve du numéro obligatoire dans le code, pas seulement en configuration ; effacer les identifiants OAuth à la réinitialisation du PIN et à la promotion ; refuser l'OAuth pour les rôles back-office.

---

## Élevée — constats connus, toujours ouverts

État recontrôlé dans le code le 14 décembre.

| Id | Constat | Preuve actuelle |
| --- | --- | --- |
| A2 | Changement de numéro par `PUT /users/me` sans PIN ni OTP, puis réinitialisation du PIN sur le nouveau numéro : prise de contrôle durable depuis une session volée | `src/users/users.service.ts:362-368` : seul le rôle admin est bloqué |
| R1 | Sessions WebSocket fantômes : après 6 entrées orphelines, un conducteur ne reçoit plus le temps réel jusqu'à l'expiration du JWT | `src/common/services/ws-session.service.ts:62-88` : `sessions.set` après trois `await`, sans contrôle de `socket.connected` |
| R2 | À l'arrêt d'une tâche, les crons valident encore des écritures après le retrait de l'outbox et la fermeture de Redis | Aucune référence à `SchedulerRegistry` dans `src` ; pas de `stopTimeout` pour l'API dans `infra-aws/ecs.tf` |
| S4 | L'API, le worker et les migrations utilisent le compte maître RDS | `infra-aws/ssm.tf:16`, `infra-aws/database.tf:23` |
| S2 | Le job de production donne le rôle AWS de déploiement à tout le code d'installation et de test ; actions référencées par tag | `.github/workflows/deploy.yml:9-11`, un seul job `test-build-deploy` |
| S3 | L'ancien workflow Cloud Run déploie à chaque push sur `master`, sans tests, avec une clé longue durée ; `main.yml` (Lightsail) est mort mais présent | `.github/workflows/gcloud.yml`, `main.yml` toujours suivis |
| M1 | Subvention du premier trajet sans plafond sur un prix libre (critique le 26 novembre) | `pricePerSeat` n'a qu'un `@Min(0)` (`src/trips/dto/trip.dto.ts:114-116`) ; aucun plafond trouvé. Activation en production à confirmer |
| M3 | Jetons gratuits convertis en gains retirables par un trajet complice | `src/driver-settlements/driver-settlements.service.ts:728-741` : aucun contrôle d'origine des jetons |
| M6 | Rien n'est repris après un remboursement : Zwanga peut payer deux fois | `reverseBookingReward` (`src/referrals/referrals.service.ts:875`) n'a toujours aucun appelant hors des tests |
| H1 | Une alerte SOS n'atteint ni opérateur ni contact | `src/safety/safety.service.ts:530`, `704` : `TODO` en place ; `trustedContactMessagesEnabled()` renvoie `false` |
| F1 | Sur un trajet issu d'une demande, la seule confirmation du conducteur termine la course et débite les jetons du passager, sans preuve GPS ni durée minimale | Voir « État des constats antérieurs » |
| A3 | La position d'un passager est diffusée à toute la salle du trajet, co-passagers compris | `src/tracking/tracking.gateway.ts:287-297`, alors que la lecture REST est réservée au conducteur |
| — | API Google Maps et Yandex ouvertes sans authentification : quota facturé exposé | 7 et 4 routes `@Public()` (`src/google-maps/google-maps.controller.ts:34-87`) |

Le défaut de test sur les demandes de fusion s'ajoute à S2 : les tests ne tournent que dans les workflows de déploiement (`release`, staging manuel). Une fusion vers `master` ne déclenche que le build Docker et le scan de secrets.

---

## Moyenne

### Constats nouveaux

| Id | Constat | Preuve | À faire |
| --- | --- | --- | --- |
| N11 | Ajustements manuels de jetons ouverts aux admins simples : jusqu'à 1 000 000 jetons par appel, 5 par minute, sans OTP. `docs/admin-account-provisioning.md` et `docs/finance/admin-token-wallet-management.md` les réservent au super-admin. Combiné à M3, ces jetons deviennent des gains retirables. | `src/admin/admin.controller.ts:416-418`, `src/wallet/wallet.service.ts:208-210` | Super-admin et OTP finance, ou corriger la documentation et le titre trompeur de `admin-adjustment.spec.ts:150`. |
| N12 | `resolve-not-paid` et `close-late-success` libèrent des fonds de retrait conducteur pour un admin simple, sur une preuve en texte libre, alors que `retry` exige super-admin et OTP. Le conducteur peut retirer une seconde fois pendant que le premier virement s'exécute encore. | `src/driver-settlements/driver-payout-recovery.controller.ts:67-121` | Super-admin et OTP ; refuser sans statut terminal vérifié chez le prestataire. |
| N13 | `POST /subscriptions/subscribe` sans verrou ni idempotence : une seconde requête annule l'abonnement en attente de la première, qui n'est pas encore lié à son paiement, et déclenche un second débit. Résultat : double paiement pour 30 jours, ou paiement reçu sur un abonnement annulé. | `src/subscriptions/subscriptions.service.ts:812-816`, `303-306` | Verrou de ligne utilisateur ; créer et lier le paiement avant l'appel au prestataire ; index unique partiel. |
| N14 | `PUT /trips/:id` avec `status: "upcoming"` rouvre un trajet terminé ou annulé : contournement du quota de 5 publications par jour et des contrôles de la reprogrammation. | `src/trips/save-trip-details-update.ts:25`, `src/trips/trips.service.ts:1119`, `1325` | Retirer `status` de l'affectation générique ; refuser toute édition d'un trajet terminé ou annulé. |
| N15 | L'expiration d'un trajet en cours passe les réservations à `expired` même si le paiement est capturé : passager débité, aucun gain conducteur, et la notification affirme qu'aucun paiement n'a été déclenché. **Code non commité.** | `src/trips/ongoing-expiry/typeorm-ongoing-trip-expiry.repository.ts:144-152` | Exclure ou router vers un règlement les réservations au paiement capturé ou en cours. |
| N16 | L'âge d'un trajet en cours est mesuré depuis `startedAt`, qui survit à la pause : un trajet repris après 5 heures expire au passage suivant ; un trajet en pause n'expire jamais. **Code non commité.** | `typeorm-ongoing-trip-expiry.repository.ts:43-46`, `src/trips/trips.service.ts:1795-1824` | Enregistrer l'heure de la dernière reprise ; donner une expiration aux trajets en pause. |
| N17 | La file de rapprochement des paiements n'a ni état terminal ni plafond de tentatives : les dossiers insolubles (N5, N13) sont réessayés toutes les 15 minutes pour toujours, sur 5 dossiers par 10 secondes partagés entre prestataires. | `src/payments/payment-reconciliation.service.ts:16-110` | État « à revoir » après N tentatives, avec alerte ; une voie par prestataire. |
| N18 | La désactivation et la suppression admin d'une demande de trajet contournent l'annulation métier : réservation et offre acceptée laissées en place, deux suppressions hors transaction. | `src/admin/admin.service.ts:1217-1241` | Passer par `TripRequestsService.cancel` ; suppression logique limitée aux statuts terminaux. |
| N19 | Un dossier complémentaire peut être chiffré mais jamais accepté tant que le dossier parent est ouvert : `canAccept` vaut vrai, l'acceptation renvoie 409 à chaque fois. **Code non commité.** | `src/pro-services/document-case.continuation.ts:21-30`, `pro-service.store.ts:338-345` | Exempter le parent du contrôle, ou refléter le contrôle dans `canAccept`. |
| N20 | Migrations sur la production en service sans verrou d'exécution ni délais par défaut : 79 migrations sur 165 ne fixent pas de `lock_timeout`. L'attente de 10 minutes du workflow laisse la tâche orpheline, et une relance démarre une seconde exécution en parallèle. | `src/database/typeorm-options.ts:115-120`, `.github/workflows/deploy.yml:207`, `258-260` | Verrou consultatif autour de `migration:run`, délais par défaut, arrêt de la tâche à l'expiration. |
| N21 | Budget OTP épuisable par un anonyme : 10 appels à `POST /users/phone/send-otp` bloquent pour 24 heures tous les OTP d'un numéro, y compris l'OTP finance d'un super-admin ; deux ou trois adresses suffisent à consommer le budget global de 10 000 envois. Chaque envoi efface aussi les codes en attente des autres usages. | `src/otp/otp-send-budget.ts:8-32`, `src/otp/otp.service.ts:74-78` | Budgets séparés pour les usages authentifiés ; préfixes de pays autorisés pour les envois anonymes. |
| N22 | Le changement de mot de passe admin ne révoque pas les sessions, contrairement au changement et à la réinitialisation du PIN. | `src/auth/auth.service.ts:732-737` | Annuler `accessToken` et `refreshToken` dans la même mise à jour. |
| N23 | Le DTO du callback FlexPay, combiné à `forbidNonWhitelisted`, rejette en 400 tout callback contenant un champ non listé (montant, devise, téléphone). **À confirmer** : le format réel n'est pas dans le dépôt. | `src/payments/dto/payment.dto.ts:86-189`, `src/main.ts:194` | Chercher les 400 sur `*/flexpay/callback` dans les journaux ; pipe dédié sans rejet des champs inconnus. |
| N24 | Les signatures ECDSA PawaPay utilisent l'encodage DER par défaut de Node, alors que la RFC 9421 prévoit `r\|\|s` brut. Si PawaPay suit la RFC, tous les callbacks signés sont rejetés en production. **À confirmer.** | `src/payments/pawapay-signature.ts:105`, `191-197` | `dsaEncoding: 'ieee-p1363'` ; vecteur de test issu d'un vrai callback. |
| N25 | Boîte de notifications sans limite ni rétention ; chaque ligne renvoie `fcmToken`, `errorMessage` et `messageId`. N6 permet de la gonfler chez une victime. | `src/notifications/notifications.controller.ts:59-70` | DTO borné (1 à 100), projection des champs d'affichage, tâche de rétention. |
| N26 | L'envoi d'un message de chat attend la livraison push et garde un des 64 créneaux WebSocket partagés avec `/tracking` : pendant un ralentissement FCM, une vingtaine d'utilisateurs en conversation bloquent les mises à jour GPS de l'instance. | `src/chat/chat.service.ts:252-254`, `src/common/services/ws-session.service.ts:124` | Passer les push de chat par l'outbox transactionnelle existante. |
| N27 | Un client anonyme peut occuper les quatre créneaux d'inférence globaux du chatbot ; `POST /google-maps/directions`, anonyme, écrit des entrées de 7 jours dans le Redis partagé avec le limiteur. | `src/chatbot/chatbot-history.ts:79-87`, `src/google-maps/google-maps.service.ts:751` | Créneaux réservés aux comptes authentifiés ; cache compact à durée courte. |
| N28 | Le worker BullMQ jette la cause de chaque échec : une tâche qui échoue à chaque passage ne laisse qu'un compteur. | `src/background-jobs/jobs.runtime.ts:106-110` | Journaliser la classe et le message d'erreur avant de relancer. |
| N29 | L'ancienne route `POST /users/kyc` approuve automatiquement une identité sur la seule ressemblance faciale, seuil 40 % par défaut, si `AWS_REKOGNITION_KYC_ENABLED=true` et `AWS_KYC_ENABLED` différent de `true`. Le même selfie envoyé comme pièce et comme photo passe. **Valeur de production à confirmer** ; le `.env` local a cette combinaison. | `src/users/users.service.ts:565-567`, `src/common/services/kyc-validation.service.ts:55-57` | Ne jamais approuver depuis ce chemin ; désactiver la route quand Didit ou AWS KYC est le fournisseur. |
| N30 | Le quota de 5 publications par jour s'applique aussi aux trajets privés créés par l'acceptation d'une demande : un conducteur sans abonnement ne peut pas accepter une sixième course. **Règle métier à confirmer.** | `src/trips/trips.service.ts:311-313`, `2955-2971` | Si non voulu, ne compter que les trajets publics. |

### Constats connus, toujours ouverts

| Id | Constat | Preuve actuelle |
| --- | --- | --- |
| D3 | Liens de suivi publics non révocables, valables jusqu'à 168 heures après annulation de la réservation : position en direct, nom et plaque du conducteur | `revokedAt` n'est écrit nulle part (`src/tracking/tracking.service.ts:72`, `114`) |
| M4 | Retraits conducteur et parrainage vers n'importe quel numéro, sans PIN ni OTP | `src/driver-settlements/driver-settlements.service.ts:1123`, `src/referrals/referrals.service.ts:903` |
| A4 | Connexion OAuth sans refus des rôles back-office ; liaison par email sans `email_verified` | `src/auth/auth.service.ts:1099-1112` |
| R3 | Un seul balayage SQL en échec ferme toutes les sockets de la tâche | `src/common/services/ws-session.service.ts:101-117` |
| R4 | Redis conditionne toute requête HTTP : 503 partout pendant une bascule Valkey, callbacks de paiement compris | `src/common/services/redis-throttler.storage.ts:15-17` |
| I2 | Une panne totale ne déclenche aucune alarme ; les exceptions non interceptées ne sont écrites que dans un fichier du conteneur | `infra-aws/monitoring.tf:165-224`, `src/common/logger/logger.module.ts:58-67` |
| — | N'importe quel membre peut ajouter ou retirer un participant d'une conversation, support compris | `src/chat/chat.service.ts:259-296` |
| — | `photoUrl` de véhicule libre : URL présignée d'une heure pour toute clé S3 hors `kyc/` | `src/vehicles/dto/vehicle.dto.ts:42-45`, `src/vehicles/vehicles.service.ts:427-436` |

---

## Seconde passe — progression des courses, dispatch, dette cash, financement

Zones couvertes : progression automatique (embarquement, arrivée, absence), interruption conducteur, temps d'attente, crons et dispatch des demandes, fonctions SQL de commission cash et de dette conducteur, règlement ZwangaPro, bonus de bienvenue, reste de `src/financing`. Le cœur SQL cash, les verrous du financement et la cohérence Redis/PostgreSQL du dispatch sont solides (voir « Protections solides »). Les défauts restants sont surtout des règles métier.

### Élevée

#### N31 — Un conducteur peut accumuler une dette de commission illimitée sans pénalité ni restriction, en ne confirmant jamais l'encaissement — vérifié, **actif seulement si `driver_cash_exception_rollout.enabled` est vrai en production**

- Une dette existante n'empêche pas l'exception de commission cash : elle fait partie des conditions qui l'accordent (`src/database/migrations/sql/driver-cash-exceptions.ts:56-62`). L'exception désactive ensuite le contrôle de fonds de `zwanga_cash_sync`, qui ajoute simplement la commission à `debtTokens` (`1780000145000-DriverCashExceptions.ts:32-41`).
- La pénalité de 3 000 FC, le numéro d'occurrence et la restriction à partir de 4 occurrences ne sont appliqués que par le déclencheur sur `cashReceivedAt` (`driver-cash-exceptions.ts:112-138`). Seule la confirmation du conducteur écrit ce champ (`src/bookings/cash-receipts.service.ts:147-157`).
- Le passager peut basculer en cash toute réservation terminée et non payée (`src/bookings/token-cash-fallback.service.ts:47-48`), et la garde de publication ne bloque pas un trajet qui n'accepte pas le cash (`cash-commission-credit.ts:134`).

**Scénario :** le conducteur publie des trajets payables en jetons uniquement ; ses passagers ne paient pas et basculent en cash à l'arrivée ; il encaisse tout et ne confirme jamais. Pas de pénalité, pas d'occurrence, pas de restriction, et la commission s'empile en dette. Les encaissements non confirmés repoussent aussi indéfiniment la désactivation.

**À faire :** compter l'occurrence et appliquer la pénalité à l'autorisation de l'exception ou à la fin de la course, pas à la confirmation ; refuser l'autorisation si une exception non confirmée existe déjà ou si la dette dépasse un petit plafond.

### Moyenne

| Id | Constat | Preuve | À faire |
| --- | --- | --- | --- |
| N32 | Le conducteur fixe le tarif d'interruption de ses passagers par les coordonnées envoyées dans sa requête : la position serveur `trip.currentLocation` n'est qu'un repli. Coordonnées égales au point d'arrivée = devis à 100 % du prix ; pour descendre, le passager doit l'accepter. Symétrique de N3. | `src/trips/trips.service.ts:1983-1986`, `src/trips/driver-interruption.workflow.ts:112-113` | Ignorer `dto.coordinates` et figer `trip.currentLocation` sous verrou, ou n'accepter qu'un point à moins de 100 m d'une position serveur fraîche. |
| N33 | Frais d'attente à la prise en charge calculés sur la seule position du conducteur et l'heure de sa confirmation : un conducteur garé qui confirme l'embarquement 25 minutes après facture 20 minutes au passager (2 000 FC, plafond 5 500 FC). | `src/bookings/progression/automatic-boarding.service.ts:109-116`, `src/bookings/waiting/booking-waiting-progress.service.ts:61-62`, `waiting.policy.ts:70-86` | Arrêter l'attente au premier échantillon où les deux téléphones sont ensemble, même en confirmation manuelle. |
| N34 | Passage en `NO_SHOW` quand le passager est au point de prise en charge et que le conducteur repart après 10 minutes, sans preuve de rapprochement ; à l'inverse, un passager vraiment absent n'est jamais classé `NO_SHOW`. Aucune pénalité financière trouvée en aval. | `src/bookings/progression/automatic-boarding-absence.service.ts:64-100` | Exiger que le conducteur se soit approché du passager ; classer « passager présent, véhicule parti » en abandon ou incertain. |
| N35 | Le retrait des conducteurs restreints peut être bloqué pour tous par 10 conducteurs impossibles à désactiver (réservation `boarding_uncertain` ou réservation ouverte sur un trajet terminé) : toujours les mêmes, toutes les 30 secondes, sans prochaine échéance. | `src/driver-finance/cash-restriction-retirement.service.ts:21-29`, `account-lifecycle.service.ts:17-24`, `79-80` | Mêmes exclusions dans la requête de sélection, ou compteur de tentatives et `nextAttemptAt`. |

### Faible

| Id | Constat | Preuve |
| --- | --- | --- |
| N36 | Libération d'un conducteur en retard : contrôle sur une copie du trajet en cache, puis annulation et réouverture dans deux transactions séparées. L'annulation est revérifiée sous verrou (l'embarquement la bloque), mais si la réouverture échoue après l'annulation, la demande reste `DRIVER_SELECTED` sur un trajet sans réservation jusqu'à son expiration. | `src/trip-requests/trip-requests.service.ts:2267-2301`, `trip-request-recovery.service.ts:48-117` |
| N37 | Le crédit cash des six premiers trajets n'a pas de plafond de montant et saute tous les contrôles de fonds, dette comprise ; un « trajet » couvre toutes ses réservations, à prix libre. | `1780000118000-DriverCashSixTripCredit.ts:69-75`, `94` |
| N38 | L'expiration des trajets en cours expire aussi les réservations cash dont le passager est embarqué : la réserve de commission et le crédit sont libérés, alors que `assertNoUnfinishedBoarding` traite ces réservations comme une course inachevée. **Code non commité**, même requête que N15. | `src/trips/ongoing-expiry/typeorm-ongoing-trip-expiry.repository.ts:145-150` |
| N39 | Un fournisseur peut passer seul un contrat livré à `returned`, ce qui arrête le recouvrement automatique ; seul un indicateur dans la réponse API le signale, sans file de revue. | `src/financing/fulfilment/credit-delivery.service.ts:103-119`, `trip-credit-repayment.worker.ts:105` |
| N40 | Cron d'avertissement d'expiration des demandes : sans claim ni outbox, chaque réplica envoie le même push ; lecture sans `take` avec trois relations. | `src/trip-requests/trip-requests.service.ts:3292-3351` |
| N41 | Retour de `NO_SHOW` à `ACCEPTED` sans contrôle de places ; recomptage des places hors verrou, qui peut écraser une acceptation concurrente. | `typeorm-automatic-boarding.repository.ts:53`, `src/bookings/bookings.service.ts:431-456` |
| N42 | `markExpiredTripRequests` : une ligne en échec déterministe bloque à chaque passage toutes les expirations suivantes (lot pris en tête, sans try/catch par ligne). **À confirmer** : aucune cause d'échec concrète trouvée. | `src/trip-requests/trip-requests.service.ts:3063-3099` |
| N43 | Bonus de bienvenue (500 jetons) unique par identifiant de compte, pas par identité : plusieurs comptes KYC d'une même personne le reçoivent, ce qui alimente M3. **À confirmer** : unicité des pièces d'identité non vérifiée. | `1780000052000:10-22` |

---

## Faible

| Domaine | Constat | Preuve |
| --- | --- | --- |
| Exposition | Swagger (interface et JSON) monté sans condition d'environnement, routes admin comprises. | `src/main.ts:272-273` |
| Exposition | Le transfert de jetons sert d'oracle : 404 ou solde insuffisant selon l'existence du compte, et la réponse renvoie nom, email, téléphone et identifiant du destinataire. | `src/wallet/wallet.service.ts:552`, `657-672` |
| Exposition | Les routes de callback FlexPay publiques renvoient l'enregistrement de paiement brut. | `src/payments/payments.controller.ts:44-50` |
| Exposition | Un agent terrain peut énumérer nom complet et identifiant de tous les utilisateurs actifs non parrainés, comptes back-office compris. | `src/partners/field-requests.service.ts:27-40` |
| Exposition | Messages d'erreur des prestataires de cartes renvoyés aux anonymes (état de facturation et de quota). | `src/google-maps/google-maps.service.ts:282-286` |
| Authentification | OAuth Google web sans paramètre `state` ; `POST /users/pin/change` vérifie l'ancien PIN avant l'OTP et répond par un 401 distinct ; suppression de compte sans ré-authentification ; mode de contournement de la signature Didit activable par configuration. | `src/auth/strategies/google.strategy.ts:21-26`, `src/users/users.service.ts:1024-1032`, `259-314`, `src/users/didit-kyc.service.ts:833-843` |
| Robustesse | Identifiants non-UUID et violations de clé étrangère renvoyés en 500 avec un journal d'erreur : pas de `ParseUUIDPipe` sur les anciens contrôleurs, pas de correspondance pour 22P02 et 23503 dans le filtre. | `src/common/filters/api-exception.filter.ts` |
| Robustesse | Listes héritées sans borne : avis, demandes, transactions, gains, retraits, KYC en attente, détail utilisateur admin. | `src/common/legacy-page.ts:17-20`, `src/payments/payments.service.ts:718-725`, `src/admin/admin.service.ts:306`, `779` |
| Robustesse | La modération d'image laisse passer l'upload si Rekognition échoue ; clients S3 et Rekognition sans délai. | `src/common/services/file-upload.service.ts:94-102`, `src/common/services/s3.service.ts:23-25` |
| Robustesse | Aucun gestionnaire `unhandledRejection` propre à l'application ; la règle ESLint `no-floating-promises` n'est qu'un avertissement ; `noImplicitAny` désactivé. | `eslint.config.mjs`, `tsconfig.json` |
| Back-office | Une version annoncée par erreur puis retirée bloque toutes les annonces suivantes ; un devis ou un changement de statut opérateur n'est pas lié à la révision du dossier consultée. | `src/app-updates/app-updates.service.ts:72-78`, `src/pro-services/pro-service.workflow.ts:152-190` |
| Sécurité des personnes | Alerte de sécurité rattachable à n'importe quel `tripId`, avec un type système choisi par le client, réexaminée chaque minute par chaque instance pendant 24 heures. | `src/safety/safety.service.ts:243-278` |
| Infrastructure | Tâche d'import `pg_restore --clean` vers la production toujours enregistrée ; étiquettes ECR modifiables ; RDS mono-AZ avec sauvegardes de 7 jours dans le même compte. | `infra-aws/database-import.tf:29-38`, `infra-aws/ecr.tf` |
| Infrastructure | La rotation de la clé privée App Store, affichée dans un terminal le 8 décembre, n'est pas confirmée. | `infra-aws/docs/CHANGELOG.md:1068`, `1106` |
| Local | `docker-compose.yml` : sonde sur `/api/v1/health`, chemin exclu du préfixe, donc conteneur toujours en échec ; mot de passe PostgreSQL par défaut en dur ; Redis sans mot de passe et Grafana aux identifiants par défaut publiés sur l'hôte. | `docker-compose.yml:7`, `79`, `128` |
| Poste de travail | `.env` local : clé IAM AWS longue durée, identifiants de prestataires pointant vers les hôtes de production FlexPay, `FLEXPAY_CALLBACK_BASE_URL` sur `api.zwanga.cd`. Cinq plans Terraform non suivis contiennent l'état complet, secrets compris. Node local 24.11.0 pour un moteur exigé à 24.22.1 ou plus. | Fichiers locaux, non suivis par Git |

---

## État des constats antérieurs

| Constat | État au 14 décembre |
| --- | --- |
| S1 — Secrets dans l'historique Git (`infra-aws/tfplan`) | Historique réécrit : le commit n'est plus atteignable depuis aucune référence. Les versions des paramètres SSM dans le dernier plan local sont cohérentes avec une rotation faite. Purge des copies côté GitHub non vérifiable d'ici. |
| D1 — Entités brutes dans les réponses de réservation | Corrigé : `BookingResponseInterceptor` et listes blanches explicites de champs (`src/bookings/booking-response.ts`) ; le téléphone du conducteur n'est renvoyé qu'aux réservations acceptées sur un trajet à venir ou en cours. |
| B1 — Annulation passager en pleine course | Corrigé : l'embarquement bloque l'annulation (`cancel-booking.ts`). |
| M2 — Rejeu d'un callback FlexPay | Corrigé : un callback ne lie plus de numéro de commande. Effet de bord : N5. |
| Dépendances | 1 alerte modérée réapparue (`protobufjs`), correctif disponible. |
| A1, A2, R1, R2, S2, S3, S4, M1, M3, M6, H1, A3, A4, D3, M4, R3, R4, I2, F1 | Ouverts (voir plus haut et ci-dessous). M1 : toujours aucun plafond de subvention ni prix maximal par place. |
| F1 — Débit de jetons sur la seule déclaration du conducteur | **Ouvert.** Sur un trajet issu d'une demande (`rideConfirmationMode` : `driver_only`), deux déclarations du conducteur passent la réservation à `COMPLETED` avec `manual_driver_confirmation` (`src/ride-declarations/commands/declare-ride-stage.service.ts:196-236`). `finishManualRideEffects` accepte cette méthode et appelle `settlePaymentAfterArrival`, qui capture les jetons (`src/bookings/bookings.service.ts:2470-2481`, `1990-1998`). Seuls l'ordre temporel, l'état du trajet et l'embarquement préalable sont contrôlés ; ni position serveur ni durée minimale. |
| D2 — Détournement du jeton push | **Partiellement ouvert.** `updateFcmToken` attribue toujours n'importe quel jeton à l'appelant et le retire à son titulaire (`src/users/users.service.ts:860-881`), et les envois Expo partent sans jeton d'accès. La fuite qui donnait accès au jeton (D1) est fermée ; l'exploitation suppose de l'obtenir autrement. |

---

## Protections solides à conserver

- **Sessions :** empreinte du jeton comparée en base à chaque requête, à temps constant ; rôle, statut et obligation de changement de mot de passe relus en base ; rotation du jeton de rafraîchissement par compare-and-swap.
- **Paiements :** un appelant anonyme ne peut pas marquer un paiement réussi ; l'état ne change qu'après revérification auprès du prestataire de la référence, du numéro de commande, du montant et de la devise ; états terminaux non régressables.
- **Portefeuille :** verrou de ligne, recontrôle des doublons sous verrou, index uniques partiels, contraintes CHECK, transferts verrouillés dans un ordre déterministe ; montants calculés côté serveur.
- **Retraits et parrainage :** réservation sous verrou, clés d'idempotence, récompense unique par source, délai de 7 jours, anti-auto-parrainage.
- **Courses :** places comptées sous verrou, acceptation des demandes et négociation sous verrou de ligne, un seul trajet en cours par conducteur garanti par un index unique.
- **Contrôle d'accès :** chaque route back-office porte un contrôle de rôle, de permission ou d'appartenance effectif ; isolement par organisation dans `partners` ; aucune injection SQL trouvée, tris et filtres en liste blanche.
- **Uploads :** octets magiques, ré-encodage sharp avec suppression des EXIF, clés UUID générées côté serveur, objets S3 privés, KYC exclu des URL présignées.
- **WebSocket :** JWT vérifié à la poignée de main, session revalidée toutes les 10 secondes, autorisation par événement, salles possédées par le serveur.
- **Tâches de fond :** aucun planificateur ne déclenche deux fois un mouvement d'argent entre réplicas ; baux SQL et `SKIP LOCKED` ; worker BullMQ borné.
- **Progression et dispatch :** embarquement, absence et arrivée automatiques par `UPDATE` conditionnels (statut, horodatage exact de la position, destination) ; dispatch séquentiel cohérent entre Redis et PostgreSQL (clé Redis absente = échéance due, baux reprogrammés, outbox dans la même transaction, première acceptation sous verrou de la demande).
- **Dette cash et financement :** `zwanga_cash_sync` sérialisé par le verrou du portefeuille et idempotent ; réserve bornée par une contrainte CHECK ; dette conservée à la suppression d'une réservation ; règlement ZwangaPro par journaux immuables et compensatoires ; même ordre de verrous (conducteur, portefeuille, crédit) partout ; autorisations du financement relues en base et liées à l'organisation.
- **Base :** pool de 10 par tâche, délais de requête 30 s et de verrou 5 s, `synchronize` impossible en production.
- **Infrastructure :** RDS et Valkey privés, chiffrés, TLS imposé ; secrets en SSM SecureString sous KMS ; OIDC limité à la branche `release` ; déploiement par digest avec retour arrière automatique ; conteneur non-root ; contrôle gitleaks.

---

## Méthode et limites

- **Méthode :** six revues parallèles par domaine (authentification, paiements, cycle de course, temps réel et intégrations, back-office, infrastructure), chacune en lecture du contrôleur jusqu'au dépôt de données, puis une seconde passe à deux revues sur la progression des courses, le dispatch, la dette cash et le financement. Chaque constat élevé ou critique a ensuite été recontrôlé séparément sur ses lignes décisives ; un constat de la seconde passe fondé sur une prémisse inexacte (annulation passager après embarquement, en réalité bloquée sous verrou) a été ramené à sa partie réelle (N36).
- **Lecture statique.** Rien n'a été exécuté contre une application en service. Les scénarios sont des chemins de code, pas des exploitations rejouées.
- **Configuration de production inconnue.** Les valeurs réelles de `REGISTRATION_PHONE_OTP_REQUIRED`, `AWS_REKOGNITION_KYC_ENABLED`, `TRUSTED_PROXY_CIDRS`, `FIRST_TRIP_SUBSIDY_ENABLED` et des durées de jetons décident de l'exposition de N8, N10, N29 et M1.
- **Budget de revue réduit en cours de route.** Les revues ont été interrompues puis reprises avec un budget plus serré ; la couverture est donc inégale.
- **Zones non couvertes :**
  - score de détection d'embarquement (`boarding-detection.ts`), plausibilité des positions GPS reçues (vitesse, téléportation), internes de la réservation de vagues et de l'acceptation des demandes ;
  - parcours d'achat et d'acompte du commerce, activation des contrats de crédit, recouvrement et `zwanga_asset_wallet_debit` ;
  - effet des changements de destination et des frais d'attente sur la commission cash ;
  - relevés financiers et exports admin, fournisseurs Google et Apple de `store-management` ;
  - internes de `src/notifications` au-delà du service principal, audience et dépôt du SMS marketing, services KYC AWS et Didit en profondeur ;
  - les 165 migrations, profilées par motif et non relues une à une ; `infra-aws/environments` ;
  - les fichiers de test, qui n'ont pas été relus.
