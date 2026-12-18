# pawaPay v2 : parcours backend Zwanga

Ce module prépare les dépôts Mobile Money, les versements et les remboursements pawaPay pour la RDC. Les clients mobiles peuvent continuer à utiliser leurs parcours actuels ; aucun écran mobile n'est requis pour déployer ce backend. Les mouvements de fonds restent désactivés tant que les indicateurs correspondants ne sont pas activés.

## Secours de FlexPay

Les réservations, les recharges et les abonnements Mobile Money utilisent la voie
`deposits`. Les gains des conducteurs et les retraits de parrainage utilisent
`payouts`. Les cartes et les virements directs du back-office restent chez
FlexPay. Les règles de retrait des jetons, montants, devises et destinataires
s'appliquent avant l'envoi. Le serveur choisit le prestataire principal.
La valeur `preferredProvider` envoyée par un client ne peut pas placer
pawaPay devant un FlexPay disponible lorsque FlexPay est principal.

### Production pendant l’intégration

Conserver les réglages suivants tant que la recette de pawaPay reste ouverte.
Les deux premières lignes explicitent les valeurs par défaut du serveur.

```dotenv
PAYMENT_PRIMARY_PROVIDER=flexpay
PAYMENT_ENABLED_PROVIDERS=flexpay,pawapay
PAWAPAY_DEPOSITS_ENABLED=false
PAWAPAY_PAYOUTS_ENABLED=false
PAWAPAY_REFUNDS_ENABLED=false
PAWAPAY_RECONCILIATION_ENABLED=true
```

Avec cette configuration, seul FlexPay reçoit les nouvelles opérations.
Le rapprochement peut toujours vérifier des paiements pawaPay existants.
Le contrôle `check-pawapay.cjs --production` signale les voies désactivées
car il mesure la préparation du secours. Le test Postman en sandbox utilise
un profil distinct, limité à pawaPay pour éviter tout ordre FlexPay réel.

### Bascule après activation

| Situation | Traitement |
| --- | --- |
| Impossible de résoudre le nom, connexion refusée ou échec d'authentification avant le versement | La même transaction peut passer à l'autre prestataire. Un rejet explicite des identifiants d'encaissement sans commande ni URL permet aussi ce passage. |
| Délai dépassé, réponse 5xx, connexion interrompue, accusé de versement incertain | L'opération reste chez le prestataire initial. Attendre le callback, le rapprochement ou une vérification manuelle. Ne jamais la ressaisir sous une nouvelle clé. |
| Refus métier ou provision insuffisante | Pas de renvoi automatique à un autre prestataire. |
| Montant hors des limites pawaPay de l'opérateur, décimales refusées ou numéro de RDC non reconnu par pawaPay, avant tout envoi | L'autre prestataire autorisé peut prendre la même transaction, sans délai de mise à l'écart. Sinon la demande échoue avec un code exploitable par l'application. |
| Confirmation ou commande liée par un autre processus | Le verrou SQL protège la tentative existante. L'application renvoie son état sans deuxième envoi. |

En cas d'indisponibilité de FlexPay, les nouvelles opérations éligibles de la
voie concernée essaient pawaPay en premier pendant 60 secondes. Le délai est
partagé via Redis avec un repli local. Après expiration, FlexPay reprend sa
priorité. Le routage ne détermine jamais si une transaction est payée.
La référence Zwanga reste identique et l'UUID pawaPay est enregistré en base
avant le POST. La transaction SQL se termine avant l'appel réseau.

## Contrôle hors ligne

À la racine du backend avec Node 24 et les dépendances de développement installées,
exécuter les contrôles suivants. Le premier contrôle cible l'environnement courant.
Le second applique les exigences de production à la configuration locale.

```powershell
node scripts/check-pawapay.cjs
node scripts/check-pawapay.cjs --production
```

Le script lit `.env` et les variables du processus, avec priorité au processus.
Il masque toutes les valeurs. Le code de sortie vaut 0 si les contrôles locaux
passent, 1 si la configuration est incomplète et 2 si le fichier est illisible.
Il n'accède ni à AWS ni à pawaPay. Il ne prouve ni les droits du jeton, ni la
correspondance de la clé publique, ni le solde, ni la livraison des callbacks.

## Distinguer la page de retour et les callbacks

