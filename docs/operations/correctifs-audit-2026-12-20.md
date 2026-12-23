# Correctifs du 20 décembre 2026 et procédure de recette

Ce suivi complète [le rapport initial](audit-2026-12-20-securite-performance.md). Il décrit la copie de travail locale. Les réglages AWS, les comptes marchands et les appareils n’ont pas été modifiés.

## État des vérifications locales

| Vérification | Résultat |
| --- | --- |
| Backend avec `tsconfig.build.json` et règles d’architecture | Compilation réussie, 35 règles réussies |
| Jest ciblé | 576 tests réussis sur 29 suites |
| PostgreSQL et PostGIS isolés | 85 tests réussis sur 7 suites |
| Dernière passe sur les journaux, callbacks et conflits | 91 tests réussis dont certains déjà comptés |
| Redis isolé | 58 tests réussis |
| Partenaire | TypeScript et 21 tests réussis |
| Mobile | Transpilation des deux écrans modifiés uniquement |
| Infrastructure | 17 tests ciblés, contrôle du journal, format du fichier Terraform ajouté et validation de la configuration réussis |

La vérification étendue avec `tsconfig.json` a signalé 69 erreurs dans des tests et entrées de navigateur hors de ce lot. Les scénarios Jest ciblés utilisent la transpilation isolée. Ces résultats ne couvrent pas la suite complète, une charge de production, les téléphones, les prestataires réels ou la livraison SNS.

## Ordre de livraison

1. Vérifier les paramètres effectifs de chaque processus avant de lancer une nouvelle tâche. En production, garder `PAYMENT_PRIMARY_PROVIDER=flexpay`. Vérifier `FLEXPAY_CALLBACK_BASE_URL` ou `PUBLIC_API_BASE_URL` et toutes les surcharges de callback. Une URL locale ou sans HTTPS peut empêcher le démarrage. Un contrôle de syntaxe ne garantit ni le routage DNS ni l’accessibilité depuis un prestataire.
2. Laisser `PAWAPAY_DEPOSITS_ENABLED`, `PAWAPAY_PAYOUTS_ENABLED` et `PAWAPAY_REFUNDS_ENABLED` à `false` en production pendant la recette. Vérifier la liste des pays OTP avant livraison. Les valeurs d’exemple figurent dans les deux modèles d’environnement.
3. Livrer le portail partenaire qui accepte les réponses réduites et préparer la publication mobile qui décrit le partage de position. Le nouveau portail fonctionne aussi si l’ancien serveur renvoie encore une date d’inscription.
4. Appliquer les migrations avec le mode TypeORM `each` avant la nouvelle API. `1780000173000` crée les baux de planification. `1780000174000` crée en ligne les index des dates d’inscription, de démarrage et de fin de trajet. Les index de création des trajets, réservations et demandes existent déjà depuis `1780000114000`. Surveiller la durée, les verrous et les index invalides en cas d’interruption. La migration d’index est relançable.
5. Examiner le plan Terraform complet et isoler les modifications étrangères à ce lot avant application. Les alarmes proposées sont décrites dans [le journal infrastructure](../../infra-aws/docs/CHANGELOG.md). Contrôler le destinataire SNS et les frais de métriques avant toute mise en service.
6. Déployer progressivement l’API. Contrôler la disponibilité, le premier créneau de chaque tâche et la disparition des anciens réplicas. Un ancien processus ignore les nouveaux baux. Pour revenir en arrière, restaurer l’image précédente, conserver la file de revue, les relevés et les tables. Ne retirer les baux qu’après arrêt de toutes les versions qui les utilisent.

## Encaissements et revue manuelle

**N67 et N72.** Une confirmation FlexPay doit être corrélée à la tentative. Le texte d’un opérateur ne transforme pas à lui seul une tentative en échec. Une confirmation vérifiée après échec ou annulation ne réactive pas cette tentative. Elle ouvre une revue durable. La réponse publique en cas de succès du traitement est réduite à `{"received":true}`. Les erreurs de vérification ou de persistance peuvent toujours produire une erreur HTTP. Un accusé de réception ne constitue jamais une preuve de règlement.

Le super-admin consulte `GET /admin/payments/reviews` sous le préfixe API habituel. Pour `FLEXPAY_LATE_SUCCESS` ou `BOOKING_PAYMENT_CONFLICT`, la reprise automatique est bloquée. Relever l’identifiant interne et rapprocher chez le prestataire la référence, la commande, le montant et la devise de chaque tentative. Contrôler le règlement de la réservation, de la recharge ou de l’abonnement, ainsi que les autres paiements et les remboursements déjà effectués.

En cas de double débit confirmé, documenter l’opération excédentaire et la preuve dans le dossier financier restreint. Utiliser la procédure de restitution du prestataire concerné, une seule fois, puis contrôler le relevé et journaliser la référence de restitution. Si la livraison ou le débit reste incertain, garder le dossier ouvert. Cette version ne fournit ni remboursement automatique FlexPay ni bouton de clôture de ces conflits. Une reprise forcée du règlement risquerait de créditer deux fois.

## Recette pawaPay avant ouverture

**N71, N74, N75 et N86.** En préproduction, conserver `NODE_ENV=production`, `APP_ENV=staging` et `PAWAPAY_API_BASE_URL=https://api.sandbox.pawapay.io`. Hors préproduction, un processus de production attend `https://api.pawapay.io`. Garder `PAWAPAY_RECONCILIATION_ENABLED=true`. Fournir les identifiants du bon environnement via le stockage de secrets. Les contrôles vérifient le jeton configuré, `PAWAPAY_SIGNING_KEY_ID`, `PAWAPAY_SIGNING_PRIVATE_KEY_BASE64` et les URL nécessaires à chaque opération activée.

