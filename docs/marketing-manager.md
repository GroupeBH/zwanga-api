# Responsable marketing

Le rôle `marketing_manager` est distinct de `marketer`, `admin` et `super_admin`. Il ne donne aucun droit implicite d’administration. La gestion des utilisateurs, le KYC, les paiements, les soldes, les intégrations, le détail des appareils et les mises à jour obligatoires restent hors de ce rôle. Les statistiques utilisent le rôle actuel des comptes.

## Mise en service

1. Appliquer la migration `MarketingManager1780000172000` après les migrations SMS, opérations mobiles et zones. Elle étend l’énumération et corrige la contrainte qui excluait les comptes marketing non conducteurs. Prévoir le verrou de validation sur `users`. Vérifier le déroulement sur une copie représentative avant la production.
2. Déployer le code des workers et de l’API avant de créer des campagnes utilisant de nouveaux filtres. Un ancien worker pourrait ignorer ces filtres. Conserver les interrupteurs SMS, stores, campagnes mobiles et annonces de versions indépendants.
3. Un super administrateur actif appelle `POST /api/v1/admin/accounts` avec `role=marketing_manager` et les champs habituels du compte. Un numéro déjà utilisé est refusé. Le changement du mot de passe provisoire est requis. La connexion et le menu du portail nécessitent une intégration côté admin.
4. Le plafond partagé des responsables démarre à **0 crédit SMS par jour**. Un super administrateur fixe `dailyCredits` avec la `revision` obtenue en lecture. Une modification ne remet pas le compteur du jour à zéro. Le passage à zéro bloque les nouvelles réservations de crédits. Il ne rappelle pas les soumissions déjà en cours. Les permissions mobiles sont indépendantes du plafond SMS.
5. Pour suspendre un responsable, désactiver son compte. Pour retirer ses droits stores et push, utiliser une attribution `custom` vide. Le retour de migration refuse d’effacer les historiques, comptes ou campagnes dépendants. PostgreSQL conserve la valeur de l’énumération, bloquée par la contrainte de retour.

## API

Les chemins ci-dessous sont relatifs à `/api/v1/admin/marketing`. Le responsable et le super administrateur y ont accès, sauf restriction indiquée. Les lectures d’audience, les exports et les rapports n’acceptent aucun numéro de téléphone.

| Méthode et chemin | Usage |
| --- | --- |
| `GET overview` | Comparer une période à la précédente de même longueur. `from` et `to` inclusifs au format AAAA-MM-JJ à Kinshasa, 30 jours par défaut et 366 au maximum. `interval=day, week ou month`. `role=driver ou passenger` facultatif. |
| `GET reports/export` | Même requête avec `format=xls` ou `format=pdf`. Inclut tous les intervalles et les totaux comparés. Aucune pagination. |
| `GET zones` | Dates facultatives. Zones de départ actives, point du polygone, trajets, demandes et expirations, volumes masqués sous cinq comptes distincts. |
| `GET field-performance` | Dates facultatives. Agent actif, prénom, équipe, filleuls, conducteurs et conversions après parrainage. Une ligne par agent même avec plusieurs équipes. |
| `GET segments` et `POST audiences/estimate` | Segments disponibles et comptage des comptes avec `segment`, `role` et `zoneId` facultatifs. Les estimations du canal appliquent ensuite ses critères de contact. |
| `GET campaigns/sms/:id/performance` | Effectifs, acceptations, livraisons confirmées, conversions sur sept jours et éventuel groupe témoin. |
| `GET sms-budget` et `PUT sms-budget` | Crédits consommés, restants et révision. Modification réservée au super administrateur. |
| `GET promotions` et `POST promotions` | Lister ou soumettre une proposition. Fournir `requestId` UUID v4, `code` en majuscules, `title`, `maxUses`, `discountPercent`, `startsAt` et `endsAt` ISO avec fuseau. La même requête peut être rejouée. |
| `POST promotions/:id/review` | Un autre super administrateur, distinct de l’auteur, indique `revision`, `decision` parmi `approved` et `rejected`, et `reason`. |
| `POST promotions/:id/withdraw` | L’auteur retire une proposition en attente avec sa `revision`. |
| `GET audit` | Horodatage, action et identifiants internes des actions marketing, SMS et campagnes push marketing, sans corps de message ni données de destinataires. Comme pour les promotions, `page` et `limit`, 25 lignes par défaut et 100 au maximum. |