| Usage | Destination en développement | Configuration |
| --- | --- | --- |
| Retour du navigateur après paiement | `GET http://localhost:3001/payments/return/success` | `PAWAPAY_SUCCESS_URL` |
| Retour du navigateur après échec | `GET http://localhost:3001/payments/return/failed` | `PAWAPAY_FAILED_URL` |
| Dépôt | `POST /api/v1/payments/pawapay/deposits/callback` | API de recette et tableau de bord pawaPay |
| Versement conducteur ou parrainage | `POST /api/v1/payments/pawapay/payouts/callback` | API de recette et tableau de bord pawaPay |

Les deux URL de retour sont exposées par `GET /api/v1/payments/providers`.
Sur le PC, lancer `npm run dev -- -p 3001` dans `zwanga-web`. Sur un téléphone,
remplacer l’origine locale par celle du site HTTPS qui sert cette version.
La page ouvre `zwanga://payment-history` sans transmettre de statut. Seule la
consultation du paiement dans le compte authentifié permet de vérifier son état.

Pour une simulation locale, `PAWAPAY_CALLBACK_BASE_URL=http://127.0.0.1:5200/api/v1`
construit les chemins du backend. Ce réglage sera signalé par le contrôle de
préparation car la sandbox ne peut pas joindre le PC. Pour recevoir les
[callbacks pawaPay](https://docs.pawapay.io/v2/docs/what_to_know), remplacer
cette base par celle de l’API HTTPS de recette et enregistrer les deux URL
complètes dans le tableau de bord. Modifier le fichier `.env` seul ne met pas
à jour ce tableau. Éviter toute redirection et conserver l’hôte, le chemin et
le corps signés. La page web refuse les POST avec le statut 405 pour éviter
qu’un retour HTML 200 fasse perdre une notification au backend.

## Préparer la sandbox

Pour vérifier uniquement le jeton de test déclaré dans `.env`, utiliser
`node scripts/check-pawapay-sandbox.cjs`. Cette commande fait un seul GET
vers la [configuration active](https://docs.pawapay.io/v2/api-reference/toolkit/active-configuration)
de la sandbox. Elle affiche les opérateurs RDC, devises, types d'opération,
statuts et la compatibilité des chemins de callback. Elle ne suit aucune
redirection et ne demande ni solde ni transaction. Un HTTP 200 confirme
l'accès en lecture. Un statut `OPERATIONAL` ne garantit pas qu'un ordre signé
aboutira. Le script ne teste pas l'accessibilité des callbacks.

Pour un essai direct sur un backend de recette isolé, utiliser
`PAYMENT_ENABLED_PROVIDERS=pawapay` et `PAYMENT_PRIMARY_PROVIDER=pawapay`
avec un jeton sandbox et une base HTTPS de recette. Écarter les identifiants
FlexPay réels, utiliser une base de données de test et les
[numéros de test pawaPay](https://docs.pawapay.io/v2/docs/test_numbers).
Pour tester la bascule entre deux prestataires, utiliser ensuite la configuration
cible ci-dessous avec un double de test FlexPay. Ne pas donner à une base
de production la possibilité de créditer un paiement simulé.

1. Exécuter la migration `AddPawapayRefunds1780000045000` avec les autres migrations du backend.
2. Créer un jeton API sandbox pawaPay pour `PAWAPAY_API_TOKEN`. L'alias historique `PAWAPAY_TOKEN` est utilisé si le premier est absent ou vide. Un seul jeton suffit. Vérifier dans le compte marchand les droits sur les dépôts, les versements, la vérification de statut et les outils de configuration et de prédiction d'opérateur en RDC. Utiliser `PAWAPAY_API_BASE_URL=https://api.sandbox.pawapay.io` ou laisser le backend choisir selon `NODE_ENV`.
3. Définir `PAWAPAY_CALLBACK_BASE_URL` sur la base HTTPS de recette, préfixe `/api/v1` inclus. Sinon le backend peut hériter de `FLEXPAY_CALLBACK_BASE_URL`, puis de `PUBLIC_API_BASE_URL`. Ne jamais lier un environnement sandbox à la production. Enregistrer dans le tableau de bord marchand les deux URL complètes avec les suffixes `/payments/pawapay/deposits/callback` et `/payments/pawapay/payouts/callback`. Vérifier une réponse HTTP 200 après traitement. Le suffixe `/payments/pawapay/refunds/callback` concerne les remboursements, indépendants du secours.
4. Générer une paire de clés EC P-384 selon la [documentation des signatures](https://docs.pawapay.io/v2/docs/signatures). Déposer **uniquement la clé publique** dans le dashboard. Stocker la clé privée PEM complète encodée en Base64 dans `PAWAPAY_SIGNING_PRIVATE_KEY_BASE64` et l'identifiant fourni par le dashboard dans `PAWAPAY_SIGNING_KEY_ID`. Les clés existantes P-256 restent compatibles. Configurer les signatures des requêtes et callbacks des deux côtés. La clé publique utilisée pour vérifier un callback provient de l'API pawaPay.
5. Vérifier `GET /api/v1/payments/pawapay/methods` et `GET /api/v1/payments/pawapay/availability` sous authentification. Confirmer les devises et limites pour chaque opérateur. Vérifier avec un administrateur `GET /api/v1/payments/pawapay/wallet-balances` et approvisionner le portefeuille de versement avant de l'activer.

### Valeurs cibles après validation des prérequis de chaque environnement

```dotenv
PAYMENT_ENABLED_PROVIDERS=flexpay,pawapay
PAYMENT_PRIMARY_PROVIDER=flexpay
PAWAPAY_RECONCILIATION_ENABLED=true
PAWAPAY_REQUIRE_SIGNED_REQUESTS=true
PAWAPAY_REQUIRE_SIGNED_CALLBACKS=true
PAWAPAY_DEPOSITS_ENABLED=true
PAWAPAY_PAYOUTS_ENABLED=true
PAWAPAY_REFUNDS_ENABLED=false
```

Activer les dépôts d'abord sur une sandbox isolée avec FlexPay simulé et sans
identifiants réels. Vérifier les callbacks et le rapprochement avant d'activer
les versements. Vérifier ensuite `GET /api/v1/payments/providers` pour
les indicateurs et les URL calculées. Ce point d'accès affiche la configuration
statique. Les 60 secondes de priorité temporaire sont visibles dans les journaux.
En cas d'incident, remettre à `false` le seul indicateur de la voie concernée
et redémarrer les tâches avec la nouvelle configuration. Conserver le jeton,
les clés, les callbacks et le rapprochement des opérations déjà envoyées.

En production, utiliser `https://api.pawapay.io`, un jeton et une paire de clés distincts. Le code impose les signatures financières et des callbacks en production. Le jeton, les clés et les URL de callback n'existent pas dans le dépôt. Ne pas copier l'URL sandbox de `.env.example` vers la production.

## Recette avec Postman

Importer la [collection](postman/zwanga-pawapay.postman_collection.json) et
l’[environnement](postman/zwanga-pawapay.postman_environment.json) dans Postman
Desktop. Sélectionner **Zwanga · Sandbox locale**. Le backend doit écouter sur
`127.0.0.1:5200`, le site sur `localhost:3001` pour le seul dossier web.

1. Vérifier que le backend utilise une base isolée, le jeton sandbox,
   `PAWAPAY_API_BASE_URL=https://api.sandbox.pawapay.io` et uniquement
   `pawapay` comme prestataire. Le contrôle des prestataires dans Postman
   ne peut pas déterminer si le backend utilise la sandbox du marchand.
2. Renseigner `phone` et `pin` du **compte Zwanga de test** en valeurs
   locales. Ne pas exporter ni partager l’environnement rempli. Les clés et
   le jeton pawaPay restent sur le backend.
3. Exécuter le dossier **01**. La connexion enregistre `accessToken` et
   le contrôle des prestataires enregistre le mode pour quinze minutes.
   Refaire la requête 03 après ce délai ou tout redémarrage de l’API.
4. Dans le dossier **02**, choisir une seule recharge et donner à `action`
   la valeur indiquée dans son titre. Envoyer la requête, puis lire le détail
   avant d’interroger activement le prestataire. Comparer le solde à celui
   du dossier 01. La collection récupère `paymentId` et `orderNumber` pour
   la dernière recharge. Un résultat final peut aussi venir du rapprochement.
   Pour prouver la livraison du callback, vérifier le POST signé et la
   réponse HTTP 200 dans les journaux de l’API de recette.

| Valeur de `action` | Cas testé | Résultat attendu |
| --- | --- | --- |
| `recharge` | Achat de 100 jetons pour 1 000 CDF | `succeeded`, 100 jetons crédités une seule fois |
| `refus` | Solde Mobile Money insuffisant | `failed`, aucun crédit |
| `attente` | Demande soumise | Aucun crédit tant que le résultat reste incertain |
| `conducteur` | Retrait de 1 000 CDF | Compte conducteur éligible avec solde suffisant |
| `parrainage` | Retrait de 1 000 jetons | KYC approuvé et solde de parrainage disponible |
| `trajet` | Règlement d’une course | Renseigner `bookingId` après l’arrivée du passager |
| `pro` | Abonnement | Compte de test éligible au pack Pro |

Chaque autorisation est consommée lors de l’envoi. Pour rejouer **la même**
recharge, rétablir `action` et conserver la clé du scénario. Le solde et
l’identifiant de transaction doivent rester identiques après succès. Vider
`rechargeKey`, `refusKey`, `attenteKey`, `conducteurKey` ou `parrainageKey`
uniquement pour une nouvelle opération du type correspondant. En cas de
doute, consulter l’historique avant toute nouvelle demande.

Le dossier **05** vérifie les pages de retour et le rejet des callbacks
non signés. Le dossier **06** est facultatif et utilise un JWT admin local
distinct dans `adminToken`. Les actions `verifier` et `renvoi` portent sur le
dépôt de test déjà créé. Le renvoi nécessite une URL de recette joignable.

## Endpoints disponibles

Les chemins ci-dessous sont relatifs au préfixe API de Nest (`/api/v1` par défaut).

| Méthode | Chemin | Accès | Usage |
| --- | --- | --- | --- |
| GET | `/payments/providers` | utilisateur authentifié | Provider principal, activations et URL de callbacks |
| GET | `/payments/pawapay/methods` | utilisateur authentifié | Opérateurs RDC configurés, devises, limites et instructions PIN/USSD |
| GET | `/payments/pawapay/availability` | utilisateur authentifié | Disponibilité pawaPay des opérateurs RDC |
| POST | `/payments/pawapay/predict-provider` | utilisateur authentifié | Prévoir l'opérateur ; corps `{ "phone": "+243891234567" }` |
| GET | `/payments/pawapay/wallet-balances` | admin | Soldes des portefeuilles pawaPay |
| POST | `/payments/pawapay/deposits/callback` | pawaPay | Confirmation de dépôt |
| POST | `/payments/pawapay/payouts/callback` | pawaPay | Confirmation de versement |
| POST | `/payments/pawapay/refunds/callback` | pawaPay | Confirmation de remboursement |
| POST | `/payments/pawapay/refunds` | super-admin | Remboursement partiel ou total avec UUIDv4 client, montant et motif |
| GET | `/payments/pawapay/refunds/:refundId` | admin | Détail local du remboursement |
| POST | `/payments/pawapay/refunds/:refundId/check` | admin | Vérification du statut chez pawaPay |
| POST | `/payments/pawapay/refunds/:refundId/retry` | super-admin | Reprise avec le même UUID après deux minutes et un statut `NOT_FOUND` |
| POST | `/payments/pawapay/refunds/:refundId/resend-callback` | admin | Demander le renvoi du callback |
| POST | `/payments/pawapay/refunds/:refundId/fail-enqueued` | super-admin | Demander l'échec d'un remboursement encore `ENQUEUED` |
| GET | `/payments/pawapay/transactions/:paymentId/refunds` | admin | Remboursements liés à un dépôt |
| POST | `/payments/pawapay/transactions/:paymentId/check` | admin | Vérification forcée du dépôt ou versement chez pawaPay |
| POST | `/payments/pawapay/transactions/:paymentId/resend-callback` | admin | Demander le renvoi du callback |
| POST | `/payments/pawapay/transactions/:paymentId/fail-enqueued` | super-admin | Demander l'échec d'un versement `ENQUEUED` |

Les dépôts utilisent les routes de réservation, d'abonnement et de recharge de portefeuille. Les versements utilisent les services de retrait et de gains. Les DTO de dépôt acceptent toujours `preferredProvider` pour les anciens clients. Pour tester pawaPay directement, utiliser le profil isolé indiqué plus haut. Le backend vérifie que l'opérateur choisi avec `pawaPayOperator` est actif pour la devise et le montant.

### Refus avant envoi

Ces refus ne transmettent aucun ordre financier. Ils utilisent HTTP 400 et un
champ `code`. Une recharge avec clé d'idempotence répond 201 avec un
paiement `failed`. Le même code se lit alors dans `payment.statusCode`.
`POST /referrals/me/withdrawals` répond 201 avec un retrait `failed`. Le motif
est dans `failureReason`, sans code.

| Code | Cause |
| --- | --- |
| `PAYMENT_AMOUNT_OUT_OF_RANGE` | Montant sous le minimum ou au-dessus du maximum de l'opérateur. Le message donne les limites. |
| `PAYMENT_AMOUNT_NOT_INTEGER` | L'opérateur n'accepte pas les décimales. |
| `PAYMENT_OPERATOR_MISMATCH` | pawaPay attribue le numéro à un autre opérateur que `pawaPayOperator`. |
| `PAYMENT_PHONE_INVALID` | Le numéro n'est pas un numéro de RDC ou pawaPay ne le reconnaît pas. |

pawaPay [recommande](https://docs.pawapay.io/v2/docs/deposits) de laisser le
client corriger une prédiction. Après un écart, proposer de vérifier le choix,
puis renvoyer la demande avec `pawaPayOperatorConfirmed: true` si le client le
maintient. Pour une recharge, créer une nouvelle clé d'idempotence. Si la
prédiction est indisponible ou dépasse 5 secondes, l'opérateur choisi est
conservé.

L'application conducteur reformule encore les refus à partir de mots-clés. Elle
n'affiche pas les limites tant qu'elle ne lit pas `code` et `message`.

Une panne de pawaPay ou une configuration illisible reste une réponse 502.
Les limites varient par opérateur et par sens. `DRIVER_PAYOUT_MIN_AMOUNT_CDF`
fixe le minimum affiché aux conducteurs, 1 CDF par défaut. Le régler au
minimum pawaPay évite une tentative refusée, mais s'applique aussi à FlexPay.

Les réponses des versements conducteur, de `/payments/my-transactions` et de
`/payments/:orderNumber/status` ne contiennent ni les réponses brutes du
prestataire ni l'URL de callback.

Le corps d'un remboursement est par exemple :

```json
{
  "refundId": "22222222-2222-4222-8222-222222222222",
  "paymentTransactionId": "55555555-5555-4555-8555-555555555555",
  "amount": 1500,
  "reason": "Remboursement validé par le support",
  "businessReversalReference": "LEDGER-123"
}
```

`refundId` doit rester identique lors d'une reprise. Le backend le persiste avant l'appel pawaPay, limite les remboursements cumulés au dépôt initial et garde un résultat réseau incertain en attente de réconciliation. Pour un paiement ayant déjà modifié une réservation, un abonnement ou le portefeuille Zwanga, l'administrateur doit d'abord faire la régularisation métier et fournir sa référence. Cette référence constitue une trace d'audit ; l'endpoint ne débite pas automatiquement les jetons ou les avantages déjà attribués.

## Suivi et exploitation

Le backend vérifie la signature des callbacks en production puis relit le statut chez pawaPay avant de finaliser le paiement local. Toutes les dix secondes, le rapprochement sélectionne jusqu'à trois dossiers FlexPay et deux pawaPay arrivés à échéance dans `payment_settlement_jobs`. Les remboursements ont leur propre tâche chaque minute.

Un statut `NOT_FOUND` reste en attente. Les dossiers sans commande après 15 minutes ou encore non résolus après 12 tentatives passent en revue manuelle. Ne pas désactiver `PAWAPAY_RECONCILIATION_ENABLED` pour couper les nouveaux envois. Cette action empêche aussi la vérification automatique des tentatives en cours. Les états terminaux contradictoires exigent un rapprochement manuel.

Avant une activation réelle : tester les trois opérateurs RDC avec les [numéros sandbox pawaPay](https://docs.pawapay.io/v2/docs/test_numbers), les callbacks signés, un timeout d'initiation, les échecs, un remboursement partiel et un versement `ENQUEUED`. Surveiller les soldes CDF/USD, les callbacks en erreur et les transactions qui restent en attente.

Documentation officielle : [dépôts](https://docs.pawapay.io/v2/docs/deposits), [versements](https://docs.pawapay.io/v2/docs/payouts), [remboursements](https://docs.pawapay.io/v2/docs/refunds), [signatures](https://docs.pawapay.io/v2/docs/signatures), [configuration active](https://docs.pawapay.io/v2/api-reference/toolkit/active-configuration).