1. Vérifier séparément la signature des requêtes et celle des callbacks dans le [tableau de bord pawaPay](https://docs.pawapay.io/v2/docs/signatures). Un processus en mode production exige les signatures même en préproduction. La clé privée du marchand ne sert pas à vérifier les callbacks entrants.
2. Vérifier la configuration des trois URL publiques `/payments/pawapay/deposits/callback`, `/payments/pawapay/payouts/callback` et `/payments/pawapay/refunds/callback`. Préserver le corps brut, l’hôte et le chemin public de bout en bout.
3. En bac à sable seulement, ouvrir successivement les opérations autorisées. Vérifier sur des opérations fictives la livraison signée, le rapprochement authentifié, le rejeu sans double effet et l’absence de changement financier si la vérification échoue. Contrôler le signal `PAWAPAY_CALLBACK_UNAUTHORIZED` et la réception SNS. Les tests automatisés utilisent des clés éphémères et des réponses simulées.
4. Après un POST financier dont le résultat est incertain, y compris une erreur HTTP 4xx intermédiaire, contrôler la même référence. Ne jamais relancer un deuxième débit, basculer vers un autre prestataire ou libérer les fonds sur cette seule réponse.
5. Pour un remboursement pawaPay, envoyer à `POST /admin/finance/otp` l’action `pawapay_refund` et le champ `payload` contenant `paymentTransactionId`, `refundId` UUIDv4 stable, `amount`, `reason` et la référence de régularisation `businessReversalReference` si applicable. Soumettre ces mêmes champs avec `otpCode` à `POST /payments/pawapay/refunds`. La reprise exige un nouveau code pour `pawapay_refund_retry`, le même contenu et `targetId=refundId`, puis `POST /payments/pawapay/refunds/:refundId/retry`. Le serveur vérifie le délai de 120 secondes et le statut avant toute nouvelle soumission.
6. Conserver le blocage en production tant que les essais complets, le compte marchand, les clés, les autorisations de retrait et les soldes n’ont pas été confirmés séparément pour chaque opération.

## Codes SMS et partenaires

- **N68 et N73.** Le défaut `OTP_PUBLIC_COUNTRY_CODES=+243` limite les SMS publics à la RDC. Ajouter des indicatifs autorisés séparés par des virgules pour ouvrir d’autres pays. Le défaut `OTP_PUBLIC_IP_DISTINCT_HOURLY_LIMIT=10` limite les numéros distincts par IP sur une heure. Le délai de renvoi est de 30 secondes par défaut. Surveiller les refus pour les réseaux partagés. Les limites publiques sont vérifiées avant la recherche de compte. Les erreurs d’envoi 409, 429 et 503 sont masquées par une réponse générique. Les règles de réinscription après suppression ou sanction restent distinctes.
- **N69.** La recherche exige deux parties de nom distinctes et six caractères utiles. Elle renvoie au maximum trois pages de dix candidats avec prénom et initiale, sans date d’inscription. Les comptes internes sont exclus.
- **N70.** Seul le dernier point admissible d’un conducteur parrainé est affiché dans la zone de 5 km. Le serveur vérifie la zone avant arrondi à deux décimales. Le point expire après 120 secondes. Le refus explicite de découverte est respecté. Le numéro de téléphone reste disponible via l’action de contact journalisée. La plaque est masquée sauf ses deux derniers caractères. Vérifier l’information sur les écrans d’accueil et de profil après installation mobile.
- **N77.** Les marqueurs de code ou de montant déclenchent un signal de revue et une annotation d’audit. Le journal d’alerte ne contient ni contenu ni numéro. La détection est indicative, sans blocage ni validation préalable.
- **N94.** La page standard compte et sélectionne les prospects en SQL. La vue historique renvoie un aperçu de 100 éléments avec `total` et `hasMore`. Utiliser `field/leads` pour parcourir les autres pages. Le filtrage par progression et les objectifs nécessitent toujours une lecture par lots.

## Courses et tâches de fond

**N87 et N88.** Le calcul de durée au démarrage borne l’appel Directions à deux secondes avec repli. Ce délai ne couvre pas la requête HTTP entière. Les messages automatiques aux contacts restent désactivés par la politique existante. Toute réactivation devra passer par une file durable. Une reconnexion au suivi demande une évaluation via la file existante après autorisation. Aucune mesure de latence en production n’a été réalisée.

**N89 à N91.** Douze traitements prennent un bail PostgreSQL par créneau, dont les retraits, le crédit trajet, les rappels, le parrainage, les remboursements, les trajets récurrents et les deux campagnes automatiques. Le bail de 90 secondes est renouvelé toutes les 30 secondes. Une panne prolongée peut faire perdre le bail. Les verrous métier restent nécessaires. Un créneau échoué n’est pas rejoué immédiatement. Les nouvelles règles ne changent pas la configuration de BullMQ. Les notifications présélectionnent les destinataires par groupes de 100 et conservent le verrou individuel avant insertion. La campagne quotidienne a une clé par compte et jour de Kinshasa.

```sql
SELECT name, outcome, "startedAt", "finishedAt", "leaseUntil"
FROM scheduled_task_leases ORDER BY name;
```

Vérifier les marqueurs `SCHEDULED_TASK_LEASE_LOST` et `SCHEDULED_TASK_RENEW_FAILED`. Après un incident, comparer les traitements métier et l’état des lignes avant toute reprise.

**N92.** Les agrégats marketing identiques partagent la lecture en cours et un cache de 15 secondes limité à 16 entrées par instance. Les autorisations, l’audience SMS et les actions métier restent hors cache. Comparer les temps de réponse et les plans SQL sur un volume représentatif avant de chiffrer un gain.