L’approbation d’une promotion est une décision enregistrée. Aucun prix, débit ou solde n’est modifié. Le système de paiement n’applique actuellement aucun code issu de ces propositions.

### Indicateurs

- Les inscriptions, téléphones vérifiés et premiers trajets portent sur les inscrits de la période. La vérification est l’état actuel du compte. Elle ne prouve pas l’ordre chronologique des deux événements. Un trajet terminé est compté pour le conducteur et les passagers avec réservation terminée. `activeRiders` compte les comptes distincts ayant terminé un trajet dans la période.
- La rétention mesure un trajet terminé sur une fenêtre de sept jours débutant à J+7, J+30 ou J+90 après l’inscription. Seules les fenêtres entièrement écoulées contribuent au taux. Un taux sans dénominateur est nul au sens JSON (`null`). Les journaux d’installation restent accessibles via `/admin/mobile-operations/analytics`.
- Les répétitions Pro sont des périodes Pro distinctes enregistrées, actives ou expirées. Une prolongation en place ne crée pas de nouvelle ligne. Les résultats ne représentent pas un chiffre d’affaires.
- Les zones reflètent les affectations de départ disponibles. La géographie d’une audience retient les départs sur les 90 derniers jours, via publication, demande non supprimée ou réservation terminée. Elle ne désigne pas une résidence.
- Le suivi terrain retient la date du parrainage ou, à défaut, celle de l’inscription et tient compte de l’entrée de l’agent dans une équipe active. Il n’intervient pas dans le calcul des primes.

### Campagnes

Les critères `segment` et `zoneId` se placent dans `audience` des API `/api/v1/admin/sms-marketing` et `/api/v1/admin/mobile-operations/campaigns`. Les valeurs sont `all`, `new_passengers_without_trip` (inscrit depuis au moins sept jours sans trajet terminé), `verified_drivers_without_publication` (dernier dossier approuvé), `inactive_drivers` (30 jours), `one_booking` (une seule réservation, tout statut), `pro_expiring` (fin dans sept jours au plus) et `referred_without_trip`. Les seuils de version mobile utilisent `platform` et `belowBuild`.

- Pour les SMS, le responsable travaille sur des campagnes d’administration de comptes avec téléphone vérifié. Les listes nominatives, destinataires, exclusions et SMS des agents sont inaccessibles. Le test de la révision, le plafond global, la fréquence, les désinscriptions et la plage horaire restent applicables. Le débit du plafond marketing intervient à la réservation, y compris pour un test ou une tentative dont la réception est inconnue, selon les crédits configurés par segment. Le compteur est journalier à Kinshasa.
- Pour un groupe témoin SMS, fournir ensemble `controlPercent` de 1 à 50 et `experimentId` UUID v4. Conserver cet identifiant de l’estimation au lancement. La répartition est déterministe puis figée au démarrage. La conversion est au moins un trajet terminé dans les sept jours à partir du démarrage, sur l’ensemble du groupe assigné, y compris les échecs d’envoi. `mature=false` indique un résultat provisoire. `differencePoints` compare les pourcentages sans conclure à un effet causal.
- Pour les push, le responsable traite uniquement la catégorie marketing. Une personne distincte de l’auteur valide. Les autorisations, le consentement et les filtres sont revérifiés à l’envoi. Les statistiques natives distinguent acceptation du fournisseur et ouverture instrumentée. L’attribution d’un trajet à une notification reste indisponible.
- Les modules stores donnent accès aux statistiques disponibles par source, versions et avis ainsi qu’aux brouillons de réponse. La publication des réponses, le lancement des imports et les secrets restent protégés. Les droits explicites ne peuvent pas étendre les permissions du responsable.

## Validation locale

Utiliser `tsc --noEmit --incremental false -p tsconfig.build.json` et les tests Jest de `src/marketing`, `src/sms-marketing` et `src/mobile-operations`. La variable de test `AUDIT_TEST_POSTGRES_BIN` pointe vers les binaires PostgreSQL avec PostGIS. Les scénarios PostgreSQL créent des bases locales jetables. Le fournisseur d’envoi est simulé.
