# Journal détaillé des changements d'infrastructure AWS

## INFRA-2026-12-29-001 — Tests de livraison du backend

| Champ | Valeur |
| --- | --- |
| Date et opérateur | 29 décembre 2026 à 00 h 09, Kinshasa (UTC+1), Codex |
| Statut | Préparation locale des contrôles CI de staging et de production |
| Référence | `.github/workflows/deploy-staging.yml` et `.github/workflows/deploy.yml` |

Les listes de tests du job `verify` omettaient 13 fichiers Node en staging et 10 en production. Les deux workflows exécutent maintenant les contrôles d’infrastructure, de paiement, de sécurité et d’isolation manquants, le test Redis de l’historique GPS et les tests HTTP NestJS. Le staging exécute aussi la recette Redis de BullMQ. Les tests HTTP isolent les connexions externes et vérifient les routes publiques et protégées. Les scénarios locaux nécessitant les dépôts mobile et admin restent séparés.

Le contrôle `node --test test/ci-integration-policy.test.cjs` compare les fichiers `test/**/*.test.cjs` aux commandes du job de vérification. À chaque ajout de fichier, compléter les deux workflows ou un script npm déjà appelé. Vérifier aussi `npm run test:e2e -- --runInBand`. Les nouveaux contrôles peuvent prolonger la CI ou arrêter une livraison avant déploiement. Aucune modification des ressources AWS, secrets ou migrations. En cas de problème avec le dispositif de test, rétablir ensemble les commandes de vérification et le test de couverture de cette entrée.

## INFRA-2026-12-28-001 — Correctifs de sécurité et alertes SOS

| Champ | Valeur |
| --- | --- |
| Date et opérateur | 28 décembre 2026, Kinshasa (UTC+1), Codex à la demande de l’opérateur |
| Environnement et statut | Préparation locale pour AWS en eu-central-1. Aucun changement appliqué à AWS |
| Type et référence | Terraform, CI, conteneurs, API et worker. Audit du 28 décembre, points 02 à 12 |

### Objectif, état antérieur et justification

Le modèle ECS partageait la connexion maître et enregistrait une tâche de restauration hors intervention. Les PR internes traversaient le job de publication Docker Hub. Le SOS ne préparait aucun envoi aux administrateurs. L’archivage Didit acceptait zéro jour comme unique confirmation de conservation illimitée.

### Code et ressources prévues

- `database-access.tf`, `ssm.tf`, `ecs.tf`, `background-jobs.tf`, `oidc.tf`, `outputs.tf` et `scripts/migration-task.cjs` préparent trois URL SQL hors du préfixe des variables générales. `enable_database_role_isolation` reste désactivé jusqu’au provisionnement et aux essais des rôles.
- `database-import.tf` et `iam-ecs.tf` retirent par défaut la définition de restauration et isolent son accès. Pendant une fenêtre autorisée, le rôle dédié attend une cible confirmée et un paramètre séparé. Aucune restauration exécutée.
- `background-jobs-monitoring.tf` ajoute la surveillance de `safety-admin-sms-v1`. `scripts/deploy-jobs.cjs` contrôle la cohérence API et worker. La migration `1780000187000` précède les SMS. La conservation illimitée Didit nécessite désormais une deuxième confirmation.
- `deploy.yml` sélectionne une famille de migration isolée quand les rôles sont activés. `docker-publish.yml` sépare les tests des PR et la publication sur master. Les actions de documentation et de contrôle des secrets sont épinglées.

### Validation, déploiement et surveillance

Les validations locales, les paramètres à préparer, l’ordre des opérations et les indicateurs de surveillance figurent dans le [guide des correctifs](../../docs/operations/correctifs-2026-12-28-securite.md). Vérifier le plan complet, les définitions de tâches, les migrations, la santé de l’API et les alarmes du worker avant toute bascule. Aucun test de livraison réelle.

### Retour arrière et points ouverts

Couper les SMS sur les deux services et renouveler les tâches, puis restaurer les révisions compatibles si nécessaire. Conserver les tables et les dossiers. Maintenir la restauration désactivée. En cas de retour des rôles SQL, aligner les droits de déploiement et les références ECS avant de relancer le workflow. La révocation Apple et la recette sur AWS restent à confirmer.

## INFRA-2026-12-25-001 — Imports automatiques des Stores et archivage Didit

| Champ | Valeur |
| --- | --- |
| Date et opérateur | 25 décembre 2026, heure de Kinshasa (UTC+1), Codex à la demande de l’opérateur |
| Environnement | Production AWS en eu-central-1 |
| Type et référence | SSM et renouvellement ECS sur l’image déjà déployée du commit `d531bb2` |

### Objectif et périmètre

La bascule BullMQ du 23 décembre avait transféré la planification au worker.
Les imports automatiques et la collecte de preuves Didit restaient désactivés.
Les deux services référençaient déjà les paramètres sous
`/zwanga-api/production/env/`. Aucun autre changement SSM en attente de
chargement n’a été détecté sur les tâches concernées.

| Paramètre | Changement confirmé dans SSM | Heure |
| --- | --- | --- |
| `STORE_SYNC_ENABLED` | `false` → `true`, version 1 → 2 | 00 h 18 min 11 s |
| `DIDIT_KYC_ARCHIVE_ENABLED` | `false` → `true`, version 1 → 2 | 00 h 18 min 32 s |

Les deux écritures conservent le type `SecureString` et la clé de chiffrement
de chaque paramètre. Les nouvelles tâches chargent les valeurs au démarrage.
Les relances des lectures AWS liées aux coupures de connexion n’ont déclenché
aucun nouvel import manuel.

Le mode complet des archives et la rétention de **1 095 jours** étaient déjà
configurés. Le stockage S3 est chiffré avec les quatre blocages des accès
publics actifs. La politique du worker limite les opérations sur les preuves
au préfixe `kyc/evidence/`. L’arbitrage Didit, les réponses aux avis et
les annonces automatiques de versions restent désactivés.

### Déploiement et contrôles

| Service | Début du renouvellement | Démarrage des tâches de remplacement | État ECS |
| --- | --- | --- | --- |
| Worker `jobs:9` | 08 h 07 min 00 s | 08 h 07 min 35 s | Déploiement terminé, 1 sur 1 |
| API `api:54` | 08 h 11 min 35 s | 08 h 12 min 37 s et 08 h 12 min 59 s | Déploiement terminé, 2 sur 2 |

Le renouvellement progressif conserve les révisions ECS et le digest
applicatif. Le worker était stable avant le renouvellement de l’API.
De 08 h 06 à 08 h 16, CloudWatch a compté 20 requêtes et aucun HTTP 5xx
sur les cibles ou l’équilibreur. Au moins deux cibles sont restées saines
sur les relevés disponibles. Les files `store-imports-v1` et
`kyc-evidence-v1` n’ont signalé aucun échec technique ni attente.
Au contrôle final à 08 h 17, les trois tâches sont saines, les 40 alarmes
sont au vert et les sondes `/health/live` et `/health` répondent HTTP 200.
La sonde profonde confirme PostgreSQL et Redis.

### Résultats fonctionnels

Un contrôle ponctuel Fargate sur `jobs:9` a lu les états des imports et
les compteurs d’archivage via PostgreSQL en TLS, dans une transaction
`READ ONLY` terminée par `ROLLBACK`. Le groupe de sécurité du worker
n’autorise aucune entrée. La tâche de contrôle a terminé avec le code 0,
sans lancer de consommateur ni consulter les pièces d’identité.

Les deux intégrations sont actives. Les neuf tâches planifiées ont été
exécutées par BullMQ, chacune avec une tentative. Sept ont réussi.
Les volumes représentent les éléments traités, y compris lors d’un import
partiel. Ils ne mesurent pas les téléchargements ni les nouvelles lignes.

| Source | Réussites | Traitement partiel enregistré en échec |
| --- | --- | --- |
| Google Play | Connexion, avis (0), rapports (2 973) | Performances (523). Accès refusé à `slowRenderingRateMetricSet` |
| App Store | Connexion, catalogue (154), avis (4), rapports (450) | Performances (7). Requête `apple.power_performance` rejetée et rapports `apple.crash_analytics.capability` indisponibles |

Les deux traitements partiels portent le code `STORE_PARTIAL_IMPORT`.
Le catalogue Google reste exclu car les éditions temporaires ne sont
pas autorisées. Vérifier les restrictions des fournisseurs avant une relance.

La fonction `archiveConfig` de l’image déployée a accepté les réglages Didit.
Aucune nouvelle entrée d’archive depuis 08 h 07 au moment du contrôle.
La première collecte et son écriture S3 restent à confirmer après un
événement Didit éligible, sans provoquer de vérification artificielle.

### Exploitation et retour arrière

Aucune mise à jour du code applicatif, d’IAM, du réseau, du nombre permanent
de tâches ou de la base par migration. Les coûts variables incluent les
lectures des fournisseurs, le stockage S3, les journaux et le chevauchement
temporaire des tâches Fargate. La collecte traite les événements Didit
éligibles. Aucun rattrapage manuel de dossiers historiques n’a été lancé.

Pour suspendre une fonctionnalité, vérifier la dernière version du paramètre
concerné, remettre ce seul booléen à `false` en conservant le chiffrement,
puis renouveler les tâches des deux services sur leurs révisions courantes.
Pour les Stores, commencer par le worker pour arrêter la planification.
Pour Didit, commencer par l’API pour arrêter la création de nouvelles demandes
de collecte. Contrôler à chaque étape les tâches actives, les deux cibles,
les sondes et les alarmes. Un retour à une révision ECS antérieure ne restaure
pas une valeur SSM. Désactiver la planification ne supprime ni les imports déjà
enregistrés ni les preuves existantes. Les purges KYC restent indépendantes.

## INFRA-2026-12-23-002 — Bascule de la planification vers BullMQ

| Champ | Valeur |
| --- | --- |
| Date et opérateur | 23 décembre 2026, heure de Kinshasa (UTC+1), Codex à la demande de l’opérateur |
| Environnement et statut | Production AWS en eu-central-1, bascule appliquée, déploiement ECS terminé |
| Type et référence | Terraform, SSM et ECS. Image du commit `d531bb2` déjà déployée par [la CI](https://github.com/GroupeBH/zwanga-api/actions/runs/51384729676) |

### Périmètre et état initial

Le worker était déjà actif. Les deux tâches API exécutaient encore les
planificateurs de secours pour les SMS marketing, les preuves KYC, les noms
de profil, les annonces de version, l’expiration des trajets en cours et les
imports Stores. La septième file, `kyc-review-sync-v1`, assure la reprise
des décisions Didit sans cron API équivalent. PostgreSQL conserve les baux
et les intentions métier. Les paiements, le dispatch, les OTP et le suivi
GPS gardent leur fonctionnement existant.

### Modifications et coûts

| Élément | Action |
| --- | --- |
| `infra-aws/operators.tfvars` privé, ignoré par Git | `enable_background_jobs=true`. Conservation de l’infrastructure et d’un worker |
| SSM `/zwanga-api/production/env/BULLMQ_ENABLED` | Mise à jour en place du booléen géré par Terraform, de faux à vrai, version 2 |
| ECS `zwanga-api-production-api:54` | Renouvellement sur la même révision et le même digest. Capacité souhaitée de deux tâches, minimum sain 100 %, maximum 200 % |
| ECS `zwanga-api-production-jobs:9` | Worker existant conservé, aucun redémarrage |
| Stores et Didit | `STORE_IMPORTS_BULLMQ_ENABLED=false` reste compatible avec la bascule globale. `STORE_SYNC_ENABLED`, `DIDIT_ADMIN_REVIEW_ENABLED` et `DIDIT_KYC_ARCHIVE_ENABLED` restent à faux |

Aucune migration, modification IAM ou réseau, création de ressource
permanente ou modification de capacité. Le chevauchement des tâches
Fargate et les contrôles CloudWatch peuvent entraîner un coût ponctuel.

### Exécution et vérifications

1. Contrôle du compte et de la région, des deux cibles saines, du digest
   commun, des références SSM, du Redis dédié et du préfixe partagé.
   Sur les 30 minutes précédant le contrôle, 30 signaux de vie du worker,
   sept files sans attente ni échec et 40 alarmes au vert.
2. `terraform validate` réussi. Plan complet avec `-var-file=operators.tfvars`
   et `-var=enable_background_jobs=true`. Vérification de l’empreinte et de
   l’unique écriture prévue avant application. SSM mis à jour à 20 h 21 min 43 s.
3. La commande de renouvellement a produit deux appels `UpdateService`
   identiques dans CloudTrail à 20 h 23 min 48 s et 20 h 24 min 13 s.
   ECS a annulé une tâche en attente. Seul le déploiement
   `ecs-svc/2512209539831104956` est resté actif. Les nouvelles tâches ont
   démarré à 20 h 25 min 03 s et 20 h 25 min 40 s, après la modification SSM.
4. Stabilisation ECS à 20 h 27 min 12 s. Les sondes `/health/live` et
   `/health` ont répondu 200, avec PostgreSQL et Redis disponibles. Après
   alignement du fichier opérateur, le plan complet a renvoyé 0 sans
   surcharge de variable (`terraform plan -var-file=operators.tfvars -detailed-exitcode`).
   Le plan temporaire appliqué a été supprimé après vérification de son
   empreinte. Les 15 tests locaux de politique CI et d’infrastructure
   BullMQ ont réussi.

### Surveillance après bascule

Les lectures locales de CloudWatch ont subi des interruptions. Les métriques
et les journaux conservés dans AWS ont permis de vérifier la période complète.

| Période à Kinshasa | Résultats |
| --- | --- |
| 23 décembre, 20 h 28 à 20 h 58 | 30 signaux de vie et 30 relevés par file. Deux cibles saines au minimum, 38 requêtes, aucune erreur HTTP 5xx enregistrée. |
| 23 décembre à 20 h 28 jusqu’au 24 décembre à 4 h 21 | 473 signaux de vie sur 473 minutes. Chacune des sept files a fourni 473 relevés sans échec ni attente observés. Sur 579 requêtes, aucune erreur 5xx enregistrée. Les 472 relevés ALB disponibles indiquent au moins deux cibles saines. |
| Vérification du 24 décembre à 4 h 20 | Les deux tâches API et le worker sont restés les mêmes depuis la stabilisation. Les 40 alarmes sont au vert, sans changement d’état enregistré depuis le renouvellement. |

Ces relevés contrôlent le fonctionnement technique des files. Aucune campagne,
transaction, décision KYC ou synchronisation commerciale n’a été déclenchée
pour ce contrôle. Les résultats des opérations métier restent à vérifier
dans leurs journaux respectifs.

### Retour arrière

Suivre la [procédure de retour à la configuration précédente](../../docs/operations/background-jobs.md#retour-à-la-configuration-précédant-la-bascule).
Rétablir d’abord le booléen dans SSM via un nouveau plan Terraform relu,
puis renouveler et contrôler les tâches API. Conserver le worker, les files
et les données. Ne pas rejouer de campagne ni de paiement.

## INFRA-2026-12-23-001 — Droits de déploiement et migrations des courses

| Champ | Valeur |
| --- | --- |
| Date et opérateur | 23 décembre 2026 à 08 h 50, Kinshasa, Codex |
| Statut | Préparation locale pour staging et production, aucune modification AWS |
| Type et référence | CI/CD, sécurité, données et observabilité. Voir [l’audit avant déploiement](../../docs/operations/audit-2026-12-23-avant-deploiement.md). |

### Contexte et modifications

Les tests partageaient le droit OIDC du déploiement. La migration de support
prenait un verrou bloquant les insertions de notifications. Deux exécutions
TypeORM pouvaient se chevaucher.

| Fichier | Modification et effet |
| --- | --- |
| `.github/workflows/deploy.yml` et `deploy-staging.yml` | Le job de vérification lit le dépôt. Seul le job de livraison dépendant reçoit `id-token: write`. Actions externes épinglées par SHA, identifiants Git non persistés. Diagnostic ECS détaillé à consulter en privé. |
| `.github/workflows/gcloud.yml` et `main.yml` | Livraison historique uniquement sur déclenchement manuel et activation explicite. Plus de publication Cloud Run à chaque push sur master. |
| `package.json`, `src/database/run-migrations.ts`, `migration-lock.ts` | La commande de production acquiert un verrou consultatif PostgreSQL sur la connexion TypeORM, exécute en mode `each` et limite la durée du processus à huit minutes. Les appels directs à l’ancien CLI ne prennent pas ce verrou. |
| `src/database/migrations/1780000175…` à `1780000182…` | Attentes bornées, reprise des associations invité et validation de contrainte dans une transaction distincte. Quatre index construits en concurrence avec reprise des index invalides. |
| `src/common`, `src/trip-requests` | Compteurs agrégés `HTTP_CLIENT_ERRORS` et `REQUEST_MAP` par processus. Swagger limité à development et test. |

### Paramètres, coûts et données

Les variables GitHub `LEGACY_CLOUD_RUN_ENABLED` et `LEGACY_LIGHTSAIL_ENABLED`
restent absentes ou à faux pour garder ces chemins inactifs. Aucune nouvelle
variable obligatoire pour la livraison ECS. Garder `GUEST_RIDES_ENABLED` absent
ou à faux jusqu’à la recette de l’origine HTTPS, du SMS, de WhatsApp et du code.
La purge horaire reste active et supprime aussi les coordonnées des invités des
réservations et demandes terminées éligibles après 30 jours. Vérifier la durée
de conservation avant déploiement. Cette suppression est irréversible sans sauvegarde.

Aucun changement de ressources AWS, politique IAM, capacité, routage BullMQ ou
paramètre SSM. Les deux jobs GitHub, les index et les journaux peuvent entraîner
une hausse d’utilisation des minutes CI, des E/S et du stockage.

### Livraison et validation

1. Vérifier la rotation des secrets exposés, le dernier point de restauration et
   l’historique `typeorm_migrations`. Vérifier les rôles existants puis répéter
   les migrations sur une restauration isolée de taille comparable.
2. Valider le candidat fusionné en staging. Contrôler les définitions ECS,
   `TRUSTED_PROXY_CIDRS`, les paramètres SSM, la santé HTTP et les files.
   Aucun plan Terraform requis par ces modifications.
3. Après validation, livrer via le workflow de release. Vérifier la fin de la
   migration avant la mise à jour du worker puis de l’API sur le même digest.

Les tests locaux des politiques CI et le scénario PostgreSQL à deux connexions
ont réussi. Vérifier ensuite les cibles ALB, les erreurs par route, la latence,
les index invalides et le retard des files pendant la stabilisation puis sur un
cycle métier. Les bilans normaux `REQUEST_MAP` nécessitent le niveau de log
`log` de Nest, les lectures différées ou échouées remontent en avertissement.

### Retour arrière

Arrêter la livraison sur erreur. Vérifier dans ECS si une migration tourne
encore avant de réessayer. Comparer les migrations enregistrées aux index et
contraintes en base. Revenir aux révisions ECS compatibles du worker et de
l’API si nécessaire. Conserver les données et corriger le schéma en avant.
Ne pas dérouler de migration inverse destructive sur une base en service.

## INFRA-2026-12-20-001 — Surveillance des callbacks, règlements et SMS terrain

Le 20 décembre 2026, préparation locale par Codex pour ECS production. Aucun
plan appliqué. Référence interne `docs/operations/correctifs-audit-2026-12-20.md`.

### Objectif et changements

L’API pouvait refuser les callbacks signés ou demander une revue financière
sans alerte dédiée pour ces cas. `payment-monitoring.tf` prépare deux filtres
sur le journal ECS de l’API et deux alarmes SNS à partir d’une occurrence sur
cinq minutes. Les conflits de paiement utilisent l’alarme de rapprochement
existante sur une minute. Les marqueurs sont
`PAWAPAY_CALLBACK_UNAUTHORIZED`, `PAYMENT_REVIEW_REQUIRED` et `FIELD_SMS_REVIEW`.
Ils signalent respectivement un refus de signature, une revue de paiement et
un SMS terrain à relire. Une alerte ne prouve jamais qu’un débit a eu lieu.

### Impacts et déploiement

Prévoir le coût de deux métriques personnalisées, de deux alarmes et des
notifications SNS. Aucun nouveau droit IAM, secret, identifiant client en
dimension ou changement réseau. Les filtres lisent les prochains journaux.
Vérifier le plan Terraform et les abonnements SNS avant application. Traiter
séparément les migrations applicatives et le déploiement de l’API. L’activation
des paiements pawaPay reste indépendante.

### Validation, surveillance et retour arrière

Les événements applicatifs sont testés en local avec des données fictives.
La réception SNS et les seuils restent à vérifier en préproduction. Vérifier
les journaux et la file de revue avant toute régularisation. Pour retirer ces
alarmes, retirer uniquement les ressources du fichier et examiner le plan de
suppression. Conserver les journaux, les dossiers en base et le sujet SNS.

## INFRA-2026-12-18-001 — Bascule indépendante des imports Stores

### Contexte et statut

18 décembre 2026 à 18 h 11, Africa/Kinshasa. Préparation locale par Codex,
cible ECS production. Les deux exécuteurs ont traité des imports distincts.
Le statut de l’API seul ne permettait pas de savoir lequel avait traité une tâche.

### Configuration et impacts

- Dans `background-jobs.tf`, `enable_store_imports_bullmq` vaut `false`
  par défaut et exige une capacité worker positive pour passer à `true`.
  `ecs.tf` injecte le booléen non secret `STORE_IMPORTS_BULLMQ_ENABLED`
  directement dans l’environnement de l’API. Ne pas l’importer dans SSM.
  `deploy-jobs.cjs` vérifie la présence du worker pour cette bascule aussi.
- La CI exigeait déjà `TRUSTED_PROXY_CIDRS` dans `environment`, tandis que
  Terraform l’injectait dans `secrets`. L’API reçoit maintenant les mêmes CIDR
  calculés depuis les sous-réseaux publics de l’ALB dans `environment` uniquement.
  Le paramètre SSM existant reste géré pour les anciennes révisions.
- La valeur `true` coupe le cron API des imports uniquement. La valeur
  `false` ne réactive jamais ce cron si `BULLMQ_ENABLED=true`. Le worker
  conserve son propre réglage BullMQ. La planification automatique dépend
  toujours de `STORE_SYNC_ENABLED`. Laisser les annonces séparées.
- Aucun changement IAM, de capacité, de réseau ou de schéma. Le journal
  applicatif existant conserve aussi le résultat des tentatives automatiques
  sous la même politique de rétention. Aucun déploiement ni import réel.

### Validation et retour arrière

Matrice des deux indicateurs, tests CI et lecture des tentatives sur
PostgreSQL isolé vérifiés localement. Contrôler le plan et la définition ECS
avant de livrer l’image. Après livraison du worker, de l’API puis de l’admin, vérifier
la file `store-imports-v1`, les accès Google et Apple et l’exécuteur d’un import
manuel avant la bascule. Contrôler ensuite les tâches en attente. Si le worker
est indisponible et la bascule globale désactivée, rétablir la valeur `false`
sur l’API et renouveler ses tâches. Conserver les files et les imports existants.
Voir [le guide Stores](../../docs/store-management.md).

## INFRA-2026-12-17-001 — Précontrôle proxy avant nouvelle image (N53, local)

### Métadonnées, contexte et cause

17 décembre 2026, Africa/Kinshasa. Opérateur : Codex. Cible : production.
Type : CI/CD et sécurité. Statut : **préparé localement, non appliqué**.
Le nouvel HTTP refuse le démarrage en production sans `TRUSTED_PROXY_CIDRS`.
Le workflow épinglait seulement l'image dans la dernière définition de tâche :
une définition antérieure à l'injection Terraform pouvait donc échouer au démarrage.

### Modifications et paramètres

- `pin-task-definition.cjs` appelle `assert-http-task-environment.cjs` avec
  `--require-trusted-proxy` pour le déploiement API. Vérification avant enregistrement
  de la définition ECS, migrations et mise à jour du service ; aucune valeur publiée.
- Le paramètre doit apparaître une fois dans `environment`, sans doublon SSM,
  avec des IP/CIDR explicites non globaux. Sa correspondance réelle aux sous-réseaux
  ALB doit encore être revue dans le plan Terraform : le script ne consulte pas AWS.
- Le worker non HTTP garde son parcours actuel. Aucun secret, droit IAM,
  dimensionnement ou ressource AWS modifié ; aucun coût AWS ajouté par ce lot.
- `deploy.yml` exécute aussi les tests du précontrôle et de la politique proxy/ALB.

### Livraison et disponibilité

1. Revoir et approuver un plan Terraform contenant l'injection des CIDR des
   sous-réseaux ALB, sans appliquer aveuglément les autres changements locaux.
2. Appliquer ce plan autorisé avec l'image actuellement compatible ; vérifier
   que la définition API candidate contient l'injection avant la nouvelle image.
3. Livrer les migrations 166000 à 169000, avec `migrationsTransactionMode: each`.
   167000 ajoute la contrainte de revue `NOT VALID` (nouveaux changements protégés),
   169000 valide les lignes existantes dans une transaction distincte.
   Ne pas imposer `--transaction all` : cela conserverait le verrou initial.
4. Déployer l'image API/worker puis contrôler ECS, cibles ALB, `/health/live`,
   `/health` et paiements en attente. Surveiller les erreurs durant le rollout
   et au moins 15 minutes après sa fin ; aucune observation AWS réalisée ici.

La première phase DDL demande toujours un verrou bref ; `lock_timeout=5s` et
`statement_timeout=30s` bornent l'attente et la requête, sans garantir zéro latence.
Le découpage s'appuie sur le mécanisme `NOT VALID` puis `VALIDATE CONSTRAINT`
documenté dans [PostgreSQL — ALTER TABLE](https://www.postgresql.org/docs/current/sql-altertable.html).
Si la validation échoue, garder la contrainte existante et relancer après diagnostic.
Le retour applicatif conserve les colonnes et preuves : aucun `migration:revert`
des migrations financières 166000/167000/169000. Pas de restauration d'image
supprimant le contrôle de débit sans revue sécurité.

### Validation et limites

- Précontrôle local et politique proxy/ALB : 6 tests réussis.
- PostgreSQL isolé : validation de contrainte conservant la création simultanée
  de paiements réussie ; ce résultat n'est pas une mesure de la charge RDS réelle.
- Terraform non modifié dans ce lot ; aucun `apply`, `terraform validate`, push,
  déploiement ECS ou migration de production exécuté. L'ordre opérationnel reste
  à vérifier sur le plan et la définition de tâche réellement retenus.

## INFRA-2026-12-15-001 — Alerte de revue des paiements N5/N17 (préparée localement)

### Métadonnées, contexte et état initial

15 décembre 2026, Africa/Kinshasa. Opérateur : Codex. Environnement cible :
production et environnements utilisant ce module Terraform. Type : observabilité.
Statut : **préparé et validé localement, non appliqué**. Référence : N5/N17 de
l'audit sécurité. Le backend local enregistre les rapprochements insolubles et
leur marqueur de log, mais aucune alerte dédiée n'était définie.

### Modifications et ressources prévues

- `payment-reconciliation-monitoring.tf` : un `aws_cloudwatch_log_metric_filter`
  sur `aws_cloudwatch_log_group.ecs_app` (pas le worker), marqueur textuel
  `PAYMENT_REVIEW_REQUIRED`, valeur 1 / défaut 0, namespace incluant l'environnement.
- Une alarme `payment-review-required`, Sum >= 1 pendant 60 s, notBreaching pour
  les données absentes, vers `aws_sns_topic.alerts` existant. Aucune action OK :
  le retour à OK ne représente pas la résolution du stock SQL de revues.
- `README.md`, runbook `docs/finance/payment-reconciliation-review.md` et trois
  tests de politique ajoutés. UI `zwanga-admin` raccordée séparément, style conservé.
- **Variables/SSM : aucune. IAM : aucune nouvelle permission.** Pas de nouvelles
  dimensions contenant des identifiants ou des données personnelles.

### Impacts

Aucune interruption attendue du filtre/alarme seuls ; aucun redimensionnement,
worker ou réseau changé. Une métrique personnalisée et une alarme CloudWatch
facturables après application. Aucun coût nouveau engagé par ce travail local.
La migration backend additive `1780000167000` est un prérequis de l'API, pas une
action de cette modification Terraform. Aucune donnée de production modifiée.

### Livraison et surveillance

1. Vérifier sauvegarde et migration du lot backend ; appliquer le schéma avant
   l'API. Ne pas exécuter de migration descendante destructive.
2. Générer un **nouveau** plan avec les paramètres opérateur habituels, examiner
   les deux ressources et tout autre changement ; approbation requise avant apply.
3. Installer la supervision avant l'API pour capter les premières transitions,
   puis déployer l'admin compatible. Vérifier abonnements SNS confirmés et chaîne
   de livraison, sans créer de faux paiements pour tester l'alarme.
4. Examiner immédiatement les pages de revue existantes puis régulièrement :
   filtre non rétroactif, signal possible manqué entre commit SQL et log, absence
   de rappel par dossier tant que l'alarme reste ALARM. Pas une alarme de panne
   du scheduler ; ne remplace pas la supervision de disponibilité.

### Validation et retour arrière

`terraform validate -no-color` : réussi dans WSL. 5 politiques infrastructure
réussies (dont 3 nouvelles) ; 108 tests admin ciblés et TypeScript admin réussis.
66 tests backend unitaires/HTTP réexécutés et réussis. `fmt -check` du nouveau
fichier et contrôle documentaire `HEAD WORKTREE` réussis ; ce dernier exécuté avec
CRLF retirés du flux en mémoire, sans modifier le script Windows. Diff checks
backend/admin réussis. Détail et limites consignés dans le runbook.
Pas de plan, apply, test SNS ou vérification FlexPay réelle dans ce lot.

Retour arrière : garder le schéma et les événements SQL ; retirer l'UI au besoin.
Toute suppression d'alarme nécessite un nouveau plan approuvé et retire seulement
la supervision, jamais la dette de traitement. Aucun redébit automatique.
[Runbook et limites](../../docs/finance/payment-reconciliation-review.md).

## INFRA-2026-12-14-001 — Quotas par client et sondes de vie (préparé localement)

### Métadonnées et justification

14 décembre 2026, Africa/Kinshasa. Opérateur : Codex. Type : sécurité/réseau.
Statut : **préparé localement, non appliqué**. Référence : audit du 14 décembre,
N8/N9. Sans proxy déclaré, les clients anonymes partagent l'IP du répartiteur ;
les profils production imposaient `/health`, diagnostic profond limité en débit.

### Modifications

- `ecs.tf` : `TRUSTED_PROXY_CIDRS` dérivé des CIDR des sous-réseaux publics qui
  hébergent l'ALB, après les surcharges opérateur. Injection par le paramètre SSM
  Terraform `ecs_environment`, comme les autres variables du conteneur.
  En production : `/zwanga-api/production/env/TRUSTED_PROXY_CIDRS` dans SSM,
  référencé par `valueFrom` dans la définition de tâche ECS backend. Ne pas
  l'ajouter au mobile ou à l'admin ; le `.env` local ne configure pas ECS.
- `ssm.tf` : ce nom est réservé et ne peut pas être remplacé par un paramètre
  externe découvert ou déclaré manuellement. Aucun secret n'est documenté ici.
- `production.auto.tfvars` et `profiles/capacity-175.tfvars.json` : sonde ALB
  `/health/live`. `/health` reste le diagnostic de disponibilité DB/Redis/schéma.
- Le serveur HTTP refuse désormais un démarrage `NODE_ENV=production` sans
  topologie de proxy explicite. Le worker sans serveur HTTP n'est pas concerné.
- Staging : Caddy obtient `172.30.77.2` sur le réseau Compose dédié
  `172.30.77.0/29` (pool dynamique `172.30.77.4/30`). Seule cette adresse est
  approuvée ; PostgreSQL et Redis restent sur le réseau par défaut. Le paramètre
  ne peut pas être surchargé par les intégrations SSM de staging.

### Impacts et procédure avant déploiement

Aucune ressource AWS, aucun IAM, aucune donnée ni migration modifiés ici.
Pas de nouveau service payant ; ajout d'un paramètre runtime SSM. Le changement
de réseau staging recréera ses conteneurs concernés lors du prochain déploiement.

1. Vérifier que le réseau staging `172.30.77.0/29` n'entre pas en conflit avec les
   réseaux/routes du serveur avant de déployer sa configuration.
2. Régénérer et examiner un plan Terraform dans l'environnement choisi. Vérifier
   la propriété/import éventuel d'un paramètre `TRUSTED_PROXY_CIDRS` déjà créé
   hors Terraform ; ne pas l'écraser ni l'importer aveuglément.
3. Appliquer la configuration SSM/tâche et la sonde **avant de déployer l'image
   exigeant la variable**, ou via une livraison coordonnée. Vérifier la référence
   SSM dans la définition de tâche réellement utilisée par le workflow.
4. Déployer les correctifs backend et worker après validation des tests ; suivre
   la stabilité ECS/ALB, `/health/live`, `/health`, les 429 de connexion et les
   journaux d'expiration. Aucune activation de fonction métier supplémentaire.

Retour arrière : restaurer l'image précédente en conservant les CIDR valides et
la sonde de vie. Ne pas supprimer la variable tant qu'une image qui l'exige
tourne. Ne pas revenir automatiquement aux quotas partagés par IP ALB.

### Validation locale

- 2 contrôles de politique ALB/SSM réussis ; 18 tests unitaires staging réussis.
- 44 contrôles architecture/BullMQ/infrastructure réussis.
- Terraform `validate` et état AWS : non vérifiés dans ce lot.
- TypeScript sans émission réussi ; 82 tests applicatifs ciblés et 215 tests
  PostgreSQL isolés réussis (3 ignorés). Détail et limites dans le suivi de l'audit.


## INFRA-2026-12-10-006 — Correctifs Android Vitals préparés et testés localement

### Périmètre et statut

10 décembre 2026, Africa/Kinshasa. Suite du diagnostic 005, correctifs backend
locaux uniquement. **Aucun déploiement, appel Google/Apple réel, changement IAM,
SSM, Terraform ou bascule BullMQ effectué.** L'état de production documenté en
005 est une observation antérieure, non une nouvelle vérification dans ce lot.

### Corrections et limites

- Les requêtes `slowStartRateMetricSet` incluent désormais `startType`, aussi
  pour le détail par version. Cette dimension est obligatoire selon la
  [documentation Google](https://developers.google.com/play/developer/reporting/reference/rest/v1beta1/vitals.slowstartrate).
- Un parseur dédié valide exactement les dimensions attendues. Il conserve
  séparément `COLD`, `WARM` et `HOT`, avec une sérialisation stable indépendante
  de l'ordre retourné par Google. Les versions numériques acceptent les
  représentations `stringValue` et `int64Value`, sans conversion JavaScript
  susceptible de perdre de la précision, ni utilisation du libellé de version.
  Voir [DimensionValue](https://developers.google.com/play/developer/reporting/reference/rest/v1beta1/anomalies#DimensionValue)
  et le [guide des jeux de métriques](https://developers.google.com/play/developer/reporting/metricset-intro).
- Les valeurs mal formées, dimensions supplémentaires/manquantes ou dupliquées
  restent rejetées sans exposer la réponse fournisseur. Toutes les pages doivent
  être valides avant publication d'une partition ; les autres sources valides
  restent conservées en cas d'échec partiel.
- Le stockage existant distingue chaque type, date et version, sans migration.
  Les taux restent accessibles par l'API de métriques détaillées. Le tableau de
  bord non dimensionné et les alertes de seuil n'additionnent plus ces taux :
  **`google.slowStartRate` en est exclu tant qu'ils ne proposent pas de choix de
  `startType`**. Ni somme, ni moyenne non pondérée, ni zéro artificiel. Le catalogue
  et les notes du tableau de bord signalent cette limite ; les autres métriques
  et alertes conservent leur fonctionnement. Cache tableau de bord versionné `v4`.
- Le refus `PROVIDER_PERMISSION_DENIED` du rendu lent reste explicite, avec un
  import partiel. Aucun élargissement de permissions ni masquage de cette erreur.

Le défaut `startType` est vérifié dans le code et la documentation. La forme
exacte rejetée en production pour les versions n'a pas été capturée : accepter
les deux représentations documentées est un correctif de compatibilité testé
avec des réponses synthétiques, **pas une preuve de résolution en production**.

### Validation locale

- 190 tests Stores réussis, 13 suites hors intégrations PostgreSQL.
- 19 tests réussis sur un PostgreSQL 18 temporaire en boucle locale :
  réimport idempotent, correction d'une partition sans toucher aux autres,
  conservation des trois types, absence de faux total et de fausse alerte,
  maintien des alertes crashs. Aucune lecture du `.env` ni de base applicative.
  Un premier essai a échoué au démarrage de PostgreSQL dans le bac à sable ;
  la relance autorisée hors bac à sable a réussi, avec nettoyage du cluster.
- 32 contrôles d'architecture réussis ; vérification TypeScript
  `tsc --noEmit --incremental false -p tsconfig.build.json` réussie.
  Aucun artefact compilé ni service local redémarré pour cette vérification.
  Aucun test de charge ou téléphone requis.

### Déploiement ultérieur et retour arrière

Aucune ressource AWS, coût permanent, variable d'environnement ou migration
ajouté. Après validation du lot, déployer la même image corrigée sur l'API et le
worker par la procédure habituelle, sans modifier les flags en même temps.
Relancer ensuite une seule synchronisation Vitals bornée depuis l'admin et
vérifier le résultat SQL, les diagnostics par source et les dimensions détaillées.
Qualifier séparément l'accès ou l'éligibilité Google du rendu lent. Ce lot seul
ne valide pas la bascule exclusive BullMQ.

En cas de régression, interrompre les nouveaux imports Vitals et rétablir l'image
précédente API/worker selon la procédure de déploiement. **Le rollback de code seul
ne rend pas sûres les anciennes lectures globales si des points `startType` ont
déjà été importés** : conserver les garde-fous d'agrégation ou suspendre les
vues/alertes concernées jusqu'à correction. Ne pas supprimer les données importées
automatiquement. Aucun rollback nécessaire maintenant : la production est inchangée.

## INFRA-2026-12-10-005 — Imports admin vérifiés ; Android Vitals reste partiel

### Périmètre et méthode

10 décembre 2026, entre 01 h 20 et 01 h 28, Africa/Kinshasa. Contrôle de
production après les imports manuels déclenchés par l'opérateur dans l'admin.
**Observation uniquement : aucune bascule API ni nouvelle opération métier.**
L'opérateur a précisé avoir lancé des imports et non le bouton de test de
connexion : l'absence de nouveau job `connection` n'est donc pas une perte de job.

Trois diagnostics Fargate ponctuels ont successivement vérifié le test de
connexion, les imports, puis les états techniques de leurs sous-sources.
Même image immuable et même rôle que `zwanga-api-production-jobs:5`, sans Nest
ni démarrage d'un consommateur supplémentaire. Chaque contrôle SQL utilise
une seule connexion TLS vérifiée, une transaction `READ ONLY` confirmée,
des délais de requête courts et un `ROLLBACK` final. Aucune réponse fournisseur,
donnée personnelle, identité admin, valeur SSM ou entrée de job affichée.
Les diagnostics n'ont pas appelé Google ou Apple ni réexécuté les imports.
Les trois tâches sont confirmées `STOPPED`, avec un code de sortie 0.
Coût Fargate ponctuel uniquement, aucune capacité
permanente supplémentaire et aucun changement IAM.

### Résultats durables

Jobs créés entre **01 h 15 min 20 s et 01 h 15 min 23 s**, chacun avec une seule
tentative. Les cinq résultats sont présents dans le journal d'audit SQL.
Les durées ci-dessous couvrent création → fin, attente de prise en charge comprise.
Le compteur `processed` représente les éléments traités par le code, pas des
utilisateurs, ni nécessairement de nouvelles lignes uniques.

| Import manuel | État enregistré | `processed` | Durée |
| --- | --- | ---: | ---: |
| Google — avis | `succeeded` | 0 | 7,26 s |
| Google — rapports | `succeeded` | 3 135 | 11,97 s |
| Google — Android Vitals | `failed`, `STORE_PARTIAL_IMPORT` | 155 | 19,04 s |
| Apple — avis | `succeeded` | 4 | 4,49 s |
| Apple — catalogue | `succeeded` | 153 | 11,55 s |

Un import d'avis Google vide n'est pas un échec. Pour Vitals, les lots valides
sont conservés et l'échec partiel est signalé explicitement par le worker métier.
Au contrôle SQL de **01 h 25 min 48 s** : zéro job Stores `pending`, `running`
ou `unknown`, zéro lease expiré. Le dernier `checkedAt` de la connexion Google
reste le 7 décembre : un import n'actualise pas ce test séparé.

### Diagnostic Android Vitals

États des sources enregistrés par ce job, sans consulter les rapports bruts :

- Crashs et ANR globaux, wakelocks globaux et accès aux groupes d'erreurs : disponibles.
- Détails par version des crashs, ANR et wakelocks : `INVALID_PROVIDER_RESPONSE`.
  Le rejet est dans le traitement de réponse ; la forme exacte rejetée reste à
  isoler avant toute modification du parseur. Ne pas assouplir toutes les validations.
- Démarrages lents, globaux et par version : `PROVIDER_REQUEST_REJECTED`.
  Un défaut précis est aussi vérifié dans `src/store-management/google-vitals.ts` :
  les dimensions demandées sont seulement `[]` ou `['versionCode']`, alors que
  Google exige `startType` pour chaque requête de ce jeu de métriques. Le parseur
  et le stockage des dimensions devront également distinguer les types de démarrage,
  sans additionner des taux incompatibles. C'est une cause probable du refus observé,
  pas une preuve issue du message fournisseur, qui n'a pas été exposé.
- Rendu lent : `PROVIDER_PERMISSION_DENIED` ; ne pas attribuer automatiquement
  ce refus à un manque IAM global, puisque les autres sources répondent. Google
  décrit ce jeu comme des données de rendu pour les jeux. Éligibilité et accès
  à vérifier séparément, sans élargissement de droits pendant cette observation.
- Réveils excessifs, globaux et par version : indisponibles sans code d'erreur,
  correspondant dans le code à une réponse sans lignes pour la période.

Références officielles consultées :
[dimension startType obligatoire](https://developers.google.com/play/developer/reporting/reference/rest/v1beta1/vitals.slowstartrate),
[jeu de métriques de rendu lent](https://developers.google.com/play/developer/reporting/reference/rest/v1beta1/vitals.slowrenderingrate).

### Santé et limites de validation

À **01 h 20**, mêmes deux API `:51` et même worker `:5`, tous `HEALTHY`,
déploiements terminés. Vingt heartbeats sur vingt minutes, sept files BullMQ
sans attente ni échec enregistré, 37/37 alarmes `OK`. `/health/live` et `/health`
répondent HTTP 200. Les deux cibles ALB sont saines.

Sur les quinze minutes mesurées vers **01 h 24** : maximum CPU worker 2,07 %,
mémoire worker 8,59 %, CPU RDS 7,70 %, 22 connexions SQL maximum ; aucune éviction
Valkey. Aucun échantillon 5xx ALB/cibles retourné sur cette fenêtre. Ces mesures
ponctuelles ne certifient ni la capacité en charge, ni une surveillance permanente.

**Les erreurs métier SQL et les erreurs de transport BullMQ sont distinctes.**
Des files sans échec ne signifient pas que chaque import fournisseur est complet.
Le repli cron API coexiste encore avec le worker : le résultat SQL ne permet pas
d'attribuer les imports réussis à un consommateur précis. Le test réel de lecture
depuis `JobsRole` de l'entrée 004 reste une preuve séparée.

### Suite et retour arrière

Aucun code applicatif, flag, service, déploiement ou paramètre de production
n'a été modifié. Relecture SSM finale : `BULLMQ_ENABLED`,
`DIDIT_KYC_ARCHIVE_ENABLED` et `DIDIT_ADMIN_REVIEW_ENABLED` restent `false`.
Le plan de bascule 004 reste **non appliqué**. Aucun retour arrière
métier nécessaire ; ne pas supprimer les résultats ni rejouer automatiquement
les imports. Prochaine étape proposée : corriger/tester localement les requêtes
et le parseur Vitals, qualifier le refus de rendu lent, puis refaire une recette
contrôlée avant de valider la bascule exclusive BullMQ. Contrôles de syntaxe Node,
`git diff --check` et contrôle de documentation infrastructure réussis. Le nombre
de fichiers signalé par ce dernier sous WSL inclut les différences de fins de
ligne préexistantes : le statut Git Windows ne montre que ce journal modifié.
Aucune normalisation du dépôt, aucun commit ni push.

## INFRA-2026-12-10-004 — Accès Google du worker vérifiés, plan de bascule API préparé

### Métadonnées et périmètre

10 décembre 2026, Africa/Kinshasa. Opérateur : assistant, après accord pour
tester les accès Stores du worker et préparer la prochaine étape. Production.
Statut : **contrôle fournisseur réussi ; plan candidat non appliqué**.
Aucun changement du service ECS, de SSM, d'IAM ou de données métier pendant
cette étape. Le repli cron API reste actif.

### Contrôle réel depuis le rôle worker

Une tâche Fargate ponctuelle a utilisé exactement l'image immuable et le rôle
`zwanga-api-production-JobsRole` de la définition `zwanga-api-production-jobs:5`.
Identité AWS, nombre de tâches, stabilité des services et image commune API/worker
contrôlés avant lancement. Seule la commande de cette tâche isolée était remplacée
par un diagnostic ; le service jobs est resté à un worker.

Le diagnostic a instancié les classes **compilées de l'image déployée**
`StoreConfig`, `StoreAuth`, `StoreHttp` et `GooglePlayProvider`, puis exécuté
`sync(..., 'connection', ...)` avec une échéance globale de 75 secondes.
Pas de bootstrap Nest, SQL ou BullMQ, ni de lecture de fichiers locaux `.env`.
Résultats issus des appels réels, sans exposer les tokens ni les réponses :

| Capacité | Résultat |
| --- | --- |
| Google Play — lecture des avis, au plus un avis demandé | disponible |
| Android Vitals — lecture du jeu de métriques crash | disponible |
| Google Cloud Storage — liste bornée des rapports statistiques | disponible |

L'échange WIF avec les credentials temporaires ECS et les trois autorisations
de lecture sont donc vérifiés depuis **JobsRole**, et non seulement relus dans IAM.
La tâche `3e6e51677810404fb4e8129db55812c3` s'est terminée avec le code 0 et un
marqueur `passed=true`. Aucun edit Google, publication, réponse à un avis, SMS,
écriture Didit ou écriture SQL n'a été exécuté. Un faible coût Fargate ponctuel
est associé à ce diagnostic ; aucune capacité permanente supplémentaire créée.

**Limite :** ce test ne constitue pas un import durable enregistré dans l'admin,
ni une validation des parseurs de rapports complets ou des accès Apple. Un test
« connexion Google » via l'admin de production a été demandé à l'opérateur pour
vérifier aussi l'autorisation HTTP, l'enregistrement du job et son historique.
Ne pas fabriquer un utilisateur admin, un token ou une ligne SQL pour contourner
ce parcours. Tant que le repli API coexiste, un job normal peut être pris par
l'API ou par le worker ; son succès seul ne permet pas d'attribuer le consommateur.

### Plan de bascule préparé, non exécuté

Le fichier opérateur actif conserve `enable_background_jobs=false`. Pour obtenir
un candidat sans modifier ce désir actuellement appliqué :

```bash
terraform plan -input=false -lock-timeout=30s -detailed-exitcode \
  -var-file=operators.tfvars -var=enable_background_jobs=true \
  -out=jobs-api-cutover-candidate-20261210.tfplan
```

Génération à **01 h 00 min 44 s**, Africa/Kinshasa. Plan complet et applicable,
revu en mémoire sans afficher les valeurs sensibles : **0 ajout, 1 modification,
0 suppression**. Seule ressource concernée :
`aws_ssm_parameter.ecs_environment["BULLMQ_ENABLED"]`, valeur `false` → `true`.
Empreinte SHA-256 :
`5870f96e4697c01412c68e5a074fb596c1a8d1764364a96ae183741d4c200f8f`.
Plan ignoré par Git, à ne pas partager : il peut contenir d'autres secrets de l'état.

**Aucun apply ni redéploiement API.** Ce plan ne renouvelle pas les tâches ECS.
Les paramètres SSM injectés ne sont chargés qu'au démarrage du conteneur ; le
changement seul ne désactive donc pas les crons dans les deux tâches déjà lancées.

Avant une bascule approuvée : terminer la validation métier contrôlée, synchroniser
`operators.tfvars` avec la valeur explicitement approuvée, régénérer/revoir le plan,
l'appliquer puis renouveler progressivement le service API sur son image épinglée,
sans remplacer cette image par un template `latest`. Vérifier la configuration de
déploiement ECS et les marges SQL avant le renouvellement. Observer ensuite les
résultats métier, les files, SQL et la disponibilité API pendant au moins 30 minutes.

### État observé et retour arrière

Au relevé de **01 h 01**, même worker `:5` et mêmes deux tâches API `:51`,
tous `HEALTHY`. Dix-neuf heartbeats observés, sept files avec zéro attente,
zéro échec et zéro retard, 37/37 alarmes `OK`, `/health/live` et `/health` HTTP 200.
`BULLMQ_ENABLED`, `DIDIT_KYC_ARCHIVE_ENABLED` et `DIDIT_ADMIN_REVIEW_ENABLED` en
SSM restent `false`. Surveillance ponctuelle, pas un test de charge ni une
surveillance continue après la fin de cette intervention.

Il n'y a pas de bascule à annuler à cette étape. Après une future bascule, le
retour arrière consiste à remettre le flag API à `false` via un plan revu,
renouveler/vérifier les API, puis seulement réduire le worker si nécessaire.
Ne pas supprimer Valkey, les jobs SQL ni leur historique, et ne pas rejouer les
opérations dont l'effet fournisseur est incertain. Aucun commit ni push effectué.

Références officielles : [lecture des avis Google Play](https://developers.google.com/android-publisher/api-ref/rest/v3/reviews/list),
[fédération d'identité AWS vers Google](https://docs.cloud.google.com/iam/docs/workload-identity-federation-with-other-clouds),
[chargement des paramètres SSM dans ECS](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/secrets-envvar-ssm-paramstore.html).

## INFRA-2026-12-10-003 — Premier worker BullMQ activé, repli API conservé

### Métadonnées et périmètre

10 décembre 2026, Africa/Kinshasa. Opérateur : assistant, après accord explicite
« Oui, appliquer et surveiller le premier worker ». Environnement : production.
Type : Terraform, ECS et observabilité. Statut : **appliqué ; démarrage vérifié**.
Cette entrée complète les prérequis des entrées 001 et 002. Elle ne bascule pas
les crons API vers BullMQ seul et n'active ni l'archivage ni l'arbitrage Didit.

### Précontrôle métier sans lecture de données personnelles

ECS Exec étant désactivé, exécution d'une tâche Fargate ponctuelle sur l'image
immuable du worker `:5`, avec une commande de diagnostic à la place de Nest.
Une seule connexion PostgreSQL, TLS avec vérification du certificat, transaction
`REPEATABLE READ READ ONLY`, délai de requête de 4 secondes et limite globale
de 45 secondes. Aucun accès aux numéros, messages, documents KYC ou secrets dans
les sorties ; uniquement des compteurs. Aucun démarrage des traitements métier
ni appel fournisseur par ce diagnostic. Tâche terminée avec le code 0 :
`1269977e16b6461e8a9efa41b3a65fb5`.

- SMS : **1 brouillon**, 0 campagne programmée, 0 en cours, 0 suspendue,
  0 destinataire en attente ou en cours, 0 test SMS en cours.
- Stores : **0 tâche pending/running/unknown**, y compris les imports manuels.
  Intégrations Google et Apple activées ; contrôle Google antérieur présent,
  contrôle Apple antérieur absent. Ces marqueurs ne prouvent pas la réussite
  future d'un appel depuis le worker.
- SQL : 27 connexions observées, dont celle du diagnostic active, pour un
  maximum configuré de 181. Ce relevé ponctuel n'est pas un test de capacité.

### Plan revu, application et ressources

Les contrôles AWS ont confirmé l'API `:51` à 2 tâches saines, le service jobs
`:5` à zéro tâche, l'image commune épinglée par digest et les drapeaux attendus.
Les 22 alarmes existantes étaient `OK`. Le nouveau plan a été comparé en mémoire
au candidat 001 : **tous les changements de ressources sont identiques**.

```bash
terraform plan -input=false -lock-timeout=30s -detailed-exitcode \
  -var-file=operators.tfvars -out=jobs-first-worker-approved-20261210.tfplan
terraform apply -input=false jobs-first-worker-approved-20261210.tfplan
terraform plan -input=false -lock-timeout=30s -detailed-exitcode \
  -var-file=operators.tfvars
```

Plan généré à 00 h 40 min 36 s ; SHA-256 vérifié avant application :
`30cdd4ac9fc70e71ded290c9303b75f7d8a7123b5873ef69986d5f7649cd425d`.
Application achevée à **00 h 42 min 19 s**, code 0 :
**16 ajouts, 1 modification, 1 suppression**.

- `aws_ecs_service.jobs[0]` : nombre souhaité 0 → 1, définition conservée sur
  **`:5`**, image ECR immuable identique à celle de l'API.
- Quinze alarmes créées : heartbeat et deux alarmes pour chacune des sept files.
- Modèle Terraform de tâche jobs remplacé pour ajouter les références SSM Stores ;
  ce remplacement n'a pas fait changer la révision du service en fonctionnement.
- API, RDS, Redis applicatif, Valkey BullMQ et paramètres SSM : aucun changement.
- `operators.tfvars` conserve `enable_background_jobs_infra=true`,
  `background_jobs_desired_count=1`, **`enable_background_jobs=false`** ; son
  commentaire indique désormais l'application effective.
- Les fichiers de plan restent ignorés par Git : ils peuvent contenir des secrets.
  Ne pas les joindre, publier ni afficher en JSON brut.

### Surveillance et limites de validation

Worker `6599e9b3145f407a8c38dc45a53bc5e1`, démarré à **00 h 42 min 50 s** :
`RUNNING`, puis `HEALTHY`, sans remplacement pendant les contrôles initiaux.
Les sept files publient leurs métriques : SMS, preuves KYC, noms de profil,
mises à jour applicatives, expiration des trajets, arbitrage KYC et imports Stores.
Au dernier relevé (heartbeat à **00 h 48 min 56 s**), chacune rapporte zéro
attente, zéro échec et zéro retard d'attente. **Sept heartbeats successifs**
sont présents ; aucune erreur BullMQ n'a été relevée dans les événements du
worker examinés. La même tâche est restée saine pendant cette observation.

Deux lignes d'avertissement de démarrage ont été classifiées sans afficher
les logs bruts : avertissement `pg-connection-string` sur la compatibilité
future des modes SSL, puis conseil Node `--trace-warnings`. Le premier indique
que les modes concernés sont actuellement traités comme `verify-full` ; ce
n'est pas une preuve de désactivation TLS. Prévoir une revue du mode SSL
explicite avant une future mise à niveau majeure du client PostgreSQL.

Les alarmes nouvelles ont transitoirement affiché `INSUFFICIENT_DATA` et
l'alarme heartbeat `ALARM` avant réception des métriques. Elles sont toutes
revenues `OK` : **37/37 alarmes** au relevé suivant. Une notification d'alerte
de démarrage peut donc avoir été envoyée par SNS ; aucune alarme n'a été désactivée.

Les deux tâches API initiales sont conservées et `HEALTHY`. Les probes externes
`/health/live` et `/health` répondent HTTP 200. Le plan post-application s'est
terminé à **00 h 44 min 11 s**, code 0, **aucun changement**.

Derniers points CloudWatch disponibles à 00 h 47 (maximum par minute) :
worker CPU 1,99 %, RAM 8,20 % ; API CPU 2,63 %, RAM 32,13 % ; RDS CPU 6,07 %,
22 connexions. Valkey jobs : mémoire 2,12 % / 2,00 % selon le nœud, aucune
éviction rapportée. Le CPU worker avait atteint 58,46 % au démarrage puis diminué.
Ces chiffres reflètent une activité faible, pas une capacité sous charge.

Une sonde `/health` depuis le PC a pris 9,84 s, toujours avec HTTP 200. Vérification
complémentaire : deux cibles ALB `healthy`, dernier p95 `TargetResponseTime`
101,7 ms (maximum 105,1 ms), aucune donnée 5xx publiée dans la fenêtre de 15 min.
Les sondes suivantes ont répondu en 1,45 s (`/health/live`) et 0,81 s (`/health`).
Les mesures ne corroborent donc pas un ralentissement serveur correspondant ;
elles ne permettent pas à elles seules d'attribuer précisément le délai réseau.

Contrôles locaux : **11/11 tests** `test/background-jobs-infra.test.cjs`, contrôle
documentaire infrastructure et vérification des espaces du changelog réussis.
Le statut Git Windows ne montre que ce changelog modifié ; le fichier opérateur,
les diagnostics ponctuels et les plans sont ignorés. Aucun commit ni push effectué.

Surveillance ponctuelle de mise en service, non automatisation récurrente.
Un heartbeat et des files sans échec ne certifient pas chaque traitement métier.
Aucun SMS, import Store ou dossier Didit n'a été créé pour tester les fournisseurs.
L'échange Google WIF réel depuis le worker et les droits métier Play/GCS restent
à tester au moyen d'un import contrôlé ; l'IAM a seulement été validé à l'étape 002.

### Impacts, protections et suite

Le worker ajoute la facturation Fargate 0,25 vCPU / 1 Gio, son IPv4 et ses alarmes.
Le diagnostic ponctuel entraîne également un faible coût Fargate. Aucune migration
SQL, modification IAM supplémentaire, ouverture réseau ni suppression de données
n'a été effectuée. Les handlers activés peuvent désormais exécuter leurs écritures
métier ; les baux SQL et l'idempotence protègent la coexistence avec les crons API.

Le flag API SSM `BULLMQ_ENABLED` reste `false`. Le worker utilise sa valeur locale
`true`. `DIDIT_KYC_ARCHIVE_ENABLED=false` et `DIDIT_ADMIN_REVIEW_ENABLED=false`
restent en place. SMS marketing reste activé comme avant ; la synchronisation
planifiée Stores reste désactivée, sans empêcher de futurs imports manuels.

Prochaine étape séparée : choisir un import Store contrôlé, vérifier son résultat,
puis examiner la bascule API via `enable_background_jobs=true`, nouveau plan revu
et renouvellement progressif des tâches API. Ne pas combiner cette bascule avec
l'activation Didit ou une campagne SMS réelle sans validation distincte.

### Retour arrière

Tant que le repli API est confirmé actif, remettre
`background_jobs_desired_count=0` dans le fichier opérateur, générer et revoir un
nouveau plan, puis l'appliquer après accord. Ne pas réappliquer l'ancien plan et
ne pas supprimer le Valkey ni les données métier. Après une future bascule API,
réactiver d'abord le repli et vérifier les nouvelles tâches API avant d'arrêter
le worker. L'arrêt n'annule pas les effets métier déjà produits ; ne pas rejouer
une opération dont le résultat est incertain.

## INFRA-2026-12-10-002 — Autorisation Google WIF du worker BullMQ

### Métadonnées et périmètre

10 décembre 2026, validation à 00 h 26 min 39 s, Africa/Kinshasa. Opérateur :
assistant, après accord explicite de l'équipe pour cette modification ciblée.
Environnement : production. Type : IAM Google / accès intercloud.
Statut : **permissions appliquées et relues ; worker toujours arrêté**.
Cette opération résout le premier prérequis de l'entrée 001 ; elle ne constitue
pas une autorisation d'appliquer le plan Terraform ni de reprendre des campagnes.

### Modification réalisée

Projet Google `zwanga-512110` (`243495792368`), pool `zwanga-aws-prod`, provider
AWS `ecs-fargate`. Le compte de service ciblé est celui référencé par le
paramètre SSM `STORE_GOOGLE_CLIENT_EMAIL` de production.

1. La condition du provider accepte désormais uniquement les sessions des
   deux rôles suivants, toujours dans le compte AWS `046374119247` :
   `zwanga-api-production-ECSTaskRole` et `zwanga-api-production-JobsRole`.
   Le préfixe exact de chaque rôle se termine par `/` ; aucun joker n'a été ajouté.
2. Le rôle worker a été ajouté au binding `roles/iam.workloadIdentityUser`
   du compte de service, avec le principal exact :

   ```text
   principalSet://iam.googleapis.com/projects/243495792368/locations/global/workloadIdentityPools/zwanga-aws-prod/attribute.aws_role/zwanga-api-production-JobsRole
   ```

La condition complète du provider après modification est :

```text
assertion.account == '046374119247' && (assertion.arn.startsWith('arn:aws:sts::046374119247:assumed-role/zwanga-api-production-ECSTaskRole/') || assertion.arn.startsWith('arn:aws:sts::046374119247:assumed-role/zwanga-api-production-JobsRole/'))
```

### Vérification et impacts

- Avant écriture : identité AWS, existence du rôle worker, références SSM,
  provider actif, condition précédente et mapping contrôlés. Toute différence
  inattendue aurait interrompu l'opération.
- Après écriture : condition relue à l'identique ; compte AWS et mapping
  d'attributs conservés. Le binding API reste présent.
- Comparaison de toutes les autorisations directes du compte de service :
  seul le principal worker a été ajouté ; aucun autre membre, rôle ou condition
  n'a changé. Pas de nouvelle clé privée, ni de nouveaux droits Play/GCS.
- Service ECS jobs relu : révision `:5`, **0 tâche souhaitée, 0 en cours**.
- Aucun `terraform apply`, déploiement, changement SSM, migration SQL, campagne
  ou import Store n'a été exécuté. Aucune nouvelle capacité facturable démarrée.
- `operators.tfvars` conserve le candidat à un worker et le flag API `false` ;
  seul son commentaire de prérequis a été actualisé dans cette étape.

La relecture IAM ne remplace pas un échange réel de jeton depuis une tâche
worker. La propagation IAM, l'authentification effective et les droits métier
Google Play/GCS restent à contrôler lors de la mise en service approuvée.

### Suite et retour arrière

Vérifier d'abord les campagnes SMS et imports manuels en attente, puis obtenir
l'accord de démarrage. Revalider le candidat Terraform de l'entrée 001 avant
application si l'état ou la configuration ont changé ; garder la bascule API
désactivée pendant les premiers contrôles du worker. L'archivage et l'arbitrage
Didit restent hors de cette activation.

Pour révoquer seulement cet ajout, retirer le principal worker du binding
`roles/iam.workloadIdentityUser`, puis rétablir la condition API seule de
l'entrée 001. Relire préalablement l'état pour préserver toute modification
ultérieure ; ne jamais remplacer la politique IAM entière ni supprimer le
principal API. Si des workers sont alors actifs, coordonner l'arrêt des imports
avant révocation. Aucune révocation n'a été exécutée dans cette intervention.

Références : [condition du provider AWS](https://cloud.google.com/sdk/gcloud/reference/iam/workload-identity-pools/providers/update-aws)
et [ajout ciblé d'un binding](https://cloud.google.com/sdk/gcloud/reference/iam/service-accounts/add-iam-policy-binding).

## INFRA-2026-12-10-001 — Plan du premier worker BullMQ, activation non effectuée

### Métadonnées et objectif

10 décembre 2026, Africa/Kinshasa. Opérateur : assistant, à la demande de
l'équipe. Environnement : production. Statut : **planifié, non appliqué**.
Types : Terraform, observabilité, vérification IAM en lecture seule.
Objectif : préparer un seul worker après la livraison applicative, sans
basculer les crons API et sans déclencher de traitements pendant cette intervention.

### État vérifié et configuration locale

- API `zwanga-api-production-api:51` : 2 tâches souhaitées/en cours,
  déploiement `COMPLETED`.
- Worker `zwanga-api-production-jobs:5` : 0 tâche souhaitée/en cours,
  déploiement `COMPLETED`. Une définition déployée ne prouve pas qu'un worker tourne.
- Contrôle précédent, revalidé pendant la préparation : l'API et la révision
  worker `:5` ont la même image ECR épinglée par digest.
- `operators.tfvars` (fichier opérateur local ignoré par Git) prépare désormais
  `background_jobs_desired_count=1`, avec `enable_background_jobs_infra=true`
  et **`enable_background_jobs=false`**. Cette modification n'a pas été appliquée.
- Aucun changement de `.env`, de valeur SSM, de permission IAM, de campagne ou
  de configuration Google n'a été effectué.

### Plan complet sauvegardé et relu sans divulgation de secrets

Depuis `infra-aws`, avec Terraform 1.14.6 sous WSL :

```bash
terraform validate
terraform plan -input=false -lock-timeout=30s -detailed-exitcode \
  -var-file=operators.tfvars -out=jobs-first-worker-20261210.tfplan
```

Le plan a été généré le 10 décembre à 00 h 17 min 24 s, heure de Kinshasa
(`2026-12-09T23:17:24Z`). Résultat : **16 ajouts, 1 modification, 1 suppression**.
Le contrôle JSON a été fait en mémoire, en n'affichant que les noms des
ressources, les actions et les attributs techniques non sensibles.

| Ressource | Changement prévu |
| --- | --- |
| Alarmes `jobs_heartbeat`, `jobs_backlog`, `jobs_failed` | Création de 15 alarmes : heartbeat et deux alarmes pour chacune des sept files |
| `aws_ecs_service.jobs[0]` | Seul `desired_count` passe de 0 à 1 ; la définition de tâche reste explicitement `zwanga-api-production-jobs:5` |
| `aws_ecs_task_definition.jobs[0]` | Remplacement du template Terraform `:3`, pour ajouter 15 références SSM Stores ; ce n'est pas le remplacement de la révision `:5` utilisée par le service |
| Service API, RDS, Redis applicatif, Valkey BullMQ, paramètre SSM `BULLMQ_ENABLED` | Aucun changement ; le flag reste `false` |

Le template Terraform conserve son image `:latest`, mais le plan ne le fait
**pas** utiliser au service : celui-ci reste sur `:5`, épinglée par la CI.
Ne pas remplacer manuellement cette révision par le nouveau template.

Le plan contient potentiellement les secrets et l'état : il est couvert par
`.gitignore`, ne doit être ni commité, ni joint à un ticket, ni partagé en JSON brut.
Empreinte SHA-256 du candidat :
`A943B71E2D3B53EE27BC4DE1EB2FED00F47CB98D24F8ECB48ADD6F44F677564F`.

### Prérequis bloquant la mise en service

1. **Google WIF : rôle worker non autorisé, constat confirmé.** Le provider
   est actif, mais sa condition impose le compte AWS `046374119247` et le
   préfixe STS `assumed-role/zwanga-api-production-ECSTaskRole/` uniquement.
   Le binding `roles/iam.workloadIdentityUser` du compte de service Google ne
   contient également que ce rôle API. `zwanga-api-production-JobsRole` est
   absent des deux contrôles. Après accord explicite, ajouter uniquement ce
   rôle aux deux niveaux, en conservant le rôle API et la restriction de compte.
   Ne pas ouvrir l'accès à tous les rôles AWS et ne pas créer de clé privée.
   Les droits Google Play/GCS métier et l'échange réel depuis le worker restent
   à vérifier ; une configuration IAM cohérente ne certifie pas tous les imports.
2. **Reprise métier : inventaire des campagnes non réalisé.** Le précontrôle SSM
   a relevé `SMS_MARKETING_ENABLED=true` et `SMS_MARKETING_PROVIDER_CONFIRMED=true`.
   Examiner les campagnes programmées/en cours et leurs destinataires avant
   démarrage. Le repli API peut déjà les traiter ; démarrer le worker n'est pas
   un test à vide. `STORE_SYNC_ENABLED=false` n'arrête pas les imports manuels
   déjà en attente lorsque `STORE_MANAGEMENT_ENABLED=true`.
3. **Didit : garder les protections en place.** Le précontrôle SSM a relevé
   `DIDIT_KYC_ARCHIVE_ENABLED=false` et `DIDIT_ADMIN_REVIEW_ENABLED=false`.
   La présente étape ne les active pas.

### Validation, impacts et suite

- `terraform validate` : valide, zéro erreur et zéro avertissement.
- `terraform fmt -check operators.tfvars` : valide après formatage local.
- `node --test test/background-jobs-infra.test.cjs` : **11 tests réussis**.
- Plan complet : code de sortie 2 (changements présents), `applyable=true`,
  `complete=true`, `errored=false`. Aucun `apply`, démarrage ou envoi réalisé.
- Impact après application seulement : un worker Fargate 0,25 vCPU / 1 Gio,
  son IPv4 et 15 alarmes ajoutent des coûts. Aucun nouveau Redis, changement
  de capacité API/RDS, migration SQL ou arrêt de service n'est prévu par ce plan.
  Le worker pourra cependant écrire les données métier de ses traitements.

Après résolution des prérequis et approbation, revérifier le plan si l'état
ou les fichiers ont changé, puis appliquer le candidat explicitement approuvé.
Contrôler les logs, la santé, le heartbeat, les sept files et les résultats
métier. Ce n'est qu'ensuite qu'un autre plan pourra activer
`enable_background_jobs=true`, suivi du renouvellement progressif des tâches API.
Surveiller alors au moins 30 minutes : retards métier, échecs, SQL et latence API.

### Retour arrière

Avant toute bascule API, remettre le nombre souhaité de workers à zéro via
un nouveau plan revu ; garder le repli API actif. Après bascule, remettre d'abord
le flag API à `false`, renouveler et vérifier les tâches API, puis arrêter le
worker. Ne supprimer ni les tables métier ni le Valkey ; ne pas rejouer un SMS
dont le résultat est incertain. La suspension des traitements n'annule pas
les effets métier déjà exécutés.

## INFRA-2026-12-09-001 — Préparation des imports Stores dans le worker BullMQ

### Métadonnées et objectif

9 décembre 2026, Africa/Kinshasa. Opérateur : développement local. Statut :
préparé, non appliqué sur AWS. Types : application, CI/CD, observabilité.
Référence : compléments de collecte Google/Apple et consommation dans l’admin.
Les imports Stores étaient exécutés par les crons API ; le worker doit désormais
disposer des mêmes accès sans recevoir les secrets JWT/paiements de l’API.

### Modifications

- `background-jobs.tf` : liste explicite des paramètres Stores et du contrôle
  d’annonces automatiques existant. Les clés restent référencées via SSM.
  Aucune valeur métier n’est activée et aucune taille/capacité n’est modifiée.
- `background-jobs-monitoring.tf` : alarmes `OldestWaitingSeconds` et
  `FailedJobs` pour `store-imports-v1`, seulement si le worker est actif.
- `scripts/store-worker-config.cjs` et `scripts/deploy-jobs.cjs` : copie des
  seuls paramètres autorisés depuis la définition API vers la révision worker.
  Refus des doublons source/valeur et des clés privées en clair ; suppression
  des anciennes configurations Stores propres au template worker.
- `StoreJobsModule`, `StoreScheduler`, catalogue BullMQ : réveil toutes les
  30 secondes et repli API lorsque BullMQ est désactivé. Données/idempotence/baux
  restent dans les tables Stores existantes ; aucune migration ajoutée.

### Impacts et déploiement

Pas de nouvelle ressource de calcul ou Redis ; deux alarmes CloudWatch et le
trafic fournisseur peuvent ajouter des coûts après activation. Aucun rôle IAM
externe Google n’est modifié automatiquement. Avant bascule, autoriser le rôle
de tâche worker dans la fédération Google et vérifier ses permissions Play/GCS.
Les clés Apple restent côté serveur ; les retours TestFlight importés excluent
les identités, commentaires et journaux bruts.

Revoir le plan Terraform avec les variables opérateur habituelles, puis approuver
son application séparément. Déployer worker et API du même digest dans cet ordre,
puis l’admin. Tester une courte période et les diagnostics par source avant
d’activer la synchronisation automatique. Le flag global BullMQ reste inchangé.

### Vérification et surveillance

Tests locaux : contrat de copie CI et couverture des alarmes, démarrage du module
worker sans cron/contrôleurs, parseurs/permissions/agrégations Stores et rendu admin.
Les résultats détaillés sont consignés dans `docs/CHANGEMENTS_TECHNIQUES.md`.
Pas de plan, apply ni test fournisseur réel dans cette intervention.
Après déploiement, suivre les deux alarmes de la file, les jobs SQL Stores,
`STORE_PARTIAL_IMPORT`, les dates des relevés et les refus de permissions.
Les compteurs BullMQ suivent le réveil technique, pas la réussite de chaque import.

### Retour arrière

Conserver les données SQL. Si le worker est restauré vers une image sans la
nouvelle file, remettre auparavant le repli API avec une coordination de tous
les domaines affectés par `BULLMQ_ENABLED`. Arrêter seulement `STORE_SYNC_ENABLED`
ne suspend pas les jobs manuels déjà en attente. Ne pas revenir à un template
worker dont les flags sont plus permissifs que ceux de l’API.

## INFRA-2026-12-08-009 — Contrôle après apply et préparation du déploiement CI

### Résultat observé

8 décembre 2026, Africa/Kinshasa. Après confirmation de l'opérateur, les lectures
AWS dans le compte `046374119247`, région `eu-central-1`, confirment les effets
attendus du plan examiné en entrée 008 :

- La définition API `zwanga-api-production-api:49` est active et contient les
  17 nouvelles références SSM SMS/Didit, sans référence attendue manquante.
- La définition worker `zwanga-api-production-jobs:3` est active et contient
  ces mêmes références, ainsi que `GOOGLE_MAPS_API_KEY`.
- L'API utilise toujours la révision `:48` : 2 tâches souhaitées, 2 en cours,
  aucune en attente. Le worker utilise toujours `:2` : 0/0/0.
- L'alarme ALB de latence utilise désormais `TreatMissingData=ignore`.
- Les contrôles SSM restent `BULLMQ_ENABLED=false`,
  `DIDIT_ADMIN_REVIEW_ENABLED=false`, `DIDIT_KYC_ARCHIVE_ENABLED=false` et
  `SMS_MARKETING_ENABLED=true`. Seuls ces booléens ont été affichés.

Ces contrôles attestent les changements de configuration observés, pas encore
le déploiement de l'application ni le bon fonctionnement métier en production.
Aucun apply, démarrage de worker ou envoi externe n'a été exécuté par l'agent.

### Prochaine étape : publier les correctifs, puis passer par la CI

La branche locale et distante `deploy/backend-worker-20261208` pointe sur
`4678bedd694dfa4576e39f254963a2f646af8af1`. La branche distante `release`
pointe sur `352ab0f6fc5974da6aa5640972305861d78c6d0a` lors du contrôle.
Les correctifs locaux de l'import SSM, de normalisation LF et leurs tests,
les deux workflows et la documentation ne sont pas encore commités.
Les trois rapports d'audit non suivis sont hors de ce lot ; ne pas utiliser
`git add .`, ni inclure `.env`, les plans ou les états Terraform.

Après publication de ce lot et revue de la PR vers `release`, la CI doit
construire une image immuable, épingler son digest dans les définitions ECS,
exécuter les migrations applicatives, mettre à jour la définition du worker
en conservant son nombre de tâches à zéro, puis déployer l'API. Ne pas lancer
directement les templates `:49`/`:3`, qui référencent `:latest`, et ne pas
exécuter la tâche d'import Neon vers RDS.

### Contrôle bloquant avant la fusion : campagnes SMS

**Worker arrêté ne signifie pas envois SMS désactivés.**
`src/sms-marketing/sms-delivery.scheduler.ts` appelle le traitement de secours
toutes les 10 secondes lorsque `BULLMQ_ENABLED=false`. La livraison s'exécute
si la fonctionnalité et le transport sont configurés, dans la fenêtre d'envoi
et avec les autres garde-fous du module. Une campagne programmée arrivée à
échéance ou déjà en cours peut donc être traitée par la nouvelle API.

L'inventaire des campagnes de production n'a pas été réalisé. Avant la fusion
qui déclenche le déploiement, vérifier les campagnes programmées/en cours et
leurs destinataires dans l'admin de production. Si leur reprise n'est pas
voulue, obtenir l'accord de l'opérateur pour les suspendre ou désactiver
temporairement `SMS_MARKETING_ENABLED` dans SSM avant le démarrage des nouvelles
tâches. Aucune suspension ni modification SSM n'a été effectuée ici.

L'activation du worker puis de BullMQ, et celle de l'archivage Didit, restent
des étapes contrôlées distinctes. L'arbitrage Didit reste suspendu jusqu'à la
mise à jour compatible de l'admin.

## INFRA-2026-12-08-008 — Plan SMS/Didit corrigé : revue satisfaisante, apply restant à effectuer

### Candidat et preuves

8 décembre 2026, Africa/Kinshasa. Le nouveau plan
`ssm-sms-didit-20261208-lf.tfplan` a été généré avec Terraform `1.14.6` à
`2026-12-08T13:06:51Z` (14 h 06 Africa/Kinshasa). La sortie transmise indique
**2 ajouts, 2 modifications, 2 destructions**, sans erreur, avec sauvegarde du
plan. La lecture locale du JSON en mémoire confirme `errored=false` et
`applyable=true` ; aucune valeur sensible n'a été publiée.

Empreinte SHA-256 du candidat examiné :
`171a9d43b94efdd28a228efbaedfaae6cf0d1ba3462928260f52f682f17af62d`.
Le fichier est ignoré par Git. Les sessions AWS Windows et Ubuntu WSL ciblent
toutes deux le compte `046374119247` ; contrôles AWS en `eu-central-1`.

### Résultat de la revue

| Ressource | Action et contrôle |
| --- | --- |
| `aws_ecs_task_definition.backend` | Remplacement de la définition suivie par Terraform, avec 17 références SSM SMS/Didit ajoutées ; aucune retirée, image inchangée par rapport au state |
| `aws_ecs_task_definition.jobs[0]` | Remplacement de la définition, avec les mêmes références et `GOOGLE_MAPS_API_KEY` ; aucune retirée, image inchangée par rapport au state |
| `aws_cloudwatch_metric_alarm.alb_high_latency` | Seul `treat_missing_data` passe de `missing` à `ignore` |
| `aws_ssm_parameter.ecs_environment["DIDIT_ADMIN_REVIEW_ENABLED"]` | Description et tags ajoutés, alias KMS remplacé par l'ARN ; valeur `false` inchangée ; correspondance alias/ARN confirmée par `kms describe-key` |

La tâche `aws_ecs_task_definition.database_import` est désormais **sans
changement** : commande identique à celle du state, sans retour chariot CRLF.
Les 21 destructions du plan interrompu ont disparu. Aucune modification des
services ECS, de RDS ou des groupes Redis n'est prévue.

Les variables réellement embarquées conservent l'infrastructure BullMQ activée,
la bascule API désactivée, le nombre de workers à zéro, la stratégie d'auth Redis
`SET` et les destinataires d'alerte renseignés. Lecture ECS durant la revue :
API `:48`, 2 tâches souhaitées / 2 en cours / 0 en attente ; worker `:2`, 0/0/0.
L'apply ne doit pas être confondu avec le déploiement du backend : les services
ignorent les changements Terraform de `task_definition`, et les nouvelles
références ne seront consommées qu'au déploiement de nouvelles tâches.

### Application proposée à l'opérateur

Revue satisfaisante pour ce périmètre limité ; **aucun apply exécuté par
l'agent**. En l'absence de déploiement concurrent et si le fichier reste le
candidat identifié ci-dessus, depuis PowerShell, sur une seule ligne :

```powershell
wsl -d Ubuntu --cd /mnt/c/Users/hp/projects/zwanga-backend/infra-aws --exec terraform apply -lock-timeout=60s ssm-sms-didit-20261208-lf.tfplan
```

Passer un plan sauvegardé lance les opérations sans nouvelle demande `yes`.
Ne pas ajouter `-var-file` ou `-auto-approve`, ne pas employer l'ancien plan
CRLF. Si Terraform déclare le plan périmé, refaire puis revoir un plan avec
`operators.tfvars` ; ne pas forcer ou désactiver le verrouillage.

Après succès, transmettre seulement la ligne `Apply complete!` et les
éventuelles erreurs masquées. Vérifier ensuite les nouvelles révisions et
l'absence de changement des comptes de tâches, publier les correctifs locaux
et préparer le déploiement CI de l'image compatible. Ne pas lancer la tâche
d'import de données. Le démarrage du worker, les campagnes SMS et l'activation
de l'archivage Didit restent des étapes distinctes ; l'arbitrage Didit reste
suspendu jusqu'à la mise à jour de l'admin.

Cette revue n'a effectué que des lectures AWS et une mise à jour documentaire.
Aucun changement de capacité, secret, données, service ou coût AWS appliqué.

## INFRA-2026-12-08-007 — Plan interrompu : paramètres opérateur non pris en compte

### Constat et diagnostic

8 décembre 2026, revue de la sortie fournie après la préparation du correctif LF.
La sortie annonce `1 to add, 4 to change, 21 to destroy`, puis échoue sur les
préconditions du budget et du topic d'alerte : `alert_email_addresses` est vide.
Elle se termine par `-out=ssm-sms-didit-20261208-lf.tfplan: command not found`.
Le fichier de plan corrigé n'existe pas dans le répertoire local contrôlé.

Ces destructions ne sont pas les remplacements de définitions ECS attendus :
elles incluent le Redis dédié BullMQ, ses groupes de sécurité, son rôle IAM,
son paramètre SSM et son secret d'authentification. Le changement du Redis
applicatif de `SET` vers `ROTATE` est également hors périmètre.

Lecture locale, sans afficher de valeur sensible : `operators.tfvars` existe,
contient des destinataires d'alerte, `enable_background_jobs_infra=true`,
`enable_background_jobs=false`, `background_jobs_desired_count=0` et
`redis_auth_token_update_strategy="SET"`. La sortie est donc incompatible avec
la prise en compte normale de ce fichier.

Cause probable : commande multiligne coupée ou continuation PowerShell utilisée
dans Bash, avec perte de l'argument `-var-file`. La commande exacte n'étant pas
dans l'extrait, ce mécanisme reste une déduction. `operators.tfvars` n'est pas un
nom de fichier automatiquement chargé par Terraform : il faut le passer
explicitement. Les préconditions ont bloqué la génération d'un plan réussi ;
ne pas les supprimer et ne pas désactiver les alertes pour contourner cet échec.

### Reprise proposée

Ouvrir **PowerShell** (invite commençant par `PS`) et coller la commande suivante
en **une seule ligne**, sans caractère de continuation. Elle fixe le répertoire
WSL et transmet tous les arguments ensemble :

```powershell
wsl -d Ubuntu --cd /mnt/c/Users/hp/projects/zwanga-backend/infra-aws --exec terraform plan -input=false -lock-timeout=60s -var-file=operators.tfvars -out=ssm-sms-didit-20261208-lf.tfplan
```

Si l'opérateur choisit plutôt le terminal **Ubuntu/Bash**, utiliser ces deux
commandes, chacune sur une seule ligne :

```bash
cd /mnt/c/Users/hp/projects/zwanga-backend/infra-aws
terraform plan -input=false -lock-timeout=60s -var-file=operators.tfvars -out=ssm-sms-didit-20261208-lf.tfplan
```

Exiger une fin sans erreur et `Saved the plan to: ...`, puis examiner le résumé
et les ressources avant tout apply. Refuser toute suppression du Redis BullMQ,
de ses secrets ou de son service pour ce raccordement SMS/Didit. Ne pas réutiliser
l'ancien plan CRLF et ne pas présumer du nombre d'actions du prochain candidat.

Cette revue ne modifie ni le fichier opérateur ni les valeurs par défaut ; seul
le journal est complété. Aucun appel AWS, nouveau plan, apply ou déploiement
effectué par l'agent. L'extrait transmis ne montre aucune application réussie ;
l'état réel de la production n'a pas été relu durant cette étape.

## INFRA-2026-12-08-006 — Script d'import ECS : normalisation LF et régression Linux

### Contexte, autorisation et périmètre

8 décembre 2026, Africa/Kinshasa. Après le constat de l'entrée 005,
l'opérateur autorise le correctif et les tests **locaux uniquement**. Statut :
correctif local validé, non déployé ; nouveau plan production restant à générer.
Aucun apply, lancement d'import de données, écriture SSM, démarrage de worker,
appel Didit ou envoi SMS effectué pendant cette étape.

### Modifications

- `database-import.tf` normalise le heredoc avec
  `replace(local.database_import_command, "\r\n", "\n")` au moment de construire
  la commande ECS `sh -ec`. Le script métier, ses arguments et ses contrôles
  restent inchangés. La correction résiste à un prochain checkout Windows CRLF,
  sans imposer une configuration Git globale aux développeurs.
- `test/terraform-database-import.test.cjs` vérifie le contrat de génération,
  l'identité des commandes issues des variantes LF/CRLF, les gardes des URL et
  les arguments de restauration, puis analyse leur syntaxe avec `sh -n`.
  Seuls des prologues synthétiques sont exécutés ; jamais le script d'import.
- Les workflows production et staging exécutent ce garde-fou avant leurs
  étapes de déploiement. Sur Windows, le contrôle négatif Linux peut être rejoué
  avec `TERRAFORM_IMPORT_TEST_WSL_DISTRO=Ubuntu` ; Git Bash seul tolère le CRLF
  et ne remplace pas cette preuve Linux.

### Validation réalisée

| Contrôle local | Résultat |
| --- | --- |
| Régression avant correctif | Absence de normalisation détectée ; défaut CRLF reproduit sous Linux |
| Suite ciblée avec Node `24.22.1`, PowerShell et shell Ubuntu WSL | **51 tests réussis, 0 échec, 0 ignoré**, dont 6 gardes du script d'import ; SSM simulé, pas d'AWS réel |
| `terraform fmt -check database-import.tf` | Réussi |
| `terraform validate -no-color` | Configuration valide avec Terraform `1.14.6` |
| Évaluation de l'expression avec `terraform console` dans un dossier vide, sans backend ni fournisseur | Variantes LF et CRLF identiques, zéro retour chariot, interpolations shell préservées ; aucun script exécuté |

La suite ciblée comprend également les gardes BullMQ/CI, les tests d'import SSM,
les politiques KMS, le backend Terraform et les tests du dispositif de scan de
secrets. Il ne s'agit ni d'un nouvel audit exhaustif de secrets, ni d'un test de
restauration PostgreSQL ou de disponibilité en production.

### Nouveau plan requis et suite

Ne pas appliquer `ssm-sms-didit-20261208.tfplan` : ce plan sauvegardé contient
encore la commande CRLF identifiée dans l'entrée 005. Modifier le code ne
recalcule pas un plan déjà enregistré. Conserver un nouveau nom de candidat.

Après vérification du compte attendu et sans déploiement concurrent, depuis
PowerShell :

```powershell
wsl -d Ubuntu --cd /mnt/c/Users/hp/projects/zwanga-backend/infra-aws --exec terraform plan -input=false -lock-timeout=60s -var-file=operators.tfvars -out=ssm-sms-didit-20261208-lf.tfplan
```

Cette commande est documentée pour l'opérateur, pas exécutée par l'agent durant
ce correctif. Examiner le nouveau plan avant tout apply ; ne pas présumer de son
nombre d'actions ni supprimer les références SSM attendues pour obtenir un plan
vide. Ne publier que le résumé et les noms des ressources, jamais le plan
binaire, son JSON complet, le state ou les valeurs sensibles.

Aucun changement de capacité, de coût AWS, d'IAM ou de logique de restauration
n'est effectué par ce correctif local. La valeur des paramètres et l'état des
services n'ont pas été relus en production pendant ces tests. Ne pas revenir à
la commande CRLF ; en cas de problème, suspendre le déploiement et conserver les
données. La mise en route du worker et l'activation de l'archivage restent des
étapes séparées ; l'arbitrage Didit reste suspendu jusqu'à l'admin compatible.

## INFRA-2026-12-08-005 — Revue du plan SMS/Didit : blocage sur les fins de ligne Linux

### Périmètre et état réel

8 décembre 2026, revue du plan transmis par l'opérateur et du fichier local
`ssm-sms-didit-20261208.tfplan`, généré avec Terraform `1.14.6` à
`2026-12-08T12:11:07Z` (13 h 11 Africa/Kinshasa).
Empreinte SHA-256 du candidat examiné :
`ef0318eb95de7723566875c4a5d863538f610aef330f30f8717a2881cbc4648e`.
Le contenu JSON a été inspecté uniquement en mémoire, sans publier ses valeurs
sensibles. Le fichier binaire est ignoré par Git.

Statut : **plan examiné, non appliqué et déconseillé en l'état**. L'agent n'a
effectué ni apply, ni import de données, ni démarrage de worker ou déploiement.
Le paramètre `DIDIT_ADMIN_REVIEW_ENABLED` apparaît désormais comme une ressource
existante à modifier, et non à créer : ne pas répéter son import dans le state.

### Actions proposées par Terraform

Résumé : **3 ajouts, 2 modifications, 3 destructions**. Les trois couples
destruction/création concernent des révisions de définitions ECS, pas des
services, instances RDS, groupes Redis ou buckets.

| Ressource | Changement observé |
| --- | --- |
| `aws_ecs_task_definition.backend` | 17 nouvelles références SSM SMS/Didit ; aucune référence retirée ; image inchangée par rapport à la définition suivie dans le state |
| `aws_ecs_task_definition.jobs[0]` | Les mêmes 17 références, plus `GOOGLE_MAPS_API_KEY` ; aucune référence retirée ; image inchangée par rapport au state |
| `aws_ecs_task_definition.database_import` | Script identique après normalisation CRLF vers LF, mais 43 séquences CRLF introduites dans le candidat |
| `aws_cloudwatch_metric_alarm.alb_high_latency` | `treat_missing_data` passe de `missing` à `ignore`, conformément au code local ; conserve l'état précédent lorsque le traitement des données manquantes s'applique, y compris un état ALARM |
| `aws_ssm_parameter.ecs_environment["DIDIT_ADMIN_REVIEW_ENABLED"]` | Description et tags Terraform ajoutés, référence KMS alias remplacée par un ARN ; valeur `false` inchangée |

Les variables du plan conservent `enable_background_jobs=false` et
`background_jobs_desired_count=0`. Aucun changement des services ECS n'est
prévu ; leurs `ignore_changes` laissent le choix de la révision au déploiement
CI. L'enregistrement d'une définition n'exécute pas une tâche et ne recharge pas
les paramètres dans les conteneurs déjà lancés. Les révisions désenregistrées
ne doivent plus servir de cible pour un nouveau déploiement ou un retour arrière.

### Défaut confirmé et validation sans accès aux données

Le script intégré à la définition d'import passe de zéro à 43 fins de ligne
Windows CRLF. Il est exécuté par `sh -ec` dans un conteneur Linux : ce n'est pas
uniquement un écart cosmétique. Deux scripts **synthétiques**, sans connexion
réseau ni commande PostgreSQL, ont été exécutés sous Ubuntu WSL :

- avec LF : code de sortie `0` ;
- avec CRLF : code de sortie `2`, dès `set -eu`.

Le véritable script d'import n'a jamais été exécuté pendant cette revue. Il
contient un `pg_restore --clean` et ne doit pas être lancé pour tester les
références SMS/Didit ou le déploiement du backend.

### Suite recommandée

1. Après accord, normaliser les fins de ligne du script au point de génération
   Terraform, indépendamment de la configuration Git Windows, puis ajouter une
   régression et vérifier la configuration localement.
2. Générer et examiner un **nouveau** plan sauvegardé. Le candidat identifié
   ci-dessus ne contient pas ce correctif et ne doit pas être appliqué après
   modification du code en supposant qu'il serait recalculé automatiquement.
3. Vérifier les changements restants, notamment la référence KMS, puis appliquer
   uniquement le nouveau plan approuvé, sans déploiement concurrent.
4. Poursuivre ensuite le déploiement CI du backend compatible et l'activation
   contrôlée du worker selon l'entrée précédente. L'archivage Didit était encore
   désactivé au contrôle SSM de 11 h 26 ; sa valeur courante n'a pas été relue lors
   de cette revue de plan. L'arbitrage manuel doit rester suspendu jusqu'à l'admin
   compatible.

La présente revue ne démarre aucune capacité facturable et ne modifie ni IAM,
ni données métier, ni paramètres AWS. Le candidat ne propose pas de
redimensionnement ; l'activation ultérieure du worker restera une étape séparée.

## INFRA-2026-12-08-004 — SMS marketing / Didit : import SSM terminé, raccordement ECS restant

### Périmètre et preuves

8 décembre 2026, contrôle à 11 h 26 Africa/Kinshasa (10 h 26 UTC), complété
par la lecture des définitions ECS et du state Terraform. L'opérateur confirme
la reprise ciblée des quatre paramètres restants après les 14 premiers imports.
L'agent a effectué uniquement des lectures AWS et des mises à jour documentaires
pendant cette étape : aucun import de state, plan, apply ou déploiement réalisé.

- Compte `046374119247`, région `eu-central-1` vérifiés ; 18 paramètres présents
  sous `/zwanga-api/production/env/`, tous de type `SecureString`.
- Comparaison des 18 valeurs avec le `.env` en mémoire : aucune différence.
  Aucun secret ou contenu de clé copié dans cette documentation ou les sorties.
- API `zwanga-api-production-api:48` : 2 tâches souhaitées, 2 en cours, 0 en attente,
  déploiement `COMPLETED` ; worker `zwanga-api-production-jobs:2` : 0/0 tâche.
- Les deux définitions utilisées ne contiennent parmi ces 18 noms que
  `AWS_S3_PUBLIC_BUCKET`. Les 17 autres références restent à leur ajouter.
- `operators.tfvars` conserve `enable_background_jobs_infra=true`,
  `enable_background_jobs=false` et `background_jobs_desired_count=0`.

### Paramètres et décisions conservées

| Groupe | Noms importés | État contrôlé / rôle |
| --- | --- | --- |
| SMS, activation | `SMS_MARKETING_ENABLED`, `SMS_MARKETING_PROVIDER_CONFIRMED`, `SMS_MARKETING_SENDER_ID` | Activation et confirmation à `true` dans SSM ; Sender ID non recopié |
| SMS, désinscription | `SMS_MARKETING_OPT_OUT_BASE_URL`, `SMS_MARKETING_LINK_HOST` | Correspondent à `https://zwanga-app.com/s/` et `zwanga-app.com` ; parcours public encore à vérifier avant envoi |
| SMS, limites | `SMS_MARKETING_SENDING_WINDOW`, `SMS_MARKETING_FREQUENCY_CAP_DAYS`, `SMS_MARKETING_MAX_RECIPIENTS`, `SMS_MARKETING_RATE_PER_SECOND`, `SMS_MARKETING_DAILY_LIMIT`, `SMS_MARKETING_CREDITS_PER_SEGMENT`, `SMS_MARKETING_PAUSE_AFTER_FAILURES` | Tous présents et égaux aux valeurs locales ; aucun envoi de test effectué |
| Didit, archivage | `DIDIT_KYC_ARCHIVE_ENABLED`, `DIDIT_KYC_ARCHIVE_FULL_DATA_ENABLED`, `DIDIT_KYC_ARCHIVE_RETENTION_DAYS`, `DIDIT_KYC_MEDIA_HOSTS` | Collecte encore **désactivée** ; données complètes à `true`, rétention `1095` jours, liste d'hôtes renseignée mais non recopiée |
| S3, confidentialité | `AWS_S3_PUBLIC_BUCKET` | `false` ; ceci ne remplace pas un contrôle des politiques et ACL réelles du bucket |
| Didit, arbitrage manuel | `DIDIT_ADMIN_REVIEW_ENABLED` | `false`, à conserver jusqu'au déploiement de l'admin compatible |

Importer les paramètres n'active pas ces fonctionnalités dans les tâches ECS
existantes. Le démarrage du worker ou un nouveau déploiement prenant les
paramètres SMS à `true` pourra traiter les campagnes en attente : vérifier
celles-ci avant de démarrer. Ne pas confondre les 1095 jours configurés avec
la collecte effective, qui reste désactivée.

### Prochaine étape : rattacher le verrou Didit au state et préparer le plan

Terraform `1.14.6` est disponible dans Ubuntu WSL, pas dans le PATH PowerShell.
Workspace `default`, backend S3 `tfstates-zwanga-api`, clé
`zwanga/ecs-fargate/eu-central-1/terraform.tfstate`, région `eu-central-1`.
Le backend est déjà initialisé ; aucun `init -reconfigure` ni nouvel état local
n'est nécessaire. Ne pas réinitialiser ou supprimer le state.

Le code `ecs.tf` gère désormais `DIDIT_ADMIN_REVIEW_ENABLED` dans
`aws_ssm_parameter.ecs_environment`, mais cette adresse est absente du state
alors que le paramètre existe déjà dans SSM. Avant l'apply, le rattacher à
cette adresse plutôt que recréer ou supprimer le paramètre. Cette commande
écrit dans le state distant ; elle ne sert pas à changer la valeur SSM.

Depuis PowerShell, ouvrir WSL :

```powershell
wsl -d Ubuntu
```

Puis dans le terminal Ubuntu, après vérification du compte et sans apply concurrent :

```bash
cd /mnt/c/Users/hp/projects/zwanga-backend/infra-aws
aws sts get-caller-identity --query Account --output text --region eu-central-1
# Le compte doit être 046374119247. Sinon, arrêter ici.
terraform import -input=false -lock-timeout=60s -var-file=operators.tfvars \
  'aws_ssm_parameter.ecs_environment["DIDIT_ADMIN_REVIEW_ENABLED"]' \
  '/zwanga-api/production/env/DIDIT_ADMIN_REVIEW_ENABLED'
```

Uniquement si l'import réussit, préparer un plan privé sans modifier le nombre de
workers ni activer la bascule API :

```bash
terraform validate
terraform plan -input=false -lock-timeout=60s -var-file=operators.tfvars \
  -out=ssm-sms-didit-20261208.tfplan
```

Ne pas réimporter une adresse devenue gérée entre-temps. Conserver le plan
privé et ignoré par Git ; il peut contenir des secrets. Partager seulement le
résumé des actions et les adresses de ressources, jamais `show -json`, le
state, les valeurs SSM ni le plan binaire. Cette documentation ne vaut pas
approbation du plan. Examiner tout changement hors SMS/Didit et refuser une
suppression inattendue avant `terraform apply`.

### Étapes ultérieures et limites

1. Examiner le plan complet puis, après accord, appliquer les références ECS.
   Les services ignorent les changements de `task_definition` côté Terraform :
   enregistrer une définition ne suffit pas à déployer cette révision.
2. Publier les correctifs locaux d'import et leur CI, puis déployer le backend
   compatible et ses migrations par le pipeline habituel. Vérifier que l'API
   et le worker prennent la nouvelle configuration et la même image validée.
3. Contrôler la désinscription publique, le proxy Mobishastra et les campagnes
   en attente avant les SMS ; vérifier la confidentialité S3, l'accès worker et
   les hôtes de médias avant d'activer séparément l'archivage Didit.
4. Démarrer un worker avec l'image vérifiée, contrôler sa santé et ses files,
   puis basculer les crons API vers BullMQ. Répercuter les choix dans les
   variables Terraform opérateur pour éviter une désactivation future.
5. Surveiller les tâches ECS, les échecs/retards BullMQ et les erreurs des
   fournisseurs ; ne pas envoyer une campagne ni déclencher un archivage réel
   comme simple vérification technique sans périmètre de recette convenu.

La rotation de `STORE_APPLE_PRIVATE_KEY` exposée précédemment n'est pas confirmée.
Ne pas consigner la nouvelle clé ; révoquer et remplacer la clé concernée puis
mettre à jour uniquement ses consommateurs autorisés.

En arrêt d'urgence après activation, conserver les données et l'audit,
suspendre les campagnes et l'activation concernée, puis renouveler les tâches
pour appliquer la configuration. Ne pas supprimer les paramètres ni réduire
le worker à zéro alors que les API dépendent encore de BullMQ.

## INFRA-2026-12-08-003 — Import SSM partiel : diagnostic sûr et reprise ciblée

### Contexte et constat

8 décembre 2026, Africa/Kinshasa ; correctif local de l'outil d'import.
L'opérateur a importé 14 paramètres avant un échec masqué sur
`SMS_MARKETING_DAILY_LIMIT`. Après vérification du compte AWS attendu, les
lectures des métadonnées SSM confirment neuf paramètres SMS présents et quatre
noms restants absents : `SMS_MARKETING_DAILY_LIMIT`,
`SMS_MARKETING_CREDITS_PER_SEGMENT`, `SMS_MARKETING_PAUSE_AFTER_FAILURES` et
`DIDIT_ADMIN_REVIEW_ENABLED`. Aucune valeur déchiffrée n'a été lue.
La recherche CloudTrail n'a pas apporté d'événement utile : la cause de l'échec
initial n'est pas établie, notamment aucun throttling n'est affirmé.

### Correctif, validation et limites

- L'appel CLI capture ses sorties sans les afficher et distingue le statut de
  sortie d'un avertissement stderr, y compris sur Windows PowerShell 5.1.
- Les diagnostics exposent uniquement un code d'erreur d'une liste explicite
  ou une catégorie fixe ; jamais de capture arbitraire, de valeur ou d'URL.
- Le message d'échec indique le nombre d'écritures confirmées. Aucun retry ni
  rollback automatique : une écriture peut avoir réussi malgré une erreur réseau.
- 39 tests ciblés locaux réussis, dont 19 régressions d'import avec AWS simulé :
  avertissement avec succès, erreurs IAM/session/quota, codes inconnus masqués,
  erreur réseau sans URL et arrêt après import partiel.

Reprise : vérifier la présence du paramètre en échec, puis faire un dry-run et
un import explicitement limités aux noms restants. La modification locale ne
relance aucun import réel et ne modifie ni IAM, Terraform, ECS, quotas ou coûts.
La rotation de la clé Apple exposée avant le correctif précédent reste une
opération distincte, non réalisée par cette préparation. En cas de défaut,
suspendre l'import plutôt que rétablir des diagnostics non masqués.

## INFRA-2026-12-08-002 — Import SSM : ne plus afficher les valeurs dotenv invalides

### Contexte, cause et périmètre

8 décembre 2026, Africa/Kinshasa ; correctif local de l'outil d'import et de sa CI.
Un dry-run filtré SMS/Didit a affiché des lignes d'une clé privée multiligne
non sélectionnée. La validation syntaxique précédait le filtrage des noms et
recopiait les lignes invalides dans les avertissements. Le dry-run n'a pas
écrit de paramètre AWS. Aucun contenu de clé n'est conservé dans cette entrée.

### Modifications et impacts

- `scripts/import-env-to-ssm.ps1` analyse le fichier avant toute écriture,
  masque le contenu des diagnostics et les sorties fournisseur, consomme les
  valeurs multilignes non sélectionnées sans interpréter leur contenu comme
  de nouvelles variables, et refuse une valeur multiligne sélectionnée ou
  non fermée ainsi que les doublons sélectionnés avant les appels AWS.
- Les noms explicitement demandés mais absents sont signalés sans changer SSM.
  Le dry-run ne dépend plus de la présence de la CLI AWS et n'effectue aucun appel.
- `test/ssm-env-import.test.cjs` exécute PowerShell avec un fournisseur AWS
  simulé et des valeurs synthétiques ; les workflows production et staging
  exécutent ces régressions. Le README documente les refus et les valeurs absentes.
- Aucun changement IAM, Terraform, bucket, base, secret réel ou capacité ;
  aucun envoi SMS, archivage Didit ni service payant démarré. Le `.env` réel
  n'est pas réécrit. Les imports restent non transactionnels en cas d'échec AWS.

### Validation, reprise et incident

Exécuter `node --test test/ssm-env-import.test.cjs`, le contrôle documentaire
infrastructure, puis le dry-run filtré avant tout import approuvé. Les tests
vérifient notamment qu'aucune valeur synthétique ne ressort dans les diagnostics
et qu'une erreur syntaxique bloquante empêche toute écriture partielle.

Résultat local : 31 tests ciblés réussis, dont 11 régressions d'import,
contrôle documentaire et `git diff --check` réussis. Le dry-run sur le fichier
local sélectionne 10 paramètres et signale 8 noms absents, sans afficher la clé
multiligne et sans appel AWS. La CI distante reste à exécuter après publication.

La clé affichée avant correction doit être considérée comme exposée : la
révoquer et la remplacer auprès du fournisseur, puis actualiser ses consommateurs
autorisés. Le correctif ne constitue ni une rotation ni une validation en production.
Ne pas republier de sortie non masquée. En cas de défaut du nouvel importeur,
suspendre les imports ; ne pas revenir au journal de diagnostics divulguant les valeurs.

## INFRA-2026-12-08-001 — Backend avant admin : suspension des arbitrages Didit

### Contexte et périmètre

8 décembre 2026, Africa/Kinshasa. Le mainteneur demande le déploiement complet
du backend et l'activation du worker existant, sans déployer l'admin maintenant.
Cette entrée décrit la préparation ; elle ne certifie aucun déploiement AWS.

### Modifications et risques

- `DIDIT_ADMIN_REVIEW_ENABLED=false` par défaut côté API ; le worker reçoit
  uniquement cette référence SSM ou sa valeur, alignée sur l'API par le pipeline.
  Une ancienne valeur activée dans le modèle worker ne peut pas contourner la pause.
- Les décisions et reprises manuelles retournent un 503 explicite. Le job ne
  réclame aucune intention pendant la pause. Les dossiers restent consultables,
  les intentions conservées et le KYC automatique/webhook inchangé.
- Aucun nouveau port, secret, service ou droit fournisseur. Aucun envoi SMS,
  archivage ou changement de dimensionnement n'est activé par ce verrou.
- Le pipeline transmet aussi au worker la référence SSM Google Maps existante
  de l'API : le modèle ECS ancien ne la contenait pas encore, alors que la file
  d'expiration routière en a besoin. Aucune copie de valeur ni de secret JWT/paiement.
- Les workflows production et staging exportent `KYC_REVIEW_TEST_POSTGRES_BIN`
  vers leur PostgreSQL jetable ; le contrôle CI interdit d'omettre cette suite.

### Déploiement, contrôle et retour arrière

1. Conserver le worker à zéro et la bascule API BullMQ désactivée pendant la
   validation CI et les migrations. Le pipeline épingle la nouvelle image des deux services.
2. Vérifier la configuration et les tâches métier en attente avant de démarrer
   un worker avec cette image ; conserver les choix existants d'envoi et d'archivage.
3. Vérifier santé, journaux, files et métriques avant la bascule des crons API.
   Répercuter le nombre de workers et la bascule dans les variables Terraform opérateur.
4. Garder l'arbitrage à `false` jusqu'à déploiement et recette de l'admin compatible.
   L'activation ultérieure exige la même valeur sur API et worker, puis redéploiement.
5. En retour arrière, désactiver l'arbitrage sur les deux services et conserver
   tables/audit. Ne pas réactiver un ancien arbitrage local non synchronisé.

Contrôles requis : tests de refus sans effet de bord, lecture toujours disponible,
tests du pipeline de transmission du verrou, KYC automatique, compilation,
audit des dépendances et CI complète. Examiner un nouveau plan privé avant tout apply.

## INFRA-2026-12-07-001 — Surveillance des arbitrages KYC Didit

### Métadonnées, état avant et objectif

7 décembre 2026, Africa/Kinshasa ; Codex à la demande du mainteneur.
Préparation locale, observabilité et données ; **aucun apply ni déploiement AWS**.
L'arbitrage admin ne synchronisait pas sa décision avec Didit. Le nouveau module
enregistre une intention durable, confirme la décision distante et permet la
reprise ; le catalogue passe de cinq à six files.

### Modifications et impacts

- `background-jobs-monitoring.tf` ajoute `kyc-review-sync-v1` aux alarmes
  `FailedJobs` et `OldestWaitingSeconds` ; seuils existants inchangés.
- Deux alarmes CloudWatch supplémentaires si le worker est activé ; pas de nouveau
  Redis, service ECS, port réseau ou changement de capacité.
- Pas de nouvelle variable ou permission IAM AWS. La clé Didit déjà référencée
  dans SSM doit autoriser `read:sessions` et `write:sessions` côté fournisseur.
- Migration additive `1780000156000` : intentions, leases et audit. Verrous bornés
  à 5 secondes ; aucun dossier historique n'est approuvé ou refusé par la migration.
  Les notifications KYC du worker utilisent l'outbox SQL transactionnelle existante.

### Déploiement, validation et surveillance

1. Vérifier sauvegardes, droits de la clé Didit et présence du secret côté API/worker.
2. Examiner un plan avec les variables opérateur habituelles ; deux alarmes attendues,
   aucun redimensionnement. Ne publier aucun plan ou secret.
3. Après approbation, appliquer la migration, déployer API/worker de même version et admin.
4. Vérifier une décision expressément autorisée, sa trace dans Didit et Zwanga,
   ainsi que la notification ; surveiller échecs/retard et états `blocked` du journal.

Tests ciblés applicatifs et SQL isolés effectués localement ; pas de décision réelle
ni de validation AWS revendiquée. Le plan Terraform live reste à examiner avant apply.
En retour arrière, conserver les tables et toutes les décisions ; ne pas revenir
à un ancien client permettant une validation locale seule. Une écriture distante
incertaine exige une réconciliation, jamais une décision opposée automatique.

## INFRA-2026-12-06-001 — Expiration contrôlée des trajets courts en cours

### Métadonnées et objectif

- Date : 6 décembre 2026, Africa/Kinshasa ; opérateur : Codex à la demande du mainteneur.
- Environnement : préparation locale uniquement ; type : application, données, observabilité, référence SSM.
- Statut : préparé, aucun `terraform apply` ni déploiement AWS réalisé.
- Demande : expirer les trajets en cours de moins de 30 km routiers, plus de 24 h après le départ prévu, sans dépose ni paiement.

### État avant et justification

Le catalogue comporte quatre files. Les trajets en cours ne sont pas concernés
par le cron historique d'expiration des départs non commencés. La distance
routière doit être vérifiée, pas déduite des coordonnées à vol d'oiseau.

### Modifications

- `background-jobs-monitoring.tf` : alarmes de retard et d'échec pour `ongoing-trip-expiry-v1`.
- `background-jobs.tf` : autoriser uniquement la référence SSM existante `GOOGLE_MAPS_API_KEY` dans les secrets du worker.
- Application : service/repository isolés, bail SQL, outbox transactionnelle,
  contrôle toutes les cinq minutes, vingt candidats par passage, Google hors transaction.
- Migration additive `1780000155000` : statut `expired`, audit, index partiel et
  garde-fous contre les écritures GPS périmées. Pas de migration de données historiques vers un état final.

### Impacts et déploiement

Pas de changement de capacité ECS/RDS/Redis, de port entrant ou de secret JWT/paiement.
Les permissions de lecture SSM existantes suivent la liste des références worker.
Les coûts supplémentaires concernent les appels Directions et deux alarmes CloudWatch.
La création d'index et de triggers nécessite des verrous courts : prévoir la
fenêtre de migration et vérifier les verrous sur une base représentative.

1. Vérifier les sauvegardes et la compatibilité mobile/admin avec le statut `expired`.
2. Examiner le plan Terraform avec les variables opérateur habituelles, sans publier le plan ni ses secrets.
3. Appliquer uniquement après approbation ; exécuter les migrations avant le code consommateur.
4. Déployer API et worker de la même image/version, avec la référence Google présente.
5. Observer le journal `ongoing_trip_expiry_sweep`, les compteurs d'échec et les premières expirations.

### Validation et retour arrière

Tests unitaires, PostgreSQL/PostGIS isolé, composition worker et contrôles infra
prévus localement ; aucune validation AWS ou interface native revendiquée.
Les montants, déposes et paiements ne sont pas modifiés par le job. Ne pas réouvrir
automatiquement les expirations lors d'un retour arrière. Conserver la migration
additive si elle a été utilisée ; son `down` refuse d'effacer l'audit.
Arrêter le worker seul ne suffit pas à désactiver le secours cron : un retour
applicatif doit traiter les API et workers ensemble, sans simplement changer `BULLMQ_ENABLED`.

## INFRA-2026-12-03-001 — Files BullMQ, livraison du worker et signal d'alarme ALB

### Métadonnées

| Champ | Valeur |
| --- | --- |
| Date et heure | 2026-12-03 18:49, Africa/Kinshasa |
| Auteur / opérateur | Codex, à la demande du mainteneur |
| Environnement | code local / CI ; aucun environnement AWS modifié pendant cette intervention |
| Statut | documentation et contrôles locaux partiels validés ; application AWS non vérifiée |
| Type | Terraform, CI/CD, observabilité |
| Référence | commit `522d191` et échec du contrôle `check-infra-documentation.sh` |

### Contexte et objectif

La vérification CI a signalé des changements d'infrastructure sans entrée de changelog dans la plage comparée. Cette entrée complète l'historique du 27 novembre : le catalogue applicatif contient maintenant quatre files BullMQ — `sms-marketing-v1`, `kyc-evidence-v1`, `profile-name-review-v1` et `app-updates-v1` — et l'infrastructure, son monitoring et le pipeline doivent rester cohérents avec ce catalogue.

### État avant la modification

Le worker et son infrastructure restent optionnels. Les cron API historiques sont le chemin de secours lorsque BullMQ n'est pas activé. Le changelog décrivait deux files ; il ne consignait pas explicitement l'alarme de latence ALB en absence de données ni la propagation contrôlée de `APP_UPDATES_ENABLED` vers une ancienne définition de tâche worker.

### Cause racine ou justification

Le changement de file d'annonces de mise à jour étend le catalogue BullMQ sans ajouter un nouveau worker ni déplacer les annonces elles-mêmes dans Redis : Redis sert au réveil des traitements, tandis que les états durables restent en PostgreSQL. Sans synchroniser le flag déjà présent côté API, le worker pouvait traiter différemment les annonces. Les alarmes doivent aussi couvrir chaque file connue. Enfin, `TargetResponseTime` n'émet pas nécessairement de métrique hors trafic ; les données manquantes ne doivent pas transformer artificiellement l'état mémorisé de l'alarme.

### Modifications réalisées

#### Code et configuration

| Fichier | Modification | Raison |
| --- | --- | --- |
| `infra-aws/background-jobs.tf` | Autorise `APP_UPDATES_ENABLED` dans la liste contrôlée des paramètres du worker ; le provisionnement BullMQ demeure opt-in et le nombre de workers reste piloté séparément. | Le worker utilise le même réglage d'annonces que l'API sans copier tout son environnement ni ses secrets. |
| `infra-aws/background-jobs-monitoring.tf` | Définit les alarmes d'attente et d'échec pour les quatre files, plus heartbeat worker et mémoire des deux nœuds Redis dédiés. | Détecter le retard et les échecs par file sans confondre santé du worker et charge métier. |
| `infra-aws/scripts/deploy-jobs.cjs` | Lors de l'enregistrement de la tâche worker, copie uniquement le paramètre `APP_UPDATES_ENABLED` (ou `false` par défaut), épingle l'image commune par digest et vérifie le déploiement ECS ; refuse une configuration ambiguë et ne change pas le nombre désiré. | Éviter la dérive de configuration et ne pas basculer l'API vers un worker absent ou non prêt. |
| `.github/workflows/deploy.yml` | Ajoute les tests d'architecture, le test d'infrastructure du worker et les tests BullMQ avec Redis jetable ; déploie/vérifie le worker avant la révision API. | Faire échouer la livraison si les contrats de modules, files, ou l'ordre de bascule régressent. |
| `.github/workflows/deploy-staging.yml` | Ajoute le contrôle d'architecture avant déploiement staging. | Appliquer le même garde-fou architectural au staging. |
| `infra-aws/monitoring.tf` | L'alarme ALB `alb-high-latency` ignore les périodes sans mesure au lieu de changer d'état sur données absentes. | Conserver le dernier état de latence jusqu'à de nouvelles mesures ; ce n'est pas un contrôle de disponibilité. |
| `infra-aws/README.md` | Décrit le caractère optionnel du worker couvrant maintenant quatre usages et l'interprétation de l'alarme de latence sans trafic. | Aligner les consignes opérateur avec la configuration effective. |
| `docs/operations/background-jobs.md` | Ajoute la quatrième file et son cron de secours, précise la synchronisation du flag d'annonces et corrige les comptes de files/cron. | Éviter qu'un guide d'exploitation reste sur l'ancien périmètre à trois files. |

#### Ressources AWS

| Ressource | Action | État final attendu |
| --- | --- | --- |
| ECS service et task definition `jobs` | Mise à jour par le workflow seulement si le service existe ; déploiement de l'image API épinglée, nombre désiré inchangé. | Même digest que l'API ; si BullMQ est activé, worker actif et déploiement vérifié avant l'API. |
| Alarmes CloudWatch BullMQ | Définition Terraform conditionnelle. | Heartbeat, attente/échecs pour quatre files et mémoire des nœuds Redis si l'infrastructure optionnelle est activée. |
| Alarme CloudWatch ALB haute latence | Mise à jour Terraform. | Les intervalles sans données conservent le dernier état évalué. |

Cette modification documentaire/code ne prouve pas qu'un `terraform apply` ou un déploiement AWS a eu lieu. L'état AWS réel est à confirmer séparément.

#### Variables et paramètres

Aucune nouvelle variable d'environnement, valeur secrète ou migration SQL n'est introduite par cette extension. `APP_UPDATES_ENABLED` est un réglage existant ; le worker reçoit uniquement sa valeur ou sa référence SSM déjà utilisée par l'API. L'infrastructure BullMQ reste désactivée par défaut (`enable_background_jobs_infra = false`, `enable_background_jobs = false`, `background_jobs_desired_count = 0`).

### Impacts

#### Disponibilité

Sans bascule BullMQ, les cron API existants restent le chemin actif. Si BullMQ est activé, le pipeline bloque si le service worker requis est absent ou sans tâche désirée. L'API n'est pas déployée avant la vérification du worker. L'alarme de latence peut conserver `ALARM` sans trafic ; les alarmes 5xx et cibles non saines restent les signaux distincts de disponibilité.

#### Sécurité et IAM

Le script ne copie pas les secrets JWT, paiement ou OTP : seul le flag d'annonces est propagé. Aucun droit IAM additionnel n'est introduit par ce changement de synchronisation.

#### Données et migrations

Aucune migration ni modification de données. PostgreSQL conserve les états métier et intentions durables ; BullMQ/Redis déclenche les traitements.

#### Coûts

Aucune ressource AWS n'a été créée ou redimensionnée par la présente intervention. Si l'infrastructure BullMQ existante est activée, l'alarme ajoutée pour `app-updates-v1` augmente le nombre d'alarmes CloudWatch ; vérifier le coût courant dans le plan avant application. Aucun nouveau worker ni nœud Redis n'est demandé ici.

### Procédure de déploiement

1. Exécuter les tests d'architecture, BullMQ/Redis et d'infrastructure CI.
2. Si le provisionnement BullMQ est demandé, produire un nouveau plan Terraform avec le fichier opérateur privé et vérifier son périmètre, le coût et les valeurs `enable_background_jobs_infra`, `background_jobs_desired_count` et `enable_background_jobs`.
3. Ne pas activer `BULLMQ_ENABLED` avant qu'un worker correspondant soit provisionné et vérifié ; utiliser le workflow de livraison, qui déploie le worker avant l'API.
4. Aucun `terraform apply` ni déploiement AWS n'a été exécuté dans le cadre de cette entrée.

### Validation réalisée

| Contrôle | Résultat attendu | Résultat obtenu |
| --- | --- | --- |
| `node --test test/background-jobs-infra.test.cjs` | Contrats Terraform/monitoring/déploiement cohérents | Réussi : 9/9. |
| `npm run test:architecture` | Règles de frontières de modules satisfaites | Réussi : 18/18. |
| `npm run test -- --runInBand` | Suite Jest complète sans régression | 5 133 tests réussis, 1 544 ignorés ; un ancien test d'arrivée a échoué car il appelait encore la façade `BookingsService` après extraction de la notification. Test corrigé, puis fichier ciblé relancé : 3/3 réussis. La suite complète n'a pas été relancée après cette correction. |
| `node test/run-background-jobs-redis.cjs` | Tests BullMQ sur Redis jetable réussis | Non exécuté : le runner Windows exige WSL Ubuntu, refusé par le système (`WSL/E_ACCESSDENIED`) avant les assertions. |
| `bash infra-aws/scripts/check-infra-documentation.sh e750723^ WORKTREE` | Changements d'infrastructure documentés | Réussi : 13 fichiers d'infrastructure couverts. |
| `git diff --check` | Aucun espace/format de patch invalide | Réussi. |

### Surveillance post-déploiement

Après une activation autorisée, surveiller le heartbeat worker, l'âge des tâches en attente, les échecs par file, la mémoire Redis, les alarmes ALB de latence, les 5xx et les cibles non saines. L'absence de trafic ne valide pas la disponibilité de l'API.

### Retour arrière

Si BullMQ n'est pas activé, conserver les cron API historiques. En cas de retour après activation, désactiver la bascule BullMQ par une livraison coordonnée et vérifier le traitement par le chemin historique avant de réduire/supprimer le worker ou Redis ; ne pas supprimer un broker contenant des travaux en attente. L'alarme de latence peut revenir à son comportement précédent uniquement par un changement Terraform relu et documenté.

### Résultat final et éléments restant à faire

L'écart documentaire est corrigé et le contrôle de changelog passe pour le candidat local. Un test obsolète de notification d'arrivée a été réaligné sur `RideProgressNotificationsService`. Les suites ciblées passent ; le test Redis reste à relancer sur un hôte où WSL est autorisé, et la suite Jest complète n'a pas été rerun après la correction ciblée. Aucun état de production, déploiement ou coût AWS actuel n'est revendiqué par cette entrée.

## INFRA-2026-11-27-001 — BullMQ SMS/KYC et worker isolé (préparation)

- Local uniquement, aucun apply/déploiement/SMS réel. Configuration désactivée par défaut ; profil de préparation à zéro worker.
- Deux files BullMQ pour relever les files métier PostgreSQL existantes : campagnes SMS et archivage/purge KYC. Aucun déplacement GPS, alertes de trajet, OTP ou finance. Pas de migration SQL supplémentaire.
- Infra opt-in : Valkey dédié `noeviction`, deux micro Multi-AZ/TLS/KMS/snapshots ; Fargate 0,25 vCPU/1 Gio sans ALB, pool SQL 3, IAM S3 preuves privé, secrets filtrés, règles SG dédiées, logs/heartbeat/attente/erreurs/mémoire vers SNS.
- CI : même digest worker/API après migrations, refus de bascule sans worker actif et déploiement worker vérifié avant API. Permissions CI limitées au service/famille jobs et au seul flag SSM/KMS. Tests Redis jetable obligatoires.
- Coût indicatif sur tarifs archivés du 10/11 : environ +35,12 USD/mois avec un worker, modèle total 198,71 USD hors taxes et variables. Le plafond 175 USD demande une nouvelle décision ; capacité 750/1 000 non certifiée.
- Recette et ordre de bascule/rollback, limites des métriques, staging non basculé : `../../docs/operations/background-jobs.md`. Une coupure Redis retarde les traitements mais ne supprime pas les intentions SQL ; reprise SQL et réconciliation des schedulers. Ne pas relancer les SMS incertains.

## INFRA-2026-11-26-002 — Préparation du comparatif de capacité

- Statut : local uniquement, aucune modification Terraform de production, aucun apply ni lancement AWS.
- La proposition isolée `profiles/journey-load-lab.proposal.json` décrit le comparatif de deux API à 0,5 vCPU / 1 Gio puis 1 vCPU / 2 Gio, avec charge et garde-fous identiques. Le runner local applique ces tailles aux conteneurs et vérifie les prérequis avant démarrage.
- Le générateur sur machine séparée, le service worker et la comparaison RDS restent explicitement non implémentés/non provisionnés ; machines, raccordement sécurisé et coût restent à valider. Aucun seuil 750/1 000 déduit de cette préparation.
- Rapports : empreinte des sources et comparaison en lecture seule des essais complets compatibles ; les rapports historiques incomplets ne peuvent pas certifier la nouvelle configuration. Procédure : `docs/operations/journey-load-testing.md` à la racine du dépôt.
- Validation : 41 tests ciblés du banc réussis ; précontrôle réel bloquant avec environ 0,21 Gio libres et Docker/WSL indisponibles. Aucun test de charge lancé ; préparation seulement à la demande de l'opérateur.

## INFRA-2026-11-26-001 — Préparation de réponse à la fuite de secrets Terraform

- Statut : P0 toujours ouvert ; contrôles et procédure locaux uniquement. Métadonnées AWS lues sans valeurs : quatre paramètres SSM en version 1 du 14 août et dernière modification AUTH Redis du 14 août. Aucune rotation, aucun apply, aucun redéploiement ni force-push effectué.
- Prévention : action Gitleaks 8.30.1 épinglée par sommes SHA-256, historique complet et masquage total, sans rapport uploadé ni baseline d'exemption. Contrôle distinct des chemins de plans/state/env/variables privés, y compris supprimés dans HEAD. Scan dédié push/PR/manuel/hebdomadaire et garde avant credentials AWS dans les workflows de livraison/migration. Le contrôle reste bloquant sur l'historique contaminé.
- Redis : ajout de `redis_auth_token_update_strategy` (ROTATE par défaut, SET permis, DELETE refusé) et `redis_apply_immediately` (false par défaut). Aucun secret régénéré par défaut, aucune modification de capacité. Le changement immédiat concerne aussi les autres changements Redis en attente, à relire avant intervention.
- Exploitation : procédure dans `secret-incident-response.md`, rotation des quatre générateurs avec un plan privé revu, bascule de tous les consommateurs puis phase SET sans remplacement du jeton pour révoquer l'ancien. RDS/JWT, maintenance et connexion obligatoire traités séparément de la purge GitHub. Les 36 occurrences signalées doivent faire l'objet d'un inventaire de secrets distincts et de leurs consommateurs.
- Coût/disponibilité : aucun impact AWS pendant cette préparation ; la future rotation impose une fenêtre coordonnée. Aucun changement de version PostgreSQL inclus. Ne jamais restaurer les secrets compromis pour revenir en arrière.
- Validation : 8 tests Node de politique CI/chemins et 22 tests Jest de session réussis, format et validation Terraform réussis, sonde synthétique Gitleaks réussie. Répétition sur miroir GitHub neuf : 183 références conservées, 441/454 commits réécrits, arbres identiques hors plan, 10 détections textuelles restantes à trier. Aucun push ni succès de rotation/purge de production déduit des tests locaux.

## INFRA-2026-11-25-001 — Préparation locale des paramètres d'annonces Store

- Date / opérateur : 25 novembre 2026, Africa/Kinshasa ; Codex à la demande du mainteneur. Statut : exemple local complété, aucune activation ni intervention AWS.
- Constat : l'exemple `store-management.env.example` préparait les imports mais omettait les deux paramètres distincts des annonces. Un Store accessible dans l'administration ne signifie pas que les annonces automatiques sont activées.
- Correction : ajout de `APP_UPDATES_ENABLED=false` et `APP_UPDATES_FROM_STORES_ENABLED=false` à cet exemple, avec avertissement sur les annonces déjà actives. Aucun secret ajouté et aucun fichier `.env` effectif ou opérateur modifié.
- Disponibilité / coût : aucune ressource créée, redimensionnée, redémarrée ou déployée ; aucune migration, requête fournisseur ou notification réelle. RDS, Redis, autoscaling et paramètres d'envoi conservent leur état.
- Activation ultérieure : vérifier les migrations et le catalogue sous annonces désactivées, les intégrations et annonces des deux plateformes, puis les destinataires avant autorisation des envois. L'import Google requiert une identité dédiée aux éditions temporaires ; aucune édition n'est publiée par l'importeur. Les nouveaux paramètres doivent être référencés par une nouvelle définition ECS. Terraform prépare la révision et le pipeline la déploie après migrations : un simple redémarrage d'une révision ne les référençant pas ne suffit pas. Examiner le plan complet avec les variables opérateur privées ; ne pas appliquer de réduction de capacité parasite.
- Repli futur : désactiver les annonces et déployer la configuration correspondante ; l'effet n'est pas immédiat sur les tâches encore anciennes et les messages déjà envoyés ne peuvent pas être rappelés. Désactiver seulement `APP_UPDATES_FROM_STORES_ENABLED` ne retire pas les annonces existantes.
- Validation : valeurs d'exemple maintenues à `false` ; contrôles ciblés locaux consignés dans le journal applicatif. Aucun `terraform plan/apply`, test de livraison réelle ni certification de production dans cette intervention.

## INFRA-2026-11-21-001 — Destinataire obligatoire pour les alertes de production

- Statut : abonnement email SNS créé en production le 21 novembre, confirmé par le destinataire et réconcilié dans Terraform. Aucun changement de capacité, migration RDS ou redémarrage ECS ; les correctifs backend restent locaux.
- Constat : le contrôle du 21 novembre retrouve zéro abonnement au topic d'alertes, bien que les 20 alarmes soient `OK`. L'état d'une alarme ne garantit pas sa livraison.
- Correction : le topic SNS exige désormais au moins un destinataire configuré en production, indépendamment du budget mensuel. `operators.tfvars` reste privé ; aucun destinataire ni secret ajouté aux fichiers versionnés.
- Garde-fou : `test/load/production-readonly.cjs` lit les abonnements du topic exact et refuse le trafic si aucun abonnement email n'est confirmé. Les adresses ne sont ni récupérées ni conservées dans les rapports. Le contrôle s'applique au départ, pendant la sonde et à la fin ; aucun seuil existant n'est relâché.
- Validation : tests Node de dimensionnement et de sécurité de la sonde réussis (21 tests), `terraform validate` réussi. Le précontrôle AWS actualisé a refusé le trafic avec `No confirmed operational email alert subscription`, zéro requête HTTP.
- Plan autorisé : compte AWS Windows/WSL, clé de backend et 187 adresses de state vérifiés ; `alerts-production-20261121.tfplan` ne prévoyait que **1 création d'abonnement SNS, 0 modification et 0 suppression**. Ce plan est désormais obsolète après la réconciliation : ne pas le réappliquer ni le publier.
- Application et récupération : la commande a dépassé son délai après la création effective de l'abonnement, avant l'enregistrement final du state. Après constat de l'absence de processus Terraform, seul son verrou identifié a été libéré. L'ancien abonnement était absent d'AWS mais encore référencé dans le state. Après sauvegarde locale privée vérifiée, seule cette référence obsolète a été retirée et l'abonnement confirmé existant a été importé, sans nouvelle création ni suppression de ressource AWS.
- Vérification du state : numéro de série 49 vers 51, abonnement SNS avec `pending_confirmation=false`, autres instances de ressources gérées identiques à la sauvegarde et aucun verrou résiduel. L'import a ajouté deux entrées ECS Exec vides (zéro instance), pas de rôle ni de politique AWS. Plans, sauvegarde et variables opérateur restent ignorés par Git.
- Précontrôle après confirmation : `preflight_passed` le 21 novembre à 17 h 29 (Kinshasa), **20 alarmes OK, 1 abonnement email confirmé, zéro requête HTTP et zéro sonde**. Rapport privé : `tmp/production-load-results/2026-11-21T16-29-25-194Z/report.json`. La réception d'une alerte opérationnelle reste à vérifier par une notification de contrôle distincte, après autorisation ; la confirmation seule ne valide pas toute la chaîne.
- Protection à prévoir séparément : le bucket du state ne retourne pas de versioning activé. Une sauvegarde locale privée a été conservée pour cette réconciliation ; aucune modification du bucket n'a été effectuée.
- Repli : ne pas retirer le destinataire ni désactiver le garde-fou pour lancer un test. Corriger la configuration d'alertes sans toucher aux alarmes, au chiffrement ou à la capacité.

## INFRA-2026-11-19-004 — Préparation du déploiement et garde-fous du test de charge

- Résultat final : compilation NestJS réussie, 35 tests Node, 27 tests unitaires Jest et 57 tests PostgreSQL ciblés réussis après relances locales ; `terraform validate`, ESLint ciblé et contrôle documentaire réussis. Le profilage synthétique de 5 000 trajets conserve les résultats et passe de 92,262 ms à 3,243 ms SQL ; aucune certification de capacité production.
- Plan connecté : 187 adresses de state vérifiées, 1 création d'abonnement email SNS, 0 modification et 0 suppression ; aucun changement de capacité ou IAM/KMS. La lecture SNS confirme l'absence d'abonnement sur le topic d'alertes. Création et confirmation du destinataire restent à autoriser ; aucun apply exécuté. Le fichier de plan reste ignoré localement.
- Supervision finale : root revenu à `OK` à 20 h 34 min 41 s sans intervention ; précontrôle de 20 h 39 réussi, 20 alarmes `OK`, zéro requête HTTP. Rapport local ignoré `tmp/production-load-results/2026-11-19T19-39-02-174Z/report.json`. Refaire ce contrôle avant toute sonde autorisée ; la réception email n'est pas validée.
- Date / opérateur : 19 novembre 2026, Africa/Kinshasa ; Codex à la demande du mainteneur. Correctifs locaux et lectures AWS uniquement, aucun déploiement, apply, migration RDS ou trafic de charge.
- Constat AWS : révision API `:44`, 2/2 tâches ARM64 512/1024 et deux cibles saines ; autoscaling 2–3 non suspendu ; PostgreSQL 18.3 `db.t4g.small`, Single-AZ, sauvegardes 7 jours ; deux Valkey `cache.t4g.micro`, Multi-AZ et failover activés. Aucun changement RDS/Redis en attente. Le commit local examiné est `a8a8336` avant ces correctifs.
- Cause / corrections : les tests GPS/outbox et agrégats/pagination conditionnés par `PERFORMANCE_TEST_POSTGRES_BIN` étaient ignorés dans les pipelines. Production et staging activent maintenant ce groupe et fixent `TZ=UTC`. Les tests de politique CI imposent ces réglages. Les tests de garde-fous de la sonde et de cohérence du backend Terraform sont aussi exécutés avant publication.
- State : `backend.hcl.example` utilisait une autre clé que `backend.tf` et le backend local initialisé. Il désigne maintenant `zwanga/ecs-fargate/eu-central-1/terraform.tfstate`, dont l'objet S3 a été vérifié par métadonnées uniquement. Aucun state déplacé, téléchargé ou modifié. Le README distingue initialisation neuve et pile existante ; les variables opérateur restent locales et ignorées par Git.
- Sonde : les métriques CPU/mémoire/évictions des deux nœuds Redis sont contrôlées, indépendamment du rôle primaire. Les métriques partielles/malformées et alarmes absentes/inconnues provoquent un refus. Un contrôle final indisponible ou dégradé ne peut plus donner un résultat `completed`. Les limites de débit, destinataires, endpoints et seuils d'arrêt ne sont pas assouplis.
- Contrôle AWS de 20 h 09 à 20 h 10 : `--preflight` refusé, **zéro requête HTTP**, sur l'alarme root active depuis 18 h 11 (point de 5 événements vers 18 h 06). L'alarme des appels non autorisés/KMS est `OK`. Aucune alarme acquittée ou désactivée. Rapport local ignoré : `tmp/production-load-results/2026-11-19T19-09-32-642Z/report.json`.
- Coût / disponibilité : aucun redimensionnement ni nouveau service. Temps CI et lectures habituelles de supervision uniquement ; le budget 175 USD n'est pas un plafond garanti. Cette vérification ne qualifie pas 1 000 trajets simultanés.
- Complément : l'opérateur confirme la déconnexion volontaire du compte root. La migration technique `1780000135000` reçoit des timeouts locaux 3 s / 30 s pour ne pas attendre un verrou indéfiniment ; son schéma et ses protections de rollback sont inchangés. L'initialisation des seuls clusters PostgreSQL jetables utilise `--no-sync`, sans désactiver `fsync` pendant les tests ni modifier une base existante.
- Déploiement : appliquer les migrations via le workflow avant le binaire, avec le mode TypeORM `each` conservé pour l'index concurrent. Garder les produits Pro fermés tant que leur recette complète n'est pas terminée. Ne pas reprendre un ancien plan Terraform ; les correctifs de cette entrée ne nécessitent pas de changement de capacité AWS.
- Validation / limites / repli : voir [la revue de déploiement](../../docs/operations/deployment-readiness-2026-11-19.md). Aucun rollback de schéma destructif. Le retour à un ancien binaire est interdit si des contrats Pro/réserves de gains sont actifs sans prise en charge équivalente. Reprendre la sonde uniquement après clarification de l'alarme, précontrôle vert et autorisation explicite.

## INFRA-2026-11-19-003 — Tests transactionnels Zwanga Pro dans la CI

- Date / opérateur : 19 novembre 2026, Africa/Kinshasa ; Codex à la demande du mainteneur. Statut : modifications locales, aucun workflow distant ni déploiement lancé.
- Contexte : le module de crédit Zwanga Pro étend les crédits existants, les revenus disponibles et leurs réserves. Les suites PostgreSQL opt-in doivent être réellement exécutées avant publication de l'image.
- Configuration : `deploy.yml` et `deploy-staging.yml` exportent désormais `ASSET_TEST_POSTGRES_BIN` et `PRO_CREDIT_TEST_POSTGRES_BIN` vers les binaires PostgreSQL 16 déjà installés sur leurs runners. Le test `test/ci-integration-policy.test.cjs` exige ces deux exports. Aucun nouveau job, secret GitHub ou droit IAM.
- Ressources / disponibilité / coût : aucune ressource AWS créée ou redimensionnée, aucun changement de capacité. Les suites ajoutent du temps de runner CI ; elles utilisent des bases jetables sur loopback, pas RDS ni des paiements réels.
- Données : les trois nouvelles migrations métier `1780000137000`, `1780000138000`, `1780000139000` sont testées localement, pas appliquées à une base existante. Pour un futur déploiement, elles doivent précéder le backend qui lit les nouvelles colonnes de réserve des gains.
- Validation locale : les deux tests de politique CI passent ; les résultats des suites métier et leurs limites figurent dans `docs/zwanga-pro-integration.md`. Une exécution GitHub Actions n'est pas revendiquée.
- Déploiement / surveillance : après revue et recette, conserver les étapes existantes de tests et de migration avant ECS. Contrôler les suites activées, le résultat des migrations, la file Pro et les rapprochements. Les produits Pro restent désactivés par défaut ; leur ouverture nécessite une validation distincte.
- Repli : ne pas désactiver les tests pour contourner une régression financière. Avant ouverture des offres seulement, un repli applicatif doit vérifier l'absence de contrats/travaux Pro. Après ouverture, ne pas déployer une version ignorant les réserves Pro ; fermer les offres, conserver le traitement et corriger en avant. Aucun rollback destructif du ledger.

## INFRA-2026-11-19-002 — Dimensionnement de production chargé automatiquement

- Date / opérateur : 19 novembre 2026, Africa/Kinshasa ; Codex à la demande du mainteneur. Statut : local uniquement, aucun apply AWS.
- Cause : le plan présenté sans le profil de capacité revenait aux valeurs génériques et proposait neuf suppressions, dont autoscaling, budget et alarmes du second nœud Redis, ainsi que la réduction RDS et Redis. Ce plan ne doit pas être appliqué.
- Modification : `production.auto.tfvars` contient désormais toutes les valeurs non sensibles du dimensionnement retenu : API ARM64 0,5 vCPU / 1 Gio, minimum 2 / maximum 3 tâches, RDS small Single-AZ, deux nœuds Valkey micro avec bascule automatique et Multi-AZ, health check `/health`, échantillonnage X-Ray 1 %, budget 175 USD. Les valeurs génériques de `variables.tf` ne sont pas modifiées pour les autres usages.
- Cohérence : test de parité avec `profiles/capacity-175.tfvars.json`, exécuté en CI production et staging. Le profil reste utilisable mais n'est plus nécessaire pour maintenir la capacité lors d'un plan dans la racine `infra-aws`. Les variables explicites peuvent toujours surcharger ces valeurs : examiner chaque plan.
- Confidentialité : `operators.tfvars` reste local et ignoré par Git ; il fournit notamment les destinataires d'alertes. En son absence, la précondition existante du budget refuse un plan sans destinataires au lieu de prévoir la suppression du budget. Aucun secret ou destinataire ajouté au fichier versionné.
- Déploiement : depuis `infra-aws`, avec le backend et le compte habituels vérifiés, exécuter `terraform plan -var-file=operators.tfvars -out=kms-production.tfplan`, puis `terraform show -no-color kms-production.tfplan`. Pour cette correction, seuls les deux changements de politiques IAM sont attendus : zéro ajout, deux modifications, zéro suppression, sans autre différence. Après approbation du contenu, appliquer exactement le fichier par `terraform apply kms-production.tfplan`, jamais un nouveau plan implicite. Ne pas publier le plan, qui peut contenir des secrets.
- Impacts : aucune migration ou modification des données, aucune capacité supplémentaire par rapport à celle décrite dans le plan de l'utilisateur. Le budget AWS est une alerte, pas un plafond garanti. Aucun changement d'environnement appliqué dans cette intervention.
- Validation : 16 tests de dimensionnement/parité, KMS et CI réussis ; `terraform fmt -check production.auto.tfvars iam-ecs.tf cloudtrail.tf`, `terraform validate -no-color` et le contrôle de documentation infrastructure réussis. Les tests locaux ne remplacent pas le plan connecté et la surveillance post-application des refus KMS et de la fraîcheur des journaux.
- Retour arrière : ne pas retirer ces valeurs automatiquement, ce qui réintroduirait le risque de réduction involontaire ; toute réduction doit être explicite, planifiée et approuvée. Ne pas supprimer les anciens fichiers de plan ou autres modifications locales de l'utilisateur sans son accord.

## INFRA-2026-11-19-001 — Permissions KMS des producteurs de journaux

- Date / opérateur : 19 novembre 2026, Africa/Kinshasa ; Codex à la demande du mainteneur.
- Statut : correctif local préparé pour la production ; aucune permission AWS modifiée, aucun déploiement, redémarrage ou test de charge exécuté dans cette intervention.
- Cause confirmée : refus `kms:GenerateDataKey` sur la clé d'observabilité pour `ECSTaskExecutionRole` et `CloudTrailLogsRole`. La politique de clé autorise le service CloudWatch Logs, mais les politiques IAM des rôles ne couvrent pas les appels KMS effectués en leur nom. Les livraisons réussies observées ne prouvent pas l'absence de pertes de logs.
- Configuration : `iam-ecs.tf` et `cloudtrail.tf` ajoutent `kms:GenerateDataKey` et `kms:Decrypt` aux deux politiques inline existantes, uniquement sur `aws_kms_key.observability.arn`, via `logs.${var.aws_region}.amazonaws.com` et avec le contexte exact des groupes autorisés. ECS : API, import et collecteur optionnel ; CloudTrail : groupe d'audit uniquement. Le suffixe IAM `:*` est retiré pour comparer l'ARN du groupe utilisé dans le contexte KMS.
- Invariants : clé applicative et accès SSM inchangés ; ni `kms:*`, ni changement de politique de clé, ni désactivation du chiffrement ou des alarmes. Pas de variable d'environnement, migration, donnée métier ou modification de capacité. `operators.tfvars` reste local et non publié.
- Tests : ajout de `test/observability-kms.test.cjs`, exécuté par les workflows de production et staging. Les contrôles statiques vérifient les actions, la clé, le passage par Logs, les contextes et le collecteur optionnel ; ils ne constituent pas une simulation IAM ni une preuve de livraison AWS. Validation locale : 13 tests réussis (5 KMS, 2 politique CI, 6 garde-fous de charge), `terraform fmt -check iam-ecs.tf cloudtrail.tf`, `terraform validate -no-color` et `git diff --check` réussis. Aucune validation de livraison en production revendiquée.
- Coûts / disponibilité : aucun composant supplémentaire ni redimensionnement. L'application des politiques ne nécessite pas de redéploiement ECS ; les opérations KMS et l'ingestion effective de logs restent facturables. Prévoir le délai de propagation IAM et les nouvelles tentatives des producteurs.
- Déploiement : vérifier le compte, la région et la clé du backend Terraform existant avant toute planification (ne pas réinitialiser un backend dont l'état paraît vide). Générer et examiner un nouveau plan avec le fichier opérateur local ; ne pas réutiliser `capacity.tfplan` ou un ancien plan. Le périmètre attendu est la mise à jour des deux politiques inline ; arrêter si le plan propose des changements non liés, une création ou un remplacement. Appliquer seulement le plan approuvé après confirmation explicite de production.
- Surveillance : pendant au moins 15 minutes après propagation, vérifier l'absence de nouveaux refus KMS pour ces rôles, la fraîcheur de chaque flux ECS et les livraisons CloudTrail S3/CloudWatch. L'absence d'erreur seule ne suffit pas : attendre de nouvelles livraisons. Ne pas forcer l'alarme à OK ; reprendre le contrôle préalable de charge seulement après validation.
- Retour arrière : si le périmètre IAM est incorrect, réviser uniquement les deux déclarations ajoutées et examiner un nouveau plan ; ne pas restaurer des fichiers entiers contenant d'autres changements. Leur retrait réintroduit le refus initial. Ne pas supprimer de clé, de groupe de logs, de données ou de ressource.
- Reste à faire : plan de production revu et approuvé, application IAM, validation des livraisons puis reprise du contrôle préalable de charge.

## INFRA-2026-11-17-002 — Activation de la bascule automatique Valkey

- Date / opérateur : 17 novembre 2026 à partir de 02 h 37, Africa/Kinshasa ; Codex après accord explicite du mainteneur.
- Cible : groupe `zwanga-api-production-redis`, compte `046374119247`, région `eu-central-1`. Deux nœuds existants, primaire `-001` en `eu-central-1b`, réplique `-002` en `eu-central-1a` ; Multi-AZ déjà activé.
- État initial : groupe disponible, `AutomaticFailover=disabled`, seul changement différé `AutomaticFailoverStatus=enabled`. API HTTP 200 avec PostgreSQL et Redis `ok`.
- Action : `aws elasticache modify-replication-group --region eu-central-1 --replication-group-id zwanga-api-production-redis --automatic-failover-enabled --apply-immediately`. Le profil Terraform prévoit déjà cette valeur ; aucun changement de classe, nombre de nœuds, IAM, secret, donnée, RDS ou version applicative. Aucun `test-failover`, flush ou redémarrage volontaire.
- Statut / validation : terminé. Après passage par `modifying` / `enabling`, groupe `available`, `MultiAZ=enabled`, `AutomaticFailover=enabled`, `PendingModifiedValues={}`. Primaire et réplique inchangés, disponibles dans deux AZ distinctes. Contrôles `/health` avant et pendant intervention HTTP 200 avec db/redis `ok` ; disponibilité ponctuelle vérifiée, pas de test de panne ou de charge.
- Risque / coût : surveiller les reconnexions et la santé applicative pendant la modification ; aucun nœud supplémentaire demandé. La réplication multi-AZ et les deux nœuds étaient déjà provisionnés. Aucun engagement de capacité ou de reprise sans interruption.
- Contrôles finaux : `/health` HTTP 200 avec db/redis `ok` après activation ; ECS 2 tâches désirées / 2 actives / 0 en attente, révision `:42` inchangée, PRIMARY/COMPLETED. Aucune interruption observée dans les contrôles ponctuels ; ceci n'est pas une mesure continue ni une recette fonctionnelle des paiements/trajets.
- Retour arrière / suite : ne pas désactiver la protection ou supprimer la réplique automatiquement. En cas d'erreur, lire les événements et examiner les connexions avant toute nouvelle intervention ; test de panne réelle à planifier séparément avec autorisation. Ne pas réappliquer un ancien plan Terraform.

## INFRA-2026-11-17-001 — Application du redimensionnement RDS autorisé

- Date / opérateur : 17 novembre 2026 à partir de 02 h 18, Africa/Kinshasa ; Codex après confirmation explicite du mainteneur.
- Périmètre : instance `zwanga-api-production-postgres`, compte `046374119247`, région `eu-central-1`. Passage `db.t4g.micro` → `db.t4g.small` déjà demandé par le plan Terraform appliqué par le mainteneur. Ni modification Redis, ni déploiement applicatif, ni migration de schéma pendant cette intervention.
- État initial vérifié : RDS `available`, Single-AZ ; seul `DBInstanceClass=db.t4g.small` en attente. API : 2 tâches sur révision `:42`, PRIMARY/COMPLETED ; `/health` HTTP 200, db/redis `ok`.
- Sauvegarde : snapshot manuel `zwanga-prod-before-small-20261117-0118` demandé avant toute modification ; disponibilité requise avant lancement. Sauvegardes automatiques conservées 7 jours.
- Risque / coût : interruption temporaire de connexions pendant redimensionnement Single-AZ ; coût de la classe small et du snapshot manuel selon stockage facturable. Pas de désactivation de sauvegardes, TLS ou protections, ni élargissement IAM.
- Procédure : attendre le snapshot, revérifier les modifications différées, appliquer exclusivement le changement de classe prévu avec `modify-db-instance --apply-immediately`, puis contrôler classe effective, statut, événements RDS, santé API et révision ECS. Ne pas relancer l'ancien plan Terraform.
- Statut / validation : terminé. Snapshot confirmé `available` / 100 % avant commande ; dernière vérification RDS limitée au changement de classe attendu. RDS désormais `available`, `db.t4g.small`, Single-AZ, `PendingModifiedValues={}`. API finale `/health` HTTP 200 avec db/redis `ok`. ECS revenu à 2 tâches désirées / 2 actives / 0 en attente, même révision `:42`, PRIMARY/COMPLETED.
- Chronologie AWS (Kinshasa, UTC+1) : sauvegarde terminée 02:23:07 ; application de la classe 02:24:38 ; arrêt DB 02:25:56 ; redémarrage DB 02:27:55 ; changement de classe terminé 02:28:00. Environ 2 minutes entre arrêt et redémarrage DB, pas une mesure exhaustive de l'indisponibilité utilisateur. Contrôles API 503 observés à 02:26:26 et 02:27:30, puis HTTP 200 après reprise.
- Effet observé : ECS a automatiquement remplacé des tâches après les échecs ALB HTTP 503 pendant la coupure SQL ; aucun redémarrage manuel ou changement d'image effectué. Les événements RDS indiquent aussi à 02:29:05 « Performance Insights has been disabled » et « Monitoring Interval changed to 60 » ; la commande envoyée ne contenait que la classe et `--apply-immediately`, et aucun autre PendingModifiedValues n'était visible avant envoi.
- Limites / suite : contrôles de disponibilité réussis, pas de test de trajet ou paiement réel ni de qualification de charge 1 000 + 1 000. Vérifier séparément la bascule Valkey précédemment différée et la nouvelle livraison applicative. Le snapshot manuel est conservé ; sa rétention/suppression sera décidée séparément.
- Retour arrière : ne pas restaurer le snapshot ni réduire la classe automatiquement. En cas de panne persistante, examiner les événements et la connectivité ; restauration sous un autre identifiant uniquement après autorisation, avec prise en compte des écritures postérieures au snapshot. Aucun snapshot supprimé pendant cette intervention.

## INFRA-2026-11-16-002 — Autoscaling API borné et répartition AZ

- Date / opérateur : 16 novembre 2026, Africa/Kinshasa ; Codex à la demande du mainteneur.
- Statut / périmètre : préparation locale du profil de capacité ; aucune application AWS, migration ou modification SSM. Production actuelle non modifiée.
- Contexte / justification : accepter des pics API sans ajouter une troisième tâche permanente, tout en évitant que Terraform annule une augmentation automatique. Le budget de 175 USD reste un objectif, pas un plafond technique.
- Configuration : `profiles/capacity-175.tfvars.json` passe à 2–3 tâches ARM64 512/1024, CPU cible 60 %, mémoire 70 %, HTTP 1 000 requêtes/cible/minute, cooldowns montée 60 s / réduction 600 s et rééquilibrage AZ. RDS small reste Single-AZ ; deux Valkey micro avec bascule restent la cible.
- Fichiers : politique CPU, ownership de `desired_count`, rééquilibrage AZ et préconditions dans `ecs.tf` ; validations et variables dans `variables.tf` ; estimateurs `capacity-cost.cjs` et `capacity-workload.cjs`, leurs tests et procédure dans `docs/capacity-175-usd.md`.
- Ressources / IAM : après application autorisée, cible Application Auto Scaling et trois politiques target tracking, avec alarmes CloudWatch gérées par AWS. Aucun nouveau secret ou droit applicatif ; vérifier que l'opérateur dispose du droit d'enregistrer la cible et, si nécessaire, créer le service-linked role ECS Auto Scaling.
- Disponibilité / données : minimum deux API avec rééquilibrage AZ ; jusqu'à six tâches lors du rolling deployment. Pools inchangés ; budget théorique 72 connexions SQL avec pool 10, migration 2 et réserve 10, à vérifier contre la base réelle. Aucune migration métier. RDS Single-AZ reste un point de panne ; son changement micro → small demande une fenêtre de maintenance.
- Coût : estimation archivée du 10 novembre, 163,59 USD au socle ; 167,03 USD avec troisième tâche 4 h/jour ; 184,21 USD si troisième tâche permanente. Hors taxes, mêmes hypothèses/provisions ; ni garantie de coût ni qualification 1 000 + 1 000.
- Déploiement : utiliser le profil explicite avec les variables opérateur existantes, examiner un plan connecté puis demander approbation avant apply. Vérifier sauvegardes, paramètres/pools réels, droits, sous-réseaux, absence de remplacement destructif et notifications SNS. Les modifications de task definition passent toujours par le workflow de déploiement existant.
- Validation : `terraform validate` et format des deux fichiers Terraform réussis localement ; 12 tests de profil/coût/politiques et charge théorique réussis ; garde documentaire CI et `git diff --check` réussis. Aucun test de bascule ou autoscaling AWS effectué, aucune suite applicative exhaustive relancée pour ce changement d'infrastructure.
- Surveillance : CPU/mémoire, nombre désiré/réel, événements de scaling, erreurs ALB, latence de dispatch et reçus mobiles, attente SQL, réplication/évictions Valkey et coût hors crédits. Les WebSockets existants ne se redistribuent pas automatiquement.
- Retour arrière : après revue, garder l'autoscaling avec min=max=2 pour revenir au socle ; ne pas supprimer une réplique ni réduire RDS en urgence. Si l'autoscaling est désactivé, le compte courant reste inchangé : `ecs_desired_count` ne pilote plus un service existant, un update-service ciblé et autorisé est nécessaire. Conserver l'image en service et les sauvegardes.
- Restant : approbation du plan/coût, mise en service, contrôle de répartition et test mixte représentatif. Pas de certification de capacité à partir des seuls tests locaux.

## INFRA-2026-11-16-001 — Contrôles de livraison et état du palier de capacité

- Date / opérateur : 16 novembre 2026, Africa/Kinshasa ; Codex à la demande du mainteneur.
- Statut / environnement : correctifs locaux pour les pipelines staging et production ; aucune ressource AWS modifiée, aucun déploiement ni migration applicative de production.
- Contexte / cause : deux assertions SMS attendaient un ancien libellé ; la suite PostGIS `ZONES` n'était pas activée dans la CI. L'audit npm signalait aussi l'instrumentation HTTP OpenTelemetry avant 0.222.0 (GHSA-3v2p-hm54-8qcq).
- Code / configuration : ajout de `ZONES` aux exports de binaires PostgreSQL dans `deploy.yml` et `deploy-staging.yml`, renforcement du test de politique CI sur la liste effectivement exportée ; alignement des deux assertions SMS en conservant leurs contrôles de confidentialité ; mise à jour ciblée de l'instrumentation HTTP et verrou npm, avec garde de version pour toutes ses copies transitives.
- Infrastructure souhaitée : profil explicite `profiles/capacity-175.tfvars.json` conservé (2 tâches API ARM64 de 0,5 vCPU / 1 Gio, RDS small Single-AZ, 2 Valkey micro). Ne pas confondre avec l'état AWS observé lors de l'audit : 1 tâche API, RDS micro et 1 Valkey. Synthèse et conditions dans `docs/capacity-175-usd.md`.
- Variables / IAM / données : aucun nouveau secret, droit IAM ou paramètre runtime ; aucun changement Terraform de ressources. Les migrations géofencing restent à livrer avec l'application ; risques de verrouillage et activation séparée documentés.
- Coûts / disponibilité : aucun coût AWS engagé ; durée CI augmentée par la suite PostGIS isolée. Aucun engagement de capacité 1 000 trajets + 1 000 demandes ni de facture plafonnée à 175 USD.
- Déploiement : inclure les nouveaux fichiers, obtenir une CI verte, valider les migrations sur volume représentatif et garder le géofencing désactivé initialement. Un plan connecté et une autorisation distincte sont nécessaires avant toute application du profil de capacité.
- Validation locale : 127 tests OTP/proxy/confidentialité/PIN réussis ; 36 tests géofencing réussis dont 12 sur PostgreSQL 18/PostGIS jetable ; 23 contrôles dépendances/CI/dimensionnement réussis ; compilation NestJS et garde de documentation infrastructure réussies. Audit npm après mise à jour : 8 alertes faibles, aucune modérée/haute/critique. Node local 24.11.0, différent du 24.22.1 de CI : la suite exhaustive et les intégrations du runner restent à exécuter en CI. Aucun résultat CI distante ni test de charge AWS revendiqué.
- Surveillance : tests PostGIS réellement exécutés, erreurs de démarrage/migration, mémoire RDS, évictions Valkey, temps de première invitation et accusés de réception mobile.
- Retour arrière : réviser le code via le workflow habituel ; ne pas réintroduire une instrumentation vulnérable ni supprimer les contrôles CI pour contourner un échec. Aucune modification AWS à annuler ; ne pas supprimer les données de géofencing.

## INFRA-2026-11-12-002 — Profilage SQL et partage des échéances de dispatch

- Statut : modifications locales du backend et du banc d'essai uniquement ; aucun apply, déploiement, accès aux données applicatives ou changement de capacité AWS.
- Cause mesurée : index KYC existant omis par la fixture de charge ; jointure finale redondante vers `users` dans la découverte ; lecture simultanée des mêmes lots Redis par plusieurs workers.
- Changements : recréation de l'index existant dans la fixture, profilage EXPLAIN optionnel sans paramètres, suppression de la seule jointure redondante, prise atomique des échéances Redis par lots de 50 avec récupération après 30 s en cas d'arrêt du worker.
- Invariants : mêmes contrôles d'éligibilité et verrous SQL, même file de candidats par demande, même délai de réponse conducteur. Ni suppression destructive des échéances ni nouvelle migration de production.
- Mesure de référence corrigée : 1 000 demandes / concurrence 6 / deux objets dans un processus, 133,110 s et p95 depuis rafale 127,173 s. La différence avec 209,443 s corrige la fixture, pas le code de production. Résultats après correctifs et limites dans `docs/capacity-175-validation-2026-11-12.md`.
- Coûts : aucun coût AWS engagé, profil et prix archivés inchangés. Ces mesures locales ne certifient pas la cible mixte de 1 000 trajets + 1 000 demandes dans 175 USD/mois.
- Retour arrière : rétablir ensemble la méthode de lecture Redis et son appel, puis la requête de découverte, avec tests de non-régression. Aucun changement de format de données persistées.
- Validation complémentaire du 13 novembre : 79 tests PostgreSQL/Redis jetables réussis, 3 ignorés, après correction des deux mocks restants ; 13 tests de dimensionnement et compilation de production réussis. TypeScript global conserve seulement deux erreurs préexistantes de fixtures dans `driver-category.spec.ts`. Aucun nouvel essai de charge mixte ou changement AWS.

## INFRA-2026-11-12-001 — Charge cible, coût du trafic et benchmark du palier 175 USD

- Date / opérateur : 12 novembre 2026, Africa/Kinshasa ; Codex à la demande du mainteneur.
- Statut / environnement : préparation locale uniquement ; aucun plan connecté, apply, déploiement, changement IAM, SSM ou base applicative.
- Contexte : poursuivre la cible 1 000 trajets + 1 000 demandes dans un budget de 175 USD/mois, sans transformer une estimation financière en promesse de capacité.
- Modifications : calculateur hors ligne `scripts/capacity-workload.cjs`, tests `test/capacity-workload.test.cjs`, benchmark borné configurable et tests de ses paramètres ; documentation `docs/capacity-175-validation-2026-11-12.md`. Profil Terraform et comportement de production inchangés.
- Justification : compter les conducteurs disponibles séparément des conducteurs occupés, intégrer trafic GPS/connexions ALB, budget SQL pendant rolling deployment et attente/reprise des demandes différées.
- Coût : aucun coût AWS engagé. Prix régionaux archivés au 10 novembre conservés ; modèles indicatifs 163,76 à 178,12 USD selon durée de pointe/taille des messages, provision de transfert non garantie, taxes exclues. Pas de plafond automatique d'arrêt.
- Données : bases PostgreSQL/PostGIS et Redis jetables pour le benchmark ; aucune migration métier, aucune notification réelle. Pas de secret ajouté aux outils de calcul ou au compte rendu.
- Validation : 13 tests hors ligne réussis ; `terraform validate` et `terraform fmt -check budget.tf` réussis ; compilation de production sans émission réussie. Le contrôle TypeScript global reste bloqué par deux fixtures GoogleAuthProfile incomplètes dans le fichier préexistant `src/users/driver-category.spec.ts`, non modifié ici.
- Mesures : 100 demandes récupérées en 3,229 s, dont 7 différées ; à 1 000 demandes / concurrence 8, seulement 196 invitations après 68,7 s. À concurrence 6, les 1 000 invitations aboutissent sans doublon en attente en 209,443 s (p95 depuis la rafale : 198,646 s) : exhaustivité validée, latence cible non atteinte. Objectif 1 000 + 1 000 non qualifié. Les autres suites ne sont pas déclarées validées.
- Surveillance / suite : recette mixte sur infrastructure représentative, latence création → réception mobile, reprises/équité de file, pool et crédits CPU, coûts de transfert. Examiner et faire approuver le plan du profil après qualification, pas avant.
- Retour arrière : retirer les outils/documentation ajoutés n'affecte pas AWS. Aucun changement de runtime, délai ou garde-fou n'est nécessaire pour revenir à l'état précédent.

## INFRA-2026-11-10-001 — Préparation du palier de capacité à 175 USD

- Date / opérateur : 10 novembre 2026, Africa/Kinshasa ; Codex à la demande du mainteneur.
- Statut : préparé localement, non appliqué. Cible : production ; aucun redéploiement, aucune écriture AWS, aucune migration applicative.
- Contexte : objectif de 1 000 trajets et 1 000 demandes simultanés, budget annoncé de 175 USD/mois. Lecture AWS : 1 tâche ARM64 512/1024, révision `:41` stable ; base/Redis initialement mono-nœud. Les crédits promotionnels masquent le coût réel net.
- Justification : préparer un palier mesurable, sans promettre un débit non testé ni modifier les files ou les invariants financiers. Les connexions PostgreSQL doivent être budgétées par processus et pendant le rolling deployment.
- Fichiers : `profiles/capacity-175.tfvars.json`, `profiles/prices-eu-central-1-2026-11-10.json`, `scripts/capacity-cost.cjs`, `budget.tf`, `docs/capacity-175-usd.md`, `test/capacity-budget.test.cjs` à la racine du dépôt.
- Configuration : profil explicite (pas auto-chargé), 2 tâches 0,5 vCPU/1 Gio, RDS small Single-AZ, 2 Valkey micro, autoscaling désactivé, traces à 1 %. Le runtime, les secrets, IAM, le réseau et les règles métier restent inchangés. Le proxy existant est inclus dans le coût, pas modifié.
- Budget optionnel : `monthly_cost_budget_usd` vaut `null` par défaut. Le profil propose 175 USD ; alertes réelles à 80/100 %, prévisionnelle à 100 %, exclusion des crédits/remboursements, taxes incluses, destinataires opérateur obligatoires. Aucune action automatique d'arrêt.
- Coût : estimation publique Francfort 163,59 USD sur 744 h, hors taxes, avec 1 LCU moyen, 20 heures-tâches temporaires et 25 USD de provision annexes ; marge 11,41 USD, non garantie. Le modèle échoue explicitement si le scénario dépasse le plafond. Aucun coût de capacité supplémentaire engagé.
- Disponibilité : RDS small nécessite une fenêtre de redimensionnement Single-AZ ; Redis gagne une réplique, pas deux primaires. PostgreSQL/proxy restent des points de panne. Répartition AZ des tâches et reconnexion des clients à vérifier après un éventuel déploiement.
- Validation locale : six tests du calculateur/profil réussis ; `terraform validate` et format de `budget.tf` valides. Benchmark séquentiel existant réussi sur des bases jetables (60 demandes par scénario, 3 instances dans un processus, pas de push réel). Ce n'est pas le test cible 1 000 + 1 000.
- Déploiement : confirmer le périmètre taxes/services, fournir les vraies adresses d'alerte, vérifier sauvegarde/restauration et migrations, préparer et relire le plan explicite avec les variables existantes. Aucun `plan` connecté à la production ni `apply` effectué ici ; voir la procédure et les critères de recette dans `docs/capacity-175-usd.md`.
- Surveillance : latence de dispatch et de réception, files, pool SQL, CPU/mémoire/crédits T4g, erreurs, réplique Redis, coûts hors crédits ; confirmer SNS et les actions des alarmes proxy avant activation.
- Retour arrière : retirer le profil avant application n'a aucun effet AWS. Après application, examiner un plan de retour contrôlé ; ne pas réduire à chaud RDS ou supprimer une réplique pour couper la facture. Conserver les sauvegardes et les traitements en cours.
- Restant : validation de charge mixte représentative 1 000 + 1 000 avec GPS, alertes et pannes ; test de restauration/basculement ; accord sur le plan et le coût avant toute mutation AWS.

## INFRA-2026-11-09-001 — Contrôles de non-régression avant déploiement

- Date / opérateur : 9 novembre 2026, Africa/Kinshasa ; Codex, à la demande du mainteneur.
- Statut : préparé dans le code local, non déployé. Environnements visés : CI staging et production.
- Cause : des suites PostgreSQL étaient ignorées faute de variables d'activation ; le test OTP Redis protégé n'était pas exécuté et aucun contrôle npm des vulnérabilités runtime ne bloquait la livraison.
- Fichiers : `.github/workflows/deploy.yml`, `.github/workflows/deploy-staging.yml`, `test/ci-integration-policy.test.cjs`.
- Changements : activation des suites PostgreSQL, dont installations, résilience, recherche géographique, sonneries et subventions ; Redis jetable pour le dispatch également en staging ; exécution séparée du test OTP avec son propre Redis protégé ; `npm audit --omit=dev --audit-level=high` avant publication. Le contrôle YAML vérifie que ces étapes restent présentes.
- Ressources AWS, IAM, SSM et secrets : aucune modification. Aucun Terraform exécuté. Aucune migration métier ni perte de données. Coût AWS ajouté : aucun ; durée CI accrue par les tests.
- Validation locale : les deux tests de structure des workflows passent. La validation applicative et ses limites sont détaillées dans `docs/operations/correctifs-audit-2026-11-09.md`.
- Mise en service : après revue, soumettre les changements aux workflows habituels. Un audit npm indisponible ou une intégration en échec bloque la livraison ; ne pas contourner cette protection pour déployer.
- Surveillance : vérifier les résultats des suites et l'absence de tests critiques ignorés sur le runner Linux ; suivre la durée CI avant d'ajuster ses ressources.
- Retour arrière : restaurer uniquement ces changements de contrôles CI via une revue ; aucun changement d'état AWS à annuler. Ne pas neutraliser durablement les contrôles pour masquer une régression.
- Restant : séparation des rôles PostgreSQL runtime/migration et redondance AWS à planifier séparément après vérification de l'état déployé.

## INFRA-2026-11-06-001 — Activation Stores et Supervision mobile en production

- **Date / opérateur / autorisation :** 6 novembre 2026, Africa/Kinshasa ;
  Codex à la demande explicite du mainteneur depuis les écrans admin désactivés.
  Opération de configuration AWS, sans modification du code applicatif ni push Git.
- **Cause vérifiée :** les 17 paramètres `STORE_*` préparés le 5 novembre
  existaient dans SSM, mais la définition ECS `zwanga-api-production-api:39`
  n'injectait aucun paramètre `STORE_*` ou `MOBILE_*`.
- **Prérequis vérifiés :** tâche de migration
  `799749f6c4b84d60b1528414b971eef6`, même définition `:39`, terminée avec le
  code 0. Ses logs confirment notamment la réussite de
  `MobileOperations1780000111000` et
  `AutomaticStoreUpdateAnnouncements1780000112000`. Aucune migration relancée.
  Le rôle d'exécution dispose déjà de la lecture du préfixe SSM de production
  et du déchiffrement KMS ; aucune permission IAM ajoutée.
- **SSM réellement modifié**, sous `/zwanga-api/production/env/`, `eu-central-1` :
  `STORE_MANAGEMENT_ENABLED=true` (version 2),
  `MOBILE_OPERATIONS_ENABLED=true` (création, version 1),
  `MOBILE_CAMPAIGNS_ENABLED=false` (création, version 1).
  Paramètres Standard `SecureString`, clé existante
  `alias/zwanga-api-production-application`. Aucune clé privée lue ou recopiée.
- **ECS :** nouvelle définition `zwanga-api-production-api:40`, conservant
  intégralement les conteneurs, rôles, ressources et secrets existants ; ajout
  des références aux 17 paramètres Store et aux 2 paramètres Mobile.
  Image inchangée et épinglée au digest
  `sha256:7a91314ea8034dd4e1f5860491a1599663e94eb598a3f63fd1b78cf2df31546f`.
  Déploiement `ecs-svc/4178400494333346156`, tâche attendue : 1,
  minimum sain 100 %, maximum 200 %, circuit breaker avec rollback conservé.
- **Limites d'activation :** `STORE_SYNC_ENABLED`, les réponses aux avis,
  les éditions Google, les rapports Apple Sales et SMTP restent désactivés.
  Les campagnes mobiles restent désactivées ; aucune notification de mise à
  jour automatique n'est activée. Aucun test ne publie de version ou d'avis.
  L'accès aux écrans ne constitue pas une validation des connexions Google/Apple
  ni un import de statistiques ; ces vérifications restent à effectuer dans
  Configuration, puis par synchronisation manuelle.
- **Impacts / coûts :** renouvellement progressif de la tâche, avec chevauchement
  temporaire des deux tâches Fargate, appels SSM/KMS et 2 paramètres Standard
  supplémentaires. Pas de changement Terraform, CI/CD, réseau ou capacité cible.
  Les traitements de supervision et de conservation bornée existants deviennent
  actifs ; les imports historiques locaux ne sont pas copiés en production.
- **Validation obtenue**, vers 16 h 10 Africa/Kinshasa : déploiement attendu
  `ecs-svc/4178400494333346156` en `PRIMARY / COMPLETED`, définition `:40`,
  1 tâche active sur 1 attendue, aucune en attente et aucun échec de tâche.
  Nouvelle tâche `e61f051c3341404980fcfd4d45b8a47d` saine, cible ALB `healthy`,
  `/health` répond `status=ok`, `db=ok`, `redis=ok` après basculement.
  Les quatre drapeaux d'activation/garde-fous ont été relus dans SSM.
  La navigation admin authentifiée et les imports fournisseurs restent à valider
  depuis la session de l'opérateur ; aucun jeton administrateur créé pour ce test.
- **Retour arrière :** remettre les deux paramètres d'activation à `false`,
  puis renouveler les tâches ECS ; un changement SSM seul ne modifie pas les
  tâches déjà lancées. En cas d'échec du démarrage, la définition `:39` reste
  la référence précédente. Ne supprimer ni tables ni paramètres. Conserver
  les données/audits. Les prochains déploiements doivent conserver les nouvelles
  références SSM ; Terraform découvre déjà ce préfixe runtime et ignore les
  changements de révision applicative du service ECS.

## INFRA-2026-11-05-001 — Préparation Store Management sans activation ECS

- **Date / auteur / statut :** 5 novembre 2026, vérification finale vers 15 h 20
  Africa/Kinshasa ; Codex à la demande du mainteneur. Paramètres SSM créés après
  autorisation explicite ; configuration locale préparée, aucun déploiement.
- **Contexte et état avant :** l'administration doit afficher les statistiques
  officielles des stores, distinctes des installations déclarées par le mobile.
  Aucun paramètre `STORE_*` ni `MOBILE_*` n'était présent sous le préfixe runtime
  inspecté ; aucune variable de ces deux groupes n'était injectée dans la tâche
  active `zwanga-api-production-api:38`. ECS était à 1 tâche active sur 1 attendue.
- **Ressources AWS réellement modifiées :** création de **17 paramètres Standard
  `SecureString`, version 1**, sous `/zwanga-api/production/env/`, région
  `eu-central-1`, compte `046374119247`. Chiffrement avec l'alias existant
  `alias/zwanga-api-production-application`. Vérification préalable de l'identité
  AWS et de l'état `Enabled` de la clé ; refus d'écraser un nom déjà existant.
  Les valeurs ont été transmises en mémoire et comparées après lecture sans
  affichage, ni fichier temporaire de secrets, ni argument de processus contenant
  une clé. Aucun paramètre hors liste Store n'a été modifié.
- **Variables créées (valeurs sensibles non documentées) :**
  - activation : `STORE_MANAGEMENT_ENABLED`, `STORE_SYNC_ENABLED` ; toutes deux
    désactivées ;
  - garde-fous : `STORE_REVIEW_REPLIES_ENABLED`,
    `STORE_GOOGLE_TEMPORARY_EDITS_ENABLED`, `STORE_APPLE_SALES_REPORTS_ENABLED`,
    `STORE_SMTP_ENABLED` ; tous désactivés ;
  - conservation : `STORE_RETENTION_MONTHS` ;
  - Google : `STORE_GOOGLE_AUTH_MODE`, `STORE_GOOGLE_PACKAGE_NAME`,
    `STORE_GOOGLE_CLIENT_EMAIL`, `STORE_GOOGLE_WIF_AUDIENCE`,
    `STORE_GOOGLE_REPORTS_BUCKET`, `STORE_GOOGLE_INSTALL_DIMENSIONS` ;
  - Apple : `STORE_APPLE_APP_ID`, `STORE_APPLE_ISSUER_ID`, `STORE_APPLE_KEY_ID`,
    `STORE_APPLE_PRIVATE_KEY`.
- **Code et fichiers :** ajout du modèle public `infra-aws/store-management.env.example`
  et mise à jour de `docs/store-management.md`. Le `.env` local reçoit seulement
  le nom du bucket Google communiqué par l'opérateur. `store.auth.ts` conserve
  deux diagnostics WIF prédéfinis sans exposer l'erreur SDK originale ; tests de
  non-divulgation ajoutés dans `store-aws-wif.spec.ts`. Les autres changements
  préexistants du dépôt sont conservés. Aucun fichier Terraform ou CI/CD changé.
- **Opération Apple distincte autorisée :** demande Analytics `ONGOING` confirmée,
  puis imports vers PostgreSQL **local uniquement**, avec audit opérateur sans
  usurpation d'identité administrateur. Accès application/avis/builds/rapports
  réussis, 4 avis, 15 versions et 124 builds importés. Les rapports et vitals
  restent `REPORTS_NOT_YET_AVAILABLE` ; aucune statistique fictive ajoutée.
  Aucune publication de version, réponse à un avis, campagne ou envoi mobile.
- **Disponibilité / sécurité / IAM :** aucune modification de rôle, règle réseau,
  trust policy, groupe de sécurité ou ressource de calcul. Aucune tâche lancée,
  renouvelée ou arrêtée. Les identifiants Google WIF sont publics ; aucune clé
  privée Google ou clé AWS statique copiée. La clé Apple est limitée au mécanisme
  SSM/KMS existant. Le rôle de tâche ECS reste distinct du rôle d'exécution.
- **Données / migrations :** aucun accès à la base de production ni migration RDS.
  Les imports locaux ne seront pas automatiquement copiés en production. Les
  tâches Store conservent les contraintes d'unicité et baux existants ; le guide
  PostgreSQL a orienté les contrôles d'import, de déduplication et les transactions
  courtes. Aucun effacement de données existantes.
- **Coûts :** aucune nouvelle instance ni service de calcul. Ajout de paramètres
  Standard et d'appels SSM/KMS ; frais KMS/API selon la tarification du compte.
  L'activation ultérieure des imports utilisera CPU, mémoire, stockage PostgreSQL
  et quotas fournisseurs ; leur charge réelle reste à mesurer.
- **Validation obtenue :** 17 noms/type/version/clé de chiffrement contrôlés,
  valeurs comparées sans divulgation. ECS après opération : même définition
  `:38`, même déploiement `ecs-svc/4939221603130718987`, `PRIMARY / COMPLETED`,
  1 tâche active sur 1 attendue. TypeScript de production sans émission réussi ;
  **13 suites / 127 tests ciblés réussis, aucun ignoré**, fixtures PostgreSQL
  temporaires activées, aucun appel de test vers les fournisseurs de paiement ou
  push. Dashboard Apple et pagination des ressources vérifiés en lecture locale.
  La fédération Google réelle n'est pas validée : le PC ne fournit pas les
  identifiants temporaires d'un rôle autorisé ; l'accès au bucket reste à tester.
- **Déploiement restant :** vérifier le pool/provider/binding Google et les droits
  Play/GCS. Planifier puis approuver l'injection des nouveaux noms SSM dans ECS
  via le mécanisme de découverte existant ; ne pas appliquer d'autres changements
  d'infrastructure implicitement. Livrer le code et les migrations par le circuit
  habituel, module désactivé. Après recette de démarrage, activer le module seul,
  tester les connexions et imports manuels avec le rôle de tâche, puis autoriser
  séparément la planification. Les tâches déjà démarrées ne relisent pas SSM.
  Procédure détaillée dans [le guide Store](../../docs/store-management.md#activation-ultérieure-en-production).
- **Surveillance :** erreurs de chargement SSM/KMS au démarrage, résultat des jobs,
  permissions WIF et APIs, fraîcheur des rapports, CPU/mémoire ECS et charge SQL.
  Des rapports Apple absents immédiatement après une demande ne démontrent pas
  une erreur de clé ; conserver leur indisponibilité explicite.
- **Retour arrière :** aucun retour d'image nécessaire pour cette seule préparation.
  Conserver les deux drapeaux désactivés ; ne pas supprimer les paramètres pour
  tenter de désactiver une tâche qui les a déjà chargés. Après activation future,
  désactiver l'intégration ou le module, puis renouveler les tâches par la procédure
  approuvée. Conserver imports/audits. Une suppression de ces paramètres nécessitera
  une vérification des définitions encore actives et une autorisation distincte.
  La demande Analytics Apple n'a pas été supprimée ; aucune publication à annuler.
- **Résultat :** préparation SSM terminée, production inchangée fonctionnellement.
  Ce résultat n'est ni une activation du module, ni une validation de Google,
  ni une validation complète de la prochaine livraison backend/admin.

## INFRA-2026-11-03-001 — Documentation du transport OTP unitaire Mobishastra

- **Date / statut / périmètre :** 3 novembre 2026, Africa/Kinshasa ; correction
  applicative locale et mise à jour du guide proxy, aucune opération AWS.
- **Contexte :** l'URL JSON précédemment choisie est documentée page 19 du PDF,
  mais l'opérateur a confirmé l'URL unitaire `https://mshastra.com/sendurl.aspx`
  (pages 13–14). Elle utilise une query HTTPS contenant les secrets et le SMS.
- **Changements :** endpoint et paramètres du client NestJS, validation stricte de
  la réponse, suppression ciblée des traces HTTP OpenTelemetry pour cet envoi,
  tests de confidentialité et mise à jour des guides/configurations d'exemple.
- **Infra / IAM / coûts / données :** aucun fichier Terraform, Ansible, Squid ou
  workflow modifié; aucun changement de ressources, permissions ou migration SQL.
  Le domaine est déjà autorisé dans Squid, sans interception TLS. Aucun SMS réel envoyé.
- **Déploiement ultérieur :** remplacer l'ancienne valeur de `MOBISHASTRA_SMS_URL`
  dans SSM si elle existe, puis livrer le code et renouveler les tâches ECS. Ne
  pas activer automatiquement le fournisseur ni l'obligation d'OTP. Une URL JSON
  laissée dans la configuration fera échouer les envois du nouveau transport.
- **Validation :** tests locaux du transport, du tunnel TLS et des traces; recette
  opérateur/SMS et déploiement réels restent à effectuer. Voir
  [le guide OTP](../../docs/auth/otp-providers.md) pour les limites de confidentialité.
- **Surveillance / retour arrière :** surveiller `MOBISHASTRA_SMS_NOT_CONFIRMED` et
  la réception des SMS sans exporter les URL ni les codes. Un retour d'image doit
  s'accompagner d'une configuration d'endpoint compatible, uniquement si ce transport
  est validé pour le compte; sinon conserver un fournisseur déjà testé. Ne pas
  supprimer le secret HMAC ou le proxy tant que des challenges/tâches les utilisent.

## INFRA-2026-11-02-001 — Ne plus ignorer les suites de paiement PostgreSQL en CI

- **Date / statut / périmètre :** 2 novembre 2026, Africa/Kinshasa ; correctif local des workflows de livraison production et staging, non exécuté sur GitHub Actions, aucun déploiement AWS.
- **Problème confirmé :** `mixed-cash-payment-postgres.spec.ts`, `token-cash-fallback-postgres.spec.ts` et `driver-payment-postgres.spec.ts` utilisent `MIXED_CASH_TEST_POSTGRES_BIN` pour activer leur base jetable. Le workflow production installait déjà PostgreSQL/PostGIS mais ne fournissait pas cette variable ; les trois suites pouvaient donc être ignorées. Le workflow staging ne l'activait pas non plus.
- **Solution :** ajout de `MIXED_CASH` à la liste existante de `.github/workflows/deploy.yml`. Dans `.github/workflows/deploy-staging.yml`, installation PostgreSQL 16/PostGIS et export de la même variable avant les tests, uniquement pour `deploy`/`bootstrap`. Le test `src/database/payment-ci-coverage.spec.ts` vérifie les trois consommateurs, l'activation et l'ordre avant les actions AWS.
- **Prérequis découvert en exécutant les suites :** le test du reçu conducteur exigeait également le dépôt mobile et échouait sans `RIDE_AUDIT_MOBILE_ROOT`. `src/notifications/driver-payment-postgres.spec.ts` sépare désormais le contrôle serveur socket/REST obligatoire du test croisé des parseurs et de l'annonce vocale mobiles, explicitement optionnel. `socket.io-client` 4.8.3 est ajouté aux dépendances de développement et au lock, depuis le cache local sans scripts ; il est exclu de l'image production. Les contrôles d'acquittement, de destinataire, de persistance et de règlement sont conservés, sans logique financière modifiée.
- **Comportements conservés :** autres suites et Redis production inchangés, tests avant compilation/livraison, migrations avant bascule ECS. Les actions staging `start`, `stop`, `status` n'installent pas ces dépendances. Aucun changement des services de paiement, du schéma, des secrets, de la configuration AWS/IAM ni des données existantes.
- **Impacts :** temps de CI supplémentaire attendu, non mesuré sur le runner Ubuntu ARM64 ; pas de nouvelle ressource cloud, pas d'arrêt de service. Les tests ouvrent des bases temporaires sur boucle locale et n'utilisent pas la base applicative. Les coûts éventuels se limitent au temps de runner supplémentaire.
- **Vérifications :** analyse YAML et contrôle de documentation d'infrastructure réussis. Première campagne : 43 réussites, un échec du prérequis mobile précité. Après séparation, configuration CI sans dépôt mobile : **45 réussites, zéro échec, un ignoré**, sur les trois suites PostgreSQL et les six protections CI ; seul le scénario croisé mobile optionnel est ignoré. Six tests d'intégration des dépendances et TypeScript de production sans émission réussis. Bases PostgreSQL 18/PostGIS temporaires avec données fictives uniquement ; pas de suite backend entière relancée, de paiement externe ou de workflow distant lancé.
- **Contrôle croisé complémentaire :** le scénario activé avec le dépôt mobile réussit séparément (un test réussi, les cinq autres exclus par le filtre). Les vrais parseurs et le texte de synthèse vocale mobiles acceptent le reçu serveur ; aucun essai acoustique sur appareil. ESLint du nouveau test CI réussi après ajustement de formatage.
- **Livraison / suivi :** intégrer les fichiers dans le processus habituel ; contrôler que les trois suites ne sont plus ignorées au prochain workflow, avant toute publication. Le retour arrière consiste à retirer uniquement cette activation et son test ; cela réintroduirait le manque de couverture, pas une modification financière. Les résultats Windows/PostgreSQL 18 locaux ne valent pas exécution du runner Ubuntu/PostgreSQL 16 ni recette d'un paiement réel.

## INFRA-2026-10-31-001 — Proxy sortant Mobishastra avec Elastic IP

- **Date, auteur, statut :** préparation locale les 30–31 octobre 2026,
  Africa/Kinshasa, Codex à la demande du mainteneur. Non appliqué sur AWS.
- **Contexte et état précédent :** ECS utilise des IP publiques renouvelables.
  Mobishastra exige une liste blanche d'IP de sortie. L'ALB n'est pas une sortie
  réseau pour ces appels. Objectif : stabiliser uniquement le trafic SMS.
- **Configuration :** nouvelle racine `environments/mobishastra-proxy`, état S3
  séparé, EC2 Ubuntu ARM `t4g.micro`, gp3 chiffré 8 Gio, ENI persistante, EIP
  protégée. Ansible installe Squid CONNECT limité aux deux domaines Mobishastra,
  refuse les réseaux privés/métadonnées, préserve TLS et désactive les logs de
  contenu. Supervision systemd et métriques/alarmes CloudWatch.
- **AWS/IAM :** ressources nouvelles uniquement, sauf une règle de sortie TCP
  3128 ajoutée au groupe ECS vers le groupe proxy. Aucune route, tâche ECS, ALB,
  RDS, Redis, permission OIDC ou workflow modifié. Rôle EC2 limité aux canaux
  SSM et à une métrique dédiée ; pas de lecture de secrets. Aucun SSH public.
- **Backend :** `MobishastraSmsService` accepte `MOBISHASTRA_PROXY_URL` et
  `MOBISHASTRA_PROXY_REQUIRED`, documentées dans `.env.example`. Agent HTTPS
  Node dédié, TLS vérifié, délais bornés, pas de proxy global, de répétition ou
  de repli direct automatique. Aucune dépendance npm ajoutée. `.env`, SSM,
  `OTP_PROVIDER` et l'obligation d'inscription OTP sont inchangés.
- **Disponibilité et coûts :** aucune interruption avant activation. L'EC2
  unique n'est pas hautement disponible ; sa maintenance/reconstruction coupe
  temporairement les nouveaux SMS, pas les autres sorties du backend. Frais EC2,
  EBS, IPv4 publique, supervision et trafic. L'IP reste facturée à l'arrêt.
- **Données :** aucune migration SQL ni écriture utilisateur. Certificat de test
  fictif hors compilation de production. Aucun SMS envoyé pendant la validation.
- **Procédure et rollback :** [guide d'exploitation](../environments/mobishastra-proxy/README.md).
  Valider le plan séparé, créer l'instance, vérifier cloud-init/Squid, faire
  autoriser l'EIP, puis injecter les paramètres via le mécanisme SSM/ECS existant.
  L'activation du fournisseur OTP reste séparée. Conserver l'EIP/ENI en rollback.
- **Validation locale :** tests OTP et tunnel TLS, tests de configuration et
  heartbeat Python, vérifications réelles de Squid sur boucle locale, syntaxe
  Ansible, Terraform avec fournisseur simulé, compilation TypeScript et lint
  des fichiers concernés. Le plan réel et la recette SMS AWS restent à faire.
- **Complément du 31 octobre :** alignement de la contrainte du fichier de
  verrouillage AWS sur `~> 6.71` (version résolue inchangée : `6.71.0`) et ajout
  des résultats détaillés de validation dans le guide du proxy. Aucune ressource
  appliquée, aucun changement de workflow, ni activation du fournisseur OTP.


## INFRA-2026-10-27-003 — Exécuter les tests du relais Redis avant déploiement

- Date / statut : 27 octobre 2026 ; modification locale du workflow, aucun appel de déploiement.
- Problème : le pipeline fournissait PostgreSQL mais pas DISPATCH_TEST_REDIS_PORT ; la suite séquentielle pouvait être ignorée.
- Solution : .github/workflows/deploy.yml installe redis-server, démarre une instance de test liée à 127.0.0.1:16379 sans persistance, vérifie PONG, fournit le port aux tests et arrête cette instance ensuite.
- Conservé : pipeline release, PostgreSQL jetable, contrôle final ECS préexistant, ordre tests/compilation/migrations/déploiement. Aucun accès à Redis ou aux données de production.
- Vérifications : YAML analysé localement. Pas d'exécution GitHub Actions dans cette intervention ; validation sur le runner Ubuntu restant à réaliser. [Rapport des contrats et limites](../../docs/AUDIT_RECEPTION_SONNERIE_BACKEND_2026-10-27.md).


## INFRA-2026-10-27-002 — Attendre la confirmation du déploiement ECS après stabilisation

- **Date / statut / périmètre :** 27 octobre 2026, Africa/Kinshasa ; diagnostic
  AWS et GitHub en lecture seule, correctif CI/CD préparé localement pour la production.
- **Constat vérifié :** le [workflow 40503693732](https://github.com/GroupeBH/zwanga-api/actions/runs/40503693732)
  a passé les tests, la compilation, la construction d'image et les migrations.
  À 13:37:18, son contrôle final a renvoyé `false`. ECS a déclaré le déploiement
  `ecs-svc/0850713560371083635` terminé à 13:37:25. La révision `:29` est ensuite
  confirmée `PRIMARY / COMPLETED`, avec une tâche saine sur une attendue et une
  cible ALB `healthy`. L'image ECR correspond au commit `e35ae493030222c39fc30b080e3dbb2af3b5aadd`.
- **Cause :** le waiter [AWS `services-stable`](https://docs.aws.amazon.com/cli/latest/reference/ecs/wait/services-stable.html)
  vérifie le nombre de déploiements et l'égalité entre tâches actives et attendues,
  sans attendre `rolloutState=COMPLETED`. Une lecture unique de cet état juste
  après le waiter peut donc produire un faux échec. La chronologie observée est
  cohérente avec cette fenêtre ; le JSON exact lu à 13:37:18 n'était pas journalisé.
- **Avant / après :** `.github/workflows/deploy.yml` conserve le waiter, puis
  appelle `infra-aws/scripts/wait-for-ecs-deployment.cjs` au lieu du contrôle
  `jq` unique. Le script relit le service au maximum treize fois, avec douze
  pauses de dix secondes au maximum et un délai d'exécution de vingt secondes
  par appel AWS. Il exige toujours l'identifiant attendu, `PRIMARY`, `COMPLETED`,
  un seul déploiement et les comptes de tâches stabilisés. Un état `FAILED`
  explicite échoue immédiatement ; un rollback, un état incomplet persistant ou
  une erreur de lecture ne donne jamais un succès.
- **Diagnostic :** chaque lecture affiche l'identifiant attendu, les comptes
  de tâches, les identifiants et états des déploiements. Aucun environnement de
  conteneur ni secret n'est affiché. L'absence ou le format invalide de
  `EXPECTED_DEPLOYMENT` est refusé avant tout appel AWS.
- **Ressources / IAM / variables :** aucune modification Terraform, IAM, SSM,
  réseau ou dimensionnement. Réutilisation d'`ecs:DescribeServices` et des
  variables existantes `ECS_CLUSTER`, `ECS_SERVICE`, `EXPECTED_DEPLOYMENT`.
- **Disponibilité / données / coûts :** aucune relance du service ou migration
  par le correctif ; aucune dépendance ajoutée. Quelques lectures ECS et du
  temps de runner supplémentaires si la confirmation arrive après le waiter.
  Les étapes de construction, migration et mise à jour ECS restent identiques.
- **Validation :** scénarios automatisés dans `src/database/deployment-completion.spec.ts` :
  confirmation différée, succès immédiat, échec explicite, rollback stable,
  état manquant, limites de tentatives, comptes instables et erreurs AWS.
  Dix-huit tests réussis dans les deux suites `deployment-completion` et
  `deployment-revision`. Syntaxe Node, `git diff --check` et contrôle documentaire
  `HEAD WORKTREE` réussis. Les contrôles de révision immuable existants sont conservés.
- **Livraison / surveillance :** inclure script, tests, workflow et cette entrée
  dans la prochaine livraison ; vérifier le résultat et les diagnostics de
  « Wait for ECS stability ». Le déploiement déjà terminé ne doit pas être
  relancé uniquement pour repeindre le job en vert.
- **Retour arrière / limites :** revenir au précédent contrôle CI restaure
  aussi son risque de faux échec ; aucune restauration de base requise pour
  ce changement. Aucun push, redéploiement ou changement d'état AWS effectué ici.

## INFRA-2026-10-27-001 — Alignement Node et contrôles des dépendances avant déploiement

### Métadonnées

| Champ | Valeur |
| --- | --- |
| Date et heure de documentation | 2026-10-27 13:17, Africa/Kinshasa (UTC+1) |
| Auteur / opérateur | Codex, correctif documentaire local demandé par le mainteneur |
| Environnements concernés | développement, staging et production lors de la prochaine livraison |
| Statut | changements versionnés ; documentation complétée localement, déploiement non constaté |
| Type | CI/CD, environnement Node, construction Docker et sécurité des dépendances |
| Référence | commit `d84ee754593514924aba877bc037704c6899bc1d` ; contrôle `check-infra-documentation.sh` en échec |

### Contexte, état précédent et cause

Le commit remplace Node 22 par la version 24.22.1 définie dans `.nvmrc` et
actualise les dépendances applicatives. Auparavant, les deux workflows fixaient
Node 22, le Dockerfile utilisait `NODE_VERSION=22`, et Compose transmettait
`NODE_BASE_IMAGE`, argument non consommé par ce Dockerfile.

Le contrôle documentaire échoue parce que quatre fichiers surveillés changent
sans modification de ce journal. La documentation existante dans
`docs/CHANGEMENTS_TECHNIQUES.md` et le rapport de dépendances ne satisfait pas ce
contrôle. L'échec a été reproduit localement sur `HEAD^..HEAD` ; il intervient
avant les tests, la construction et les opérations AWS du workflow de production.

### Modifications réalisées

| Fichier | Modification | Raison |
| --- | --- | --- |
| `.github/workflows/deploy.yml` | `setup-node` lit `.nvmrc` ; exécution de `npm run test:dependencies` avant Jest | aligner l'exécution et contrôler les intégrations des dépendances |
| `.github/workflows/deploy-staging.yml` | même sélection Node et mêmes tests pour les actions `deploy` et `bootstrap` | contrôler le backend avant le démarrage du serveur de test |
| `Dockerfile` | argument `NODE_VERSION` par défaut à `24.22.1` | construire les étapes existantes depuis `node:24.22.1-alpine` |
| `docker-compose.yml` | argument de construction `NODE_VERSION: ${NODE_VERSION:-24.22.1}` à la place de `NODE_BASE_IMAGE` | transmettre l'argument réellement consommé par le Dockerfile |
| `.nvmrc`, `package.json`, `package-lock.json`, `test/dependency-security.test.cjs` | version Node, dépendances, substitutions et tests associés | maintenir la cohérence entre code, installation et image |
| `infra-aws/docs/CHANGELOG.md` | présente entrée | compléter la traçabilité exigée sans désactiver le contrôle |

**Ressources AWS :** aucune création, modification ou suppression exécutée pour
ce correctif documentaire. La future livraison conserve le pipeline existant :
image ECR, tâche de migrations et remplacement des tâches ECS ; le staging
conserve ses actions manuelles existantes. Aucun fichier Terraform modifié.

**Variables et paramètres :** `NODE_VERSION` est un argument de construction
non secret, avec `24.22.1` comme défaut. Aucun nouveau paramètre SSM, secret,
identifiant AWS ou variable d'exécution obligatoire pour l'application.

### Impacts

- **Disponibilité :** la documentation seule ne redémarre aucun service. Le
  changement Node sera effectif à la prochaine livraison de l'image ; les tests
  des dépendances natives et la santé des nouvelles tâches doivent être validés.
- **Sécurité et IAM :** les permissions, OIDC, certificats RDS et utilisateur
  Docker restent inchangés dans ce lot. Le détail des mises à jour et les limites
  de l'audit sont consignés dans le [rapport de dépendances](../../docs/operations/node-dependencies-security-2026-10-27.md).
- **Données :** aucune nouvelle migration dans ce commit ; le pipeline continue
  d'exécuter les migrations applicatives en attente selon sa procédure existante.
- **Coûts :** aucun service AWS ajouté ou redimensionné ; durée des tests CI
  potentiellement accrue. Le staging reste démarré par ses actions existantes.

### Livraison, surveillance et retour arrière

1. Inclure cette entrée dans le commit correctif ou la PR contenant les changements.
2. Exécuter le contrôle documentaire, puis laisser le pipeline vérifier
   l'installation, les tests des dépendances, Jest et la compilation. Aucun
   `terraform apply` ni changement SSM n'est requis pour cette correction.
3. Livrer par le workflow existant et contrôler la stabilisation ECS, les cibles
   ALB, `/health/live`, `/health`, les erreurs et les redémarrages pendant au moins
   30 minutes. Vérifier particulièrement le chargement des dépendances natives.
4. En cas de régression du runtime, utiliser la précédente image et la précédente
   définition de tâche validées, après vérification de leur compatibilité avec
   les migrations effectivement exécutées. Ne pas rétrograder seulement Node
   avec le nouveau manifeste de dépendances ; conserver un ensemble cohérent.

### Validation et éléments restant à faire

Le contrôle sans cette entrée reproduit l'échec sur les quatre fichiers cités.
La vérification locale `bash infra-aws/scripts/check-infra-documentation.sh HEAD^ WORKTREE`
réussit : `Infrastructure documentation check passed for 4 changed file(s).`
Elle inclut les changements du commit et ce correctif non commité.
`git diff --check` réussit également. Les tests applicatifs déjà réalisés sont détaillés dans les journaux
techniques ; ils ne sont pas réexécutés pour cette modification documentaire.
Le résultat du pipeline complet sur le futur commit reste à confirmer. Aucun
push GitHub, déploiement ou appel AWS effectué pour ce correctif.

## INFRA-2026-10-14-002 — Surveillance et sondes après audit de résilience

- Préparé localement uniquement : aucun `plan`, `apply`, changement SSM ou déploiement.
- Alarmes Redis corrigées avec `CacheClusterId` et `CacheNodeId`, pour chaque nœud.
  Les blocs `moved` conservent les trois alarmes existantes à l'indice zéro ; leurs
  noms restent inchangés. L'alarme d'évictions ne considère plus une absence de
  métriques comme un succès. Le tableau de bord affiche aussi les répliques.
- Ajout d'une alarme RDS `FreeableMemory` (128 Mio par défaut, configurable) et
  affichage mémoire/swap. Aucun redimensionnement ni changement de pool en AWS.
- Le chemin ALB par défaut devient `/health/live`, sans dépendance à Redis/RDS.
  **Déployer d'abord le backend qui valide `/health` avant `listen()`**, puis
  appliquer ce changement de sonde après lecture du plan. `/health` reste la
  sonde approfondie pour diagnostiquer DB/Redis/schéma. Une valeur explicite de
  `alb_health_check_path` dans les tfvars prime sur le nouveau défaut.
- Le CI/CD, `ecs.tf`, `oidc.tf`, les tailles et nombres de ressources ne changent
  pas dans ce lot. Le changement Didit décrit ci-dessous est préexistant et doit
  être examiné séparément dans le plan global.
- Vérification locale : `terraform fmt` sur les fichiers modifiés et
  `terraform validate` réussis avec les fournisseurs installés. Aucun état AWS
  n'a été modifié pour cette validation.

## INFRA-2026-10-14-001 — Retour du KYC Didit au SDK natif

- Date/périmètre : 14 octobre 2026, configuration locale uniquement. La nouvelle
  application utilise Didit par défaut sans parcours navigateur ; le mode hébergé
  préparé en production supprimait le token nécessaire au SDK.
- Appliqué : `production.auto.tfvars` sélectionne désormais le lancement natif.
  Les clés fournisseur, le workflow, les contrôles KYC et les permissions AWS
  restent inchangés. Aucune migration, suppression de dossier ou nouvelle session.
- Livraison restante : relire le plan Terraform avant application et renouveler
  les tâches ECS ; vérifier que le paramètre opérateur `KYC_PROVIDER` sélectionne
  Didit. Aucun apply, changement SSM ou déploiement effectué ici.
- Vérifications : 11 tests backend `didit-session-launch` réussis ; suite mobile
  complète réussie. Changement limité à une valeur déjà admise par la validation
  Terraform existante. Pas de validate/plan/apply ni d'essai sur téléphone physique.
  Le retour au SDK ne démontre pas la résolution des expirations ou crashs Android.
- Recette : [guide mobile du retour SDK](../../../zwanga/docs/KYC_DIDIT_NATIVE_20261014.md).

## INFRA-2026-10-13-004 — Configuration KYC AWS prête à livrer, activation séparée

- Date/périmètre : 13 octobre 2026, configuration locale de production, non appliquée.
  Le diagnostic avait trouvé une tâche sans AWS_KYC_* et le rôle de capture absent.
- Appliqué dans les fichiers : `kyc.tf` gère huit SecureString via le KMS existant,
  valide quotas/seuils et refuse les doubles déclarations ; `ssm.tf` ajoute leurs ARN
  aux références générées/réservées. `ecs.tf` attend les deux policies KYC avant la
  définition de tâche. `production.auto.tfvars` prépare IAM/SSM mais garde la capture
  désactivée. Paramètres opérateur historiques/fournisseur et OTP non remplacés.
- Sécurité/disponibilité : IAM limité à la capture et aux actions backend déjà
  prévues ; pas de clé permanente ni rôle Cognito public. Le state reste sensible.
  Pas de migration, suppression d'archive, nouveau bucket/serveur ni nouveau déploiement.
  Préparation sans vérification payante ; les essais et usages futurs restent facturables.
- Déploiement : nouveau plan relu, import préalable des éventuels paramètres
  externes homonymes, application approuvée, recette native, puis activation et
  livraison `release`. Pas de réutilisation de l'ancien plan Didit ni de push automatique.
- Surveillance : santé ECS/ALB, erreurs par catégorie, quotas, expirations et coût.
  Retour arrière par désactivation et remplacement des tâches ; `prevent_destroy`
  protège les paramètres, sans promettre la poursuite des captures pendant l'arrêt.
- Procédure et limites : [guide Amplify / AWS KYC](../../docs/operations/aws-kyc-amplify-rollout-2026-10-13.md).
- Vérifications : format des quatre fichiers Terraform et `terraform validate`
  réussis sous WSL (après un premier timeout du plugin pendant la compilation
  native simultanée). 92 tests backend ciblés passent, 13 tests PostgreSQL optionnels
  non exécutés dans cette commande. Compilation backend finale réussie ; les erreurs
  d'un changement administratif concurrent ont disparu sans modification de ce
  changement par ce correctif. Pas de preuve d'autorisation IAM réelle à ce stade.
- Plan de production lu/sauvegardé, non appliqué : 12 créations, 0 modification,
  1 suppression (ancienne définition de tâche uniquement). Service ECS actif
  inchangé, pas de remplacement RDS/Redis/S3/KMS, activation désactivée confirmée
  par lecture structurée. Régénérer le plan si l'environnement évolue avant apply.
- Limite native : relance Android après rafraîchissement des dépendances, puis
  blocage sur le compilateur hôte Hermes/`nmake` absent sous Windows. Aucun AAB
  final ou test biométrique physique déclaré validé ; build EAS/Linux requis.

## INFRA-2026-10-13-003 — Préparation IAM de la bascule KYC AWS

- Nouveau `kyc.tf` : rôle STS de capture à permission unique, policy backend
  Rekognition/Textract/AssumeRole et effacement des versions sous `kyc/evidence/`.
  Trust limitée au rôle ECS et aux rôles de développement explicitement déclarés.
- `enable_aws_kyc_permissions=false` par défaut : activation IAM séparée de
  l'activation métier. Région de traitement `eu-west-1`, sans déplacer ECS/S3/RDS.
  Sortie `aws_kyc_runtime_configuration` indicative ; aucune écriture SSM par ce fichier.
- `terraform.tfvars.example` documente l'opt-in. Aucun changement de CI/CD,
  `ecs.tf`, `oidc.tf` ou des variables réelles de production ; aucun apply exécuté.
- `terraform fmt kyc.tf` et `terraform validate` exécutés avec succès dans WSL.
  Pas de simulation d'autorisation IAM réelle ni de vérification biométrique facturée.
- Procédure et limites : [KYC AWS](../../docs/auth/aws-kyc.md), notamment migration
  existante, bucket privé, nouveau binaire natif et nouveaux paramètres SSM avant ECS.

## INFRA-2026-10-13-002 — Rectification du diagnostic Didit, sans changement AWS

- Le workflow existait et fonctionnait avant la mise à jour mobile, selon le signalement
  utilisateur. L'historique backend confirme l'absence de précontrôle de publication.
  Le `503 KYC_WORKFLOW_NOT_PUBLISHED` provenait d'une nouvelle dépendance ajoutée au
  diagnostic, pas d'une réponse observée de l'API de création de sessions.
- `DiditKycService.createSession` retrouve l'appel direct à `POST /v3/session/` avec
  le workflow configuré inchangé. L'API Didit reste souveraine pour accepter/refuser
  la session ; les contrôles d'expiration, d'URL, de propriétaire et de décision restent.
- Le mode `hosted` est conservé. Le diagnostic administratif et son option explicite
  de publication restent séparés, mais ne sont plus des prérequis de livraison ou de
  recette. Ne pas publier automatiquement le workflow pour résoudre le message SDK.
- Aucun changement Terraform, CI/CD, paramètre AWS ou workflow Didit effectué dans
  cette rectification. Aucune session fournisseur créée par les tests unitaires.
- L'entrée 001 ci-dessous décrit la préparation initiale ; ses consignes de blocage
  et de publication préalable sont remplacées par cette entrée et le
  [guide corrigé](../../docs/operations/didit-kyc-recovery-2026-10-13.md).

## INFRA-2026-10-13-001 — Préparation de la continuité KYC Didit

- **Statut / date / périmètre :** code et configuration préparés localement le
  13 octobre 2026 (Africa/Kinshasa), après diagnostic en lecture seule. Aucun apply,
  déploiement ECS, écriture SSM ou publication Didit exécuté dans cette livraison.
- **Contexte / preuves :** message d’expiration après photo sur Android, déclaré
  général. API/ALB saine ; workflow référencé en brouillon, sans publication de son
  groupe ; dossiers récents non expirés au moment du contrôle. L’origine exacte du
  message SDK demeure à confirmer ; une durée longue n’est pas une preuve de jeton valide.
- **Code préparé :** `src/users/didit-workflow-guard.ts` et intégration service
  empêchent la création sur workflow non publié et refusent les sessions inutilisables.
  `didit-session-launch.ts` ajoute un mode hébergé strictement limité au lien Didit de
  la même session, compatible avec les anciennes apps sans nouveau build.
  `didit-kyc-preflight.ts` fournit un contrôle en lecture seule et une option explicite
  de publication ciblée, sans choisir un autre workflow ou créer de dossier facturable.
- **Infrastructure / variables :** `variables.tf`, `ecs.tf`, `production.auto.tfvars`
  ajoutent `didit_kyc_launch_mode` (`native` par défaut, `hosted` préparé en production).
  Nom SSM `DIDIT_KYC_LAUNCH_MODE`, produit via le mécanisme existant et réservé à
  Terraform. Les clés et références Didit existantes sont conservées, sans valeur dans
  la documentation. Future révision ECS seulement ; pas de ressource ni permission IAM nouvelle.
- **Disponibilité / sécurité / données :** le mode web évite le SDK défaillant sous
  réserve de recette Android/iOS ; mêmes contrôles d’identité et propriétaire, signatures
  de webhook et statut serveur. Aucune approbation forcée, nouvelle dépendance ou migration.
  Le contrôle publication conserve un cache de succès de 60 s et mutualise les lectures ;
  pagination bornée, origine HTTP fixée. Les autres fonctionnalités et correctifs déjà
  présents ne sont pas supprimés.
- **Coûts :** pas de coût structurel nouvellement engagé ici. Lectures fournisseur
  additionnelles bornées. Les vérifications de recette et d’utilisateurs restent
  soumises à la facturation Didit ; le préflight n’en crée aucune.
- **Livraison / surveillance / rollback :** procédure et commandes dans
  [le guide de continuité](../../docs/operations/didit-kyc-recovery-2026-10-13.md).
  Revoir/publier le workflow configuré, vérifier le préflight, appliquer le plan
  Terraform approuvé, puis livrer l’image via le workflow `release` existant. Contrôler
  paramètres injectés, santé ECS/ALB et vraie capture Android/iOS. Retour au mode natif
  par plan et remplacement des tâches après recette ; aucun rollback de base. Une
  publication Didit se restaure par son versionnement, pas par une régression de statut.
- **Validation :** résultats de tests, compilation, contrôle réel en lecture seule
  et limites Terraform sont consignés dans `docs/CHANGEMENTS_TECHNIQUES.md` du dépôt
  mobile. Aucune disparition du blocage sur appareil annoncée avant livraison/recette.

## INFRA-2026-10-12-001 — Séparer vitalité et disponibilité

- **Statut / périmètre :** correctif dans le code local uniquement, le 12 octobre 2026 (Africa/Kinshasa). Aucun changement appliqué à AWS, aucun secret ni paramètre SSM modifié.
- **Constat vérifié :** `ecs.tf` et `Dockerfile` utilisaient la même sonde `/health` que le routage ALB. Cette sonde dépend de PostgreSQL, Redis et du contrat financier. Une panne partagée pouvait donc entraîner des redémarrages de processus sains ; amplification non reproduite en production.
- **Avant / après :** `src/health/health.controller.ts` expose `/health/live` sans accès externe ; `src/main.ts` l'exclut du préfixe API. `infra-aws/ecs.tf` et `Dockerfile` utilisent cette sonde pour la vitalité. ALB conserve `/health` et refuse toujours les requêtes sur dépendances ou schéma indisponibles. Les contrôles au démarrage restent inchangés.
- **Ressources / variables :** future révision de tâche ECS uniquement ; `ecs_container_port` reste utilisé, `alb_health_check_path` reste réservé à ALB. Ni ressource créée, ni IAM, redimensionnement, migration ou écriture de données. Aucun nouveau coût structurel attendu.
- **Limitation de débit :** seule la sonde `/health/live`, sans données métier et à coût constant, contourne le throttling Redis. Sans cette exemption, une panne Redis rendrait aussi la sonde de vitalité indisponible. La readiness et les routes métier gardent leurs limites.
- **Déploiement à faire :** publier d'abord une image avec `/health/live`, vérifier `/health` et `/health/live`, puis `terraform plan` dans `infra-aws`, examiner le plan et appliquer seulement après accord. Ne pas pointer une ancienne image vers la nouvelle sonde.
- **Vérifications locales :** test unitaire de vitalité sans dépendance ajouté dans `src/health/health.controller.spec.ts`, tests de readiness conservés. Aucun test de panne AWS ou appareil physique ; validations Terraform consignées dans le journal applicatif.
- **Surveillance après déploiement :** vérifier les cibles ALB, les tâches/redémarrages ECS, latences API et erreurs Redis/PostgreSQL pendant au moins 30 minutes, puis pendant une fenêtre de charge normale. Liveness seule ne garantit pas la disponibilité du service.
- **Retour arrière :** avant de revenir à une ancienne image, rétablir la sonde conteneur `/health` (ancienne définition ECS) ; examiner le plan et suivre la stabilisation. Aucune restauration de données nécessaire.


Les entrées sont classées de la plus récente à la plus ancienne. Elles décrivent le code versionné et les opérations réellement exécutées sur AWS, sans inclure de valeur secrète.

## INFRA-2026-10-10-002 — Correctifs de livraison après audit

- **Autorisation :** demande de mise en place des correctifs sans casser l'existant ; code uniquement, aucun apply, push d'image ou déploiement AWS exécuté.
- **Changements :** tests PostgreSQL/PostGIS isolés activés dans le workflow ; copie de la dernière configuration de la famille ECS et image API fixée au digest ; même révision pour migrations et service. Contrôle de stabilisation vérifiant que le déploiement attendu n'a pas été remplacé par un rollback.
- **Terraform :** circuit breaker ECS avec rollback ; `task_definition` du service pilotée par le workflow après migration. Terraform continue de publier la configuration, que le prochain workflow reprend. Permissions OIDC de lecture des définitions et d'enregistrement des révisions ajoutées, `PassRole` toujours limité aux rôles existants.
- **Ordre impératif :** relire/appliquer les changements IAM/ECS Terraform avant le premier workflow modifié. Après une modification Terraform/SSM, exécuter le workflow pour activer la configuration. Aucune transition financière `prepare` / `activate` réintroduite.
- **Base :** migrations additives 67 (reprises de dépôts FlexPay) et 68 (unicité des nouveaux avis vérifiés). Pas de suppression des données historiques. L'identité RDS d'exécution reste à séparer du compte maître.
- **Coût :** aucune augmentation des tailles ou du nombre de ressources. Les choix de haute disponibilité restent à valider séparément.
- **Retour arrière :** dernière révision saine via ECS ; ne pas annuler les migrations en supprimant des travaux financiers. Les nouvelles protections applicatives cessent si l'ancienne image est remise en service.
- **Guide :** [livraison et limites](../../docs/operations/audit-hardening-2026-10-10.md).

## INFRA-2026-10-10-001 — Staging EC2 à la demande avec Ansible, Docker et Caddy

- **Contexte/autorisation :** usage rare et court, budget privilégié ; choix EC2
  à la demande confirmé par l'utilisateur puis demande explicite d'Ansible,
  Caddy et Docker. La proposition managée de l'entrée précédente est remplacée.
- **État : configuration validée localement, plan revu, pas d'apply AWS.** Lecture
  STS : compte `046374119247` ; aucun EC2 staging et aucun objet state à
  `zwanga/staging/terraform.tfstate` lors du contrôle. Initialisation du backend
  S3 staging et premier plan réel sans verrou distant : **36 créations, 0
  modification, 0 destruction**. Plan final régénéré après adaptation Ansible et
  paramètre write-only : mêmes **36 créations, 0 modification, 0 destruction**.
  Lecture du JSON du plan : cible DNS staging exacte, `t4g.medium`, user-data de
  12 690 octets (sous la limite EC2 de 16 384). Aucun apply n'a été exécuté.
  Aucun secret de production consulté, aucun export RDS lancé, aucune branche,
  variable GitHub, image ECR ou ressource AWS créée par cette préparation.
- **Fichiers :** racine `infra-aws/environments/staging/` désormais indépendante
  (Terraform réseau/stockage/EC2/IAM/contrôleur/SSM), playbooks Ansible et template
  Caddy, helpers Docker/DB et export schema-only, tests Python/PostgreSQL/Terraform.
  `.github/workflows/deploy-staging.yml` remplacé par un workflow manuel uniquement.
  `.gitignore`, garde documentaire, README et ce journal mis à jour. Les ajouts
  antérieurs à `providers.tf`, `database.tf`, `variables.tf` de production sont
  retirés : leurs contenus et le workflow de déploiement production sont inchangés.
- **Architecture/coûts :** un EC2 ARM64 `t4g.medium`, Ubuntu 24.04, gp3 chiffré
  30 GiB, VPC/subnet/IGW dédiés, aucun NAT/ALB/RDS/ElastiCache/EIP. Docker : backend,
  PostgreSQL 18.3 + PostGIS construit en CI ARM64, Valkey 7.2.6, Caddy 2.10.2.
  ECR/S3 privés staging, Lambda ARM64 128 MiB et EventBridge toutes les cinq
  minutes, logs du contrôleur sept jours. Coût socle estimé 2,86 USD/mois éteint,
  3,07 pour 5 h, 3,72 pour 20 h ; budget indicatif 5–8 USD avec petits volumes,
  hors taxes/fournisseurs/traffic/sauvegardes additionnelles. Mode CPU Standard,
  pas de coût Unlimited mais bridage possible. Les images taguées, artefacts et
  backups locaux sont conservés : croissance à surveiller, pas de plafond garanti.
- **Configuration/Ansible :** cloud-init installe Ansible et AWS CLI ; le playbook
  local `configure.yml` gère Docker/Compose, Caddy, permissions et unités systemd.
  SSM exécute `deploy.yml` sans SSH, depuis un bundle publié par la CI sous un SHA
  Git validé. Les images sont immuables et construites avant de démarrer EC2.
  Le premier boot installe puis arrête EC2 ; aucune API ne démarre sans bootstrap.
- **IAM/isolation :** OIDC limité à `GroupeBH/zwanga-api:refs/heads/staging` ; CI
  limitée aux ECR/bucket de releases, contrôleur et document/instance SSM staging.
  Le rôle hôte n'utilise pas la politique SSM standard trop large en lecture de
  paramètres : lecture d'un seul paramètre staging, des artefacts et de ses médias.
  Le contrôleur ne peut démarrer/arrêter que cet EC2, ni modifier d'autre DNS que
  l'enregistrement A exact du staging. Aucun port SSH/DB/cache/API direct public.
  IMDSv2 obligatoire, hop limit 2 pour le SDK AWS dans Docker, aucun accès statique.
- **Paramètres :** `/zwanga-api/staging/integrations`, SecureString JSON `{}` au
  départ, initialisé via `value_wo` (Terraform >= 1.11) sans valeur conservée dans
  le state. La version write-only reste fixée à 1 ; gestion des clés test dans SSM.
  Allowlist des noms ; DB/JWT/AWS/domaine/URL pawaPay non remplaçables.
  pawaPay sandbox et opérations désactivées, FlexPaie non configuré, Didit KYC
  désactivé par défaut. Variables GitHub `STAGING_AWS_ROLE_ARN`, `STAGING_INSTANCE_ID`.
  Mots de passe DB/cache/JWT générés sur disque root-only, pas dans le state.
- **Données :** export explicite du schéma public et des métadonnées de migrations
  dans un snapshot SQL read-only cohérent ; checksum, choix financier et SHA source
  dans le manifeste. Aucun dump complet ni données personnelles. Import refusé
  si données ou base non vide. Rôle propriétaire pour migrations distinct du compte
  API non-superutilisateur. Backup local avant migration, pas de rollback SQL
  automatique ; marqueur empêchant de reprendre une vieille API après échec.
  Fixtures métier et clés externes restent à fournir avant recette fonctionnelle.
- **Disponibilité :** sessions de deux heures, timer local + watchdog AWS (jusqu'à
  cinq minutes de délai), arrêt sur échec CI. Pas d'IP fixe : DNS mis à jour au
  start et neutralisé au stop ; arrêt hors workflow traité au prochain watchdog.
  Aucun redémarrage automatique à l'arrivée d'une requête mobile ; pas de HA ni
  validation équivalente des services managés de production. Interruption de
  staging pendant sauvegarde/migrations ; production hors périmètre.
- **Contrôles :** syntaxe Ansible valide sans exécution de configuration,
  Terraform validate et test simulé après adaptation Ansible réussis. Les **19
  tests Python/PostgreSQL sont verts**, dont export read-only réel puis import
  sur PostgreSQL 18 jetable : aucun compte source copié, métadonnées conservées,
  compte API autorisé en DML mais refusé en DDL, second bootstrap refusé. Cluster
  arrêté et nettoyé. Le test a détecté et permis de corriger la tentative de recréer
  `public` : seule cette entrée TOC est omise, aucune suppression de schéma.
  Lanceur pg_ctl Windows corrigé pour ne pas hériter de pipes bloquants. YAML CI
  et Compose généré valides ; Docker Desktop arrêté, pas de build/recette conteneur
  locale. Garde documentaire normalisée LF et validée ; `git diff --check` réussi.
  Comparaison Git explicite : aucun changement de contenu du workflow de production
  ni de ses fichiers providers/database/variables. Plan final revu ; recette AWS,
  construction des images ARM64 et parcours applicatifs encore non exécutés.
- **Déploiement/rollback :** suivre le README : plan staging revu, apply, premier
  arrêt, publication branche/workflow, variables GitHub, export approuvé et upload
  bootstrap par l'opérateur, clés test, actions bootstrap/deploy et recette mobile.
  Une modification des fichiers invalide le plan précédent. `stop` conserve EBS,
  pas de destruction automatique ; suppression/replacement nécessite une revue
  explicite des sauvegardes, `prevent_destroy` et du volume conservé. Aucune action
  à mener sur ECS/RDS/SSM/state production. Un schéma avancé ne doit pas être rétrogradé.

## INFRA-2026-10-09-001 — Préparation du staging isolé et arbitrage des coûts

> Proposition initiale remplacée par le staging EC2/Ansible de l'entrée du 10 octobre.

- **Date/environnement/statut :** 9 octobre 2026, Africa/Kinshasa ; staging,
  configuration locale préparée, **aucune ressource AWS créée ou modifiée**.
  Même compte `046374119247`, région `eu-central-1` et domaine
  `staging.compute-api.zwanga-app.com` confirmés par l'utilisateur. La préparation
  est ensuite interrompue pour comparer les coûts à sa demande ; ne pas confondre
  cette entrée avec un staging déjà opérationnel.
- **Avant/après local :** la production reste la racine Terraform et le workflow
  `deploy.yml` historiques. Nouvelle racine `environments/staging/{main,variables,
  outputs}.tf`, verrou providers et test `tests/isolation.tftest.hcl`. Réutilisation
  du module commun, clé de state séparée, CIDR distinct, ECS/ECR/RDS/Valkey/SSM/KMS,
  ALB/ACM et bucket privé propres au staging. Le provider OIDC et la zone DNS du
  compte sont réutilisés sans reprendre le rôle CI/CD ni le domaine de production.
- **Fichiers partagés :** `variables.tf`, `providers.tf` et `database.tf` ajoutent
  une allowlist de compte et une version PostgreSQL facultatives, nulles par
  défaut pour conserver le comportement production. `.gitignore` exclut les
  variables et plans locaux staging. `README.md` explique les limites actuelles.
- **CI/CD :** nouveau `deploy-staging.yml`, branche `staging`, variables GitHub
  `STAGING_AWS_REGION`, `STAGING_AWS_ROLE_ARN`, `STAGING_ECR_REPOSITORY`,
  `STAGING_ECS_CLUSTER`, `STAGING_ECS_SERVICE`. Vérification explicite des noms,
  du rôle et du compte avant accès AWS, groupe de concurrence et cache distincts.
  Le contrôle documentaire couvre désormais `deploy*.yml` et la branche staging.
  Aucun paramètre GitHub, branche distante, image ou déploiement créé.
- **Lecture AWS uniquement :** ECS 512 CPU/1024 MiB ARM64, une tâche ; RDS
  PostgreSQL 18.3, `db.t4g.micro`, 20 GiB extensibles à 100, Single-AZ et sept jours
  de sauvegardes ; Valkey 7.2.6 sur un `cache.t4g.micro` ; domaine Route53 et blocage
  public du bucket de production confirmés. Aucune lecture de secrets, d'objets
  S3 ou de données utilisateurs. Aucun `terraform plan` connecté ni `apply`.
- **Sécurité/IAM/données :** nouveaux rôles staging limités à ses préfixes SSM,
  bucket et ressources ECS/ECR ; nouvelles clés JWT et secrets DB/Redis générés
  lors d'un futur apply. Aucun partage de base/cache ou de clé fournisseur avec
  la production. Le service reste à zéro tâche jusqu'au bootstrap. Il manque la
  procédure validée d'initialisation du schéma et des métadonnées de migrations
  sans données personnelles, les clés test et la configuration GitHub. Le guide
  PostgreSQL est utilisé pour cette séparation ; aucun dump/import n'est réalisé.
- **Coûts estimés, pas une facture :** catalogue public AWS consulté le 9 octobre,
  Francfort, 730 heures/mois, paiement à l'usage, hors taxes/crédits/remises et
  consommations externes. Fargate ARM : 0,03725 USD/vCPU-h et 0,00409 USD/GiB-h,
  soit environ 16,58 USD/mois pour la tâche. RDS : 0,019 USD/h, soit 13,87 hors
  stockage. Valkey : 0,0144 USD/h, soit 10,51. ALB : 0,027 USD/h, soit 19,71 hors
  LCU (0,008 USD/LCU-h). Trois IPv4 minimales indicatives : environ 10,95 USD/mois.
  Ajouter stockage RDS/S3, sauvegardes, logs, KMS, trafic et audit. Budget indicatif
  **80–110 USD/mois** pour la copie permanente ; **55–75 USD/mois** pour ECS/RDS
  limités à 8 h × 22 jours avec ALB/Valkey conservés. Ces horaires ne sont pas codés.
- **Alternative discutée, non implémentée :** un Lightsail Linux 4 Go/2 vCPU/80 Go
  coûte 24 USD/mois avec IPv4 incluse ; prévoir environ **30–40 USD/mois** avec un
  petit volume de sauvegardes/S3. Backend, PostgreSQL et Valkey en conteneurs sur
  un serveur unique : parité applicative visée, mais pas de parité ECS/RDS/ElastiCache
  ni de validation identique du réseau, des permissions et déploiements managés.
  Ne pas mutualiser la base de production pour économiser. RDS peut être arrêté,
  mais redémarre automatiquement après sept jours et son stockage reste facturé.
- **Sources tarifaires :** [Fargate](https://aws.amazon.com/fargate/pricing/),
  [RDS PostgreSQL](https://aws.amazon.com/rds/postgresql/pricing/),
  [ElastiCache](https://aws.amazon.com/elasticache/pricing/),
  [ALB](https://aws.amazon.com/elasticloadbalancing/pricing/),
  [IPv4](https://aws.amazon.com/vpc/pricing/),
  [Lightsail](https://aws.amazon.com/lightsail/pricing/).
- **Validation :** `terraform fmt` et `terraform validate` staging réussis, avec
  avertissement attendu de backend ignoré dans le module enfant : seul le backend
  de la racine staging est utilisé. Accès au registre providers indisponible depuis
  WSL ; initialisation hors backend avec les versions déjà installées (AWS 6.58.0,
  random 3.9.0). Premier test simulé : défaut de valeur inconnue pour le bucket,
  corrigé en utilisant son nom déterministe ; recontrôle réussi (**1 test simulé,
  0 échec**). Syntaxe YAML du workflow staging et `git diff --check` également
  validés. Ni pipeline GitHub ni parcours applicatif staging exécutés.
- **Déploiement ultérieur :** choisir le budget/architecture, finaliser et tester
  bootstrap et configuration de test, initialiser exclusivement la racine staging
  avec son backend S3, revoir un plan ne visant que les nouvelles ressources,
  approuver les coûts, appliquer, initialiser la base, fournir les secrets test,
  configurer `STAGING_*`, puis démarrer une tâche et vérifier HTTPS/OTP/KYC/paiements
  sandbox/notifications de test. Les clés réellement utilisables et les callbacks
  de fournisseurs doivent être explicitement configurés avant de tester leurs flux.
- **Surveillance/retour arrière :** surveiller budget, CPU/mémoire, erreurs HTTP,
  connexions DB/cache, logs et absence d'appels fournisseurs de production. Avant
  tout apply, abandonner cette préparation locale n'exige aucune action AWS. Après
  création future, couper seulement le service staging ne supprimera pas la facture
  ALB/RDS/Valkey ; toute destruction et sauvegarde nécessitera une revue de ses
  protections, uniquement dans son state, jamais dans celui de production.

## INFRA-2026-10-08-007 — Conservation KYC sans expiration, préparée localement

- **État : code local validé, 8 octobre 2026, Africa/Kinshasa ; aucun changement AWS.** L'utilisateur a choisi une conservation indéfinie après l'entrée 006. Aucun Terraform, CI/CD, IAM, secret, `.env` réel, tâche ECS ou configuration du dispatch modifié.
- Avant/après : la durée positive était obligatoire ; `DIDIT_KYC_ARCHIVE_RETENTION_DAYS=0` signifie désormais aucune expiration liée à l'âge. Vide/absent reste refusé. Les trois exemples d'environnement utilisent `0`, mais `DIDIT_KYC_ARCHIVE_ENABLED=false` est conservé et les hôtes restent à renseigner.
- Code/données : migration complémentaire `1780000062000-KycEvidenceIndefiniteRetention`, ajoutée à l'index sans modifier la 61. Rend `expiresAt` nullable via une opération de métadonnées transactionnelle, verrou limité à 5 s et requête à 15 s, sans réécrire les dossiers existants. Politique, file, capture et tests adaptés à `NULL`. Aucun changement de verdict KYC ou de notification.
- Disponibilité/confidentialité : les archives sans échéance restent accessibles aux admins autorisés, avec audit. Suppression admin ou suppression du dossier/compte = révocation immédiate et purge asynchrone inchangée. Les permissions S3 de l'entrée 006 restent requises, même sans expiration. La conservation chez Didit et les sauvegardes ne sont pas modifiées ; vérifier qu'aucune règle lifecycle ne supprime le préfixe indépendamment de l'application.
- Déploiement à faire : appliquer 61 puis 62 par la procédure habituelle avant activation ; déployer le backend, contrôler stockage privé/IAM/hôtes, faire la recette Didit/S3 et adapter l'information des utilisateurs. Ajouter la valeur `0` à SSM puis remplacer les tâches ECS selon le flux habituel ; aucun import ni déploiement n'a été effectué ici.
- Coûts : conservation S3 susceptible de croître sans borne temporelle et lectures/purges à surveiller ; aucun nouveau service ni coût cloud engagé par cette intervention, aucune estimation tarifaire faite.
- Validation : 86 tests KYC ciblés, 13 tests PostgreSQL 18 jetable et compilation réussis ; cluster arrêté/nettoyé. Tests couvrant l'absence de purge par âge, les suppressions admin/compte et la préservation des anciennes échéances. Pas de suite globale relancée, de plan/apply/validate Terraform, de push réel ou de recette native.
- Surveillance/retour arrière : surveiller volumes S3, échecs de capture/purge et accès admin. Désactiver la collecte conserve les purges demandées ; ne pas revenir à l'ancien code pour lire des échéances nulles, ni forcer un `down`. Revenir à une durée positive ne modifie que les nouvelles archives : changement des anciennes durées à traiter séparément et explicitement. Documentation : [guide Didit](../../docs/finance/kyc-didit-integration.md#8-octobre-2026--archivage-privé-des-justificatifs-didit).

## INFRA-2026-10-08-006 — Archivage privé des justificatifs KYC, préparé sans activation AWS

- **État : code local uniquement, 8 octobre 2026, Africa/Kinshasa.** Aucun déploiement, appel Didit/S3, migration RDS, push, modification IAM/Terraform/CI/CD ou crédit réel. Les changements de dispatch de l'entrée 005 sont conservés sans intervention.
- Avant : stockage du verdict Didit et résumé technique seulement ; médias externes non archivés. Après : migration `1780000061000-KycEvidenceArchive`, file SQL et audit, worker NestJS, routes admin authentifiées et copies normalisées privées dans `kyc/evidence/*`. Les endpoints mobiles et la validation KYC restent compatibles.
- Modifications : `src/users/kyc-evidence/*`, intégrations `didit-kyc.service.ts` / `admin.service.ts` et modules, migration/index, tests et exemples `.env.example`, `.env.docker.example`, `.env.production.example`. Aucune valeur de `.env` réel consultée ou modifiée.
- Nouveaux paramètres runtime facultatifs tant que la fonctionnalité reste éteinte : `DIDIT_KYC_ARCHIVE_ENABLED=false`, `DIDIT_KYC_ARCHIVE_RETENTION_DAYS` (à décider), `DIDIT_KYC_MEDIA_HOSTS` (hôtes exacts vérifiés). Réutilisation des variables Didit KYC, région et bucket existantes. Aucun nouvel identifiant AWS statique ni nouvelle dépendance.
- IAM/stockage : bucket privé et blocage public à vérifier avant activation ; chiffrement SSE-S3 AES256 explicite, clés immuables, aucun accès S3 direct exposé aux clients. Ajouter après revue `s3:ListBucketVersions` sur le bucket avec condition de préfixe `kyc/evidence/*`, et `s3:DeleteObjectVersion` sur les objets de ce préfixe. La purge énumère et supprime les versions/markers de chaque clé exacte ; les permissions actuelles Get/Put/Delete ne suffisent pas. Ces permissions n'ont pas été ajoutées automatiquement. Object Lock, lifecycle, réplication et sauvegardes doivent être examinés selon la durée choisie.
- Données/disponibilité : migration transactionnelle avec délais bornés et index de file ; aucune réécriture des anciens KYC ou données financières. Les téléchargements sont hors transaction, erreurs réseau reprises sans retirer l'approbation. La suppression d'un dossier invalide immédiatement l'accès, mais l'effacement S3 est asynchrone et surveillé ; références conservées en cas d'échec. La suppression des données chez Didit reste une procédure distincte.
- Coûts futurs : stockage/requêtes S3, lecture d'une décision Didit et téléchargements, CPU de normalisation et audit RDS ; aucun tarif chiffré ni gratuité supposée. Aucun coût cloud engagé pendant cette intervention.
- Déploiement prévu : sauvegardes/préconditions, migration 61 via procédure habituelle, backend avec collecte désactivée, contrôle du bucket/IAM et recette synthétique, décision de conservation/information des utilisateurs, puis ajout des paramètres validés et remplacement des tâches ECS. Ne pas activer sans confirmer les hôtes et la purge effective. Aucun apply ni plan Terraform nécessaire pour les seuls fichiers applicatifs ; une éventuelle extension IAM doit suivre une revue distincte.
- Surveillance : files `pending`/`failed`/`partial`, échéances, `ARCHIVE_PURGE_FAILED`, volumes/latences S3 et journal des accès admin. Régression à vérifier : même approbation KYC, même notification et même unicité du bonus. Retour arrière fonctionnel : remettre la collecte à `false` tout en gardant le worker de purge ; pas de `migration:revert` destructeur ni promesse d'effacement immédiat des sauvegardes.
- Documentation métier et recette : [intégration Didit](../../docs/finance/kyc-didit-integration.md#8-octobre-2026--archivage-privé-des-justificatifs-didit). Les vérifications locales ne remplacent pas une recette Didit/S3 autorisée.
- Validation locale : compilation backend réussie ; suite complète exécutée avec 1 491 tests réussis, 176 ignorés et 138 suites réussies ; puis 81 tests KYC ciblés après les derniers ajustements de concurrence et purge S3 ; 9 tests PostgreSQL 18 jetable réussis, cluster arrêté et supprimé après tests. Pas d'apply ni validate Terraform (aucun fichier Terraform modifié). Aucun fichier OTP ou script dispatch concurrent modifié par ce travail.

## INFRA-2026-10-08-005 — Activation des propositions au conducteur proche

### Contexte, autorisation et état initial

- Production, 8 octobre 2026 ; activation lancée à 07:56, fuseau Africa/Kinshasa.
  Statut final : **appliqué, service stable et configuration runtime vérifiée**.
  Opération autorisée dans la
  conversation après confirmation que les notifications iOS restaient standard.
- Le service utilisait la révision ECS 13 sans référence au paramètre
  `DRIVER_DISPATCH_ENABLED`. Le code et la sonnerie pouvaient être à jour sans
  que le flux de propositions ciblées soit actif. Les annonces générales
  `trip_request` conservent volontairement le son standard.
- Le contrôle de l'archive iOS 1.0.16 (134), documenté côté mobile, avait confirmé
  le WAV embarqué de 29 secondes. L'activation serveur ne démontre pas à elle
  seule sa lecture acoustique sur l'iPhone signalé.

### Changements appliqués et fichiers

- Création du seul paramètre runtime `DRIVER_DISPATCH_ENABLED` dans SSM, de type
  `SecureString`, avec la clé KMS applicative existante. Sa valeur n'est pas
  reproduite dans ce journal. Aucun import global de fichier d'environnement.
- Nouvelle révision ECS **14**, copiée de la **13**, ajoutant la référence à ce
  paramètre sur le conteneur API. Image applicative, sidecar, rôles IAM, réseaux,
  ports et dimensionnement conservés ; pas de reconstruction Docker.
- Service `zwanga-api-production-api` mis à jour vers cette révision. Déploiement
  progressif existant : minimum sain 100 %, maximum 200 %. Pas de `terraform apply`
  global, de modification du CI/CD ou d'activation du déploiement financier.
- `infra-aws/scripts/check-driver-dispatch.cjs` : contrôle exécuté dans l'image
  backend sans lancer Nest ni ses tâches planifiées. Une connexion PostgreSQL
  TLS vérifiée, session et transaction en lecture seule, délais bornés. Vérifie
  colonnes, index, migrations et code de présence automatique. Simule le transport
  Expo pour contrôler le son et les catégories, sans envoyer de notification.
- `infra-aws/scripts/invoke-driver-dispatch-preflight.ps1` : lance ce contrôle dans
  une tâche Fargate temporaire utilisant les mêmes accès réseau et références SSM.
  Refuse un service instable ou un tag d'image différent de l'image active.
- `infra-aws/scripts/enable-driver-dispatch.ps1` : exige le résultat positif de la
  tâche de contrôle et le même digest d'image ; refuse d'écraser un paramètre déjà
  présent ou une configuration concurrente. Sauvegarde les métadonnées de retour
  arrière dans un dossier temporaire, crée le paramètre, enregistre la révision
  puis déclenche le déploiement. Ne pas relancer aveuglément après une erreur
  partielle : inspecter les étapes déjà accomplies.

### Vérifications réellement effectuées

- Avant activation : service stable, tâche saine, tag ECR `latest` identique au
  digest de la tâche active. Le contrôle Fargate utilise ce même digest.
- Contrôle runtime avant activation réussi : schéma et index requis présents,
  toutes les migrations connues de l'image déjà appliquées, code de présence
  automatique présent ; serializer Expo compilé correct pour les capacités v0/v2,
  réservations et invitations ciblées, annonces générales conservées standard.
  Le conteneur de contrôle est sorti avec le code 0 ; aucune migration exécutée.
- Après lancement : santé HTTPS `/health` = 200 ; nouvelle tâche avec les mêmes
  digests API et sidecar que l'ancienne. Révision 14 `COMPLETED`, une tâche
  `RUNNING/HEALTHY`, aucune en attente ni en échec de démarrage ; cible ALB saine.
- Comparaison des paramètres des révisions : un seul ajout, une référence SSM
  dans `containerDefinitions[0].secrets`. Aucun autre paramètre runtime modifié.
- Deuxième contrôle Fargate après stabilisation : conteneur API sorti avec le
  code 0 ; activation chargée confirmée, contrôles schéma/migrations/code/payload
  de nouveau positifs. Deux tâches de contrôle au total, toutes deux arrêtées.
- Échantillon des journaux post-déploiement : pas d'erreur liée explicitement au
  composant ou aux routes du dispatch dans les 300 entrées consultées. Des erreurs
  du composant `WelcomeBonusService` subsistent et existaient aussi sur la révision
  précédente ; elles ne sont pas corrigées par cette activation. Ne pas interpréter
  la santé ECS comme une absence générale d'erreurs applicatives.
- Syntaxes JavaScript/PowerShell vérifiées. Aucun compte réel, réservation,
  acceptation ou paiement créé pour tester. Pas de validation acoustique iPhone.
- Contrôle documentaire `check-infra-documentation.sh HEAD WORKTREE` et
  `git diff --check` réussis. Les scripts opérationnels n'introduisent aucune
  nouvelle dépendance. Pas de compilation mobile ni de nouvelle bêta publiée.

### Exploitation, impacts et retour arrière

- Procédure utilisée : lancer `invoke-driver-dispatch-preflight.ps1`, attendre la
  sortie réussie du conteneur API et vérifier le résultat CloudWatch dédié, puis
  lancer `enable-driver-dispatch.ps1 -PreflightStatePath <fichier retourné>`.
  Surveiller ensuite ECS, ALB, `/health` et les erreurs du dispatch.
- Le paramètre suit la découverte SSM existante de `infra-aws/ssm.tf` : le prochain
  plan Terraform doit conserver sa référence. La mise à jour ECS manuelle doit
  être prise en compte avant tout apply ultérieur. Le workflow historique avec
  l'image `latest` reste utilisable ; aucun épinglage permanent du tag ajouté.
- IAM, certificats, routage, secrets existants et données métier inchangés.
  L'activation concerne les nouvelles demandes immédiates ; aucune conversion
  rétroactive des demandes générales. Les réservations publiées et leurs alertes
  restent indépendantes de ce drapeau. Les contrôles d'identité, véhicule,
  proximité, position récente, conducteur occupé et compatibilité push subsistent.
- Coûts : paramètre SSM supplémentaire, tâche(s) de contrôle Fargate éphémères et
  chevauchement temporaire de deux tâches pendant le rolling deployment ; aucun
  nouveau service permanent ni redimensionnement. Impact financier non mesuré.
- Retour arrière initial : remettre le service sur `zwanga-api-production-api:13`
  et attendre sa stabilité. Cette révision ne référence pas le paramètre ; ne pas
  supprimer de lignes SQL ni de propositions pour revenir en arrière. Si des
  propositions réelles ont déjà été émises, examiner leur état et les laisser
  terminer/expirer selon le parcours existant ; le retour arrière n'annule pas
  automatiquement les engagements déjà pris. Pour un retrait durable, désactiver
  ensuite le paramètre SSM et redéployer de façon contrôlée, afin d'éviter une
  réactivation au prochain plan Terraform. Ne pas utiliser la révision 13 si de
  nouveaux changements applicatifs/configurations ont été déployés entre-temps.

### Recette restante sur appareils

Rouvrir les apps passager et conducteur pour rafraîchir le statut serveur,
enregistrer les actions push et obtenir une position récente du conducteur.
Verrouiller l'iPhone du conducteur puis créer une **nouvelle** demande avec départ
« Maintenant », proche et compatible avec son véhicule. Vérifier la proposition
ciblée, le son, Accepter/Refuser et l'arrêt à l'ouverture ; refaire séparément une
réservation publiée. Les valeurs par défaut du code sont conservées : réponse
30 secondes, rayon 5 km, position utilisable pendant 5 minutes. Une position trop
ancienne, un conducteur occupé ou inéligible empêchent normalement la proposition.
Le contrôle serveur positif ne prouve ni la livraison APNs ni l'audibilité iOS.

## INFRA-2026-10-08-004 — Plafond cash cumulatif, sans changement du pipeline

- Préparé localement : migration applicative `1780000060000-CumulativeCashDebtLimit`, déclarée dans l'index TypeORM, et règles API associées. Aucune modification de workflow, Terraform, IAM, SSM ou ressource ; aucune action AWS.
- La dette cash autorisée est cumulée par conducteur : 25 jetons au total, et non par réservation. Les publications explicites incompatibles sont refusées ; les publications anciennes aux modes implicites conservent leurs autres modes sans cash. Les réservations déjà acceptées restent terminables.
- Migration transactionnelle, délais bornés, corps de fonctions vérifiés et verrous existants conservés ; aucun recalcul historique, solde ou notification passée modifié. Le `down` refuse l'annulation financière ; privilégier une correction en avant.
- Le contrôle de capacité à la publication fonctionne aussi en mode préparé. **Le drapeau `financial_rollout.enabled` n'est pas activé** : si faux, les réservations/prélèvements/régularisations cash restent inactifs. Contrôler son état effectif avant de considérer le flux actif ; ne pas le basculer pendant la coexistence avec un backend incompatible. Le workflow historique reste inchangé et ne le bascule pas.
- Déploiement prévu : migration via la procédure existante puis backend, et distribution de la mise à jour mobile pour le grisement et les nouvelles explications. Surveiller migrations, erreurs `CASH_DEBT_OUTSTANDING`/`CASH_COMMISSION_INSUFFICIENT` et finances après déploiement. Les limites de rolling deployment décrites dans l'entrée 002 restent applicables.
- Détails, invariants et tests : [journal financier](../../docs/finance/CHANGELOG.md#2026-10-08--tolérance-cash-cumulée-utilisable-tant-que-la-dette-reste-dans-les-25-jetons). Aucun accès RDS, paiement, notification réelle ni serveur applicatif lancé.
- Contrôles locaux finaux : 345 tests backend ciblés et 104 tests PostgreSQL isolés réussis (respectivement 8 et 3 ignorés), 49 tests mobile réussis, compilation backend et TypeScript mobile valides. Le cluster de test a été arrêté/nettoyé automatiquement. Aucun workflow ou fichier Terraform modifié.

## INFRA-2026-10-08-003 — Texte du bonus conducteur, sans modification du CI/CD

- Préparé localement, non déployé : migration applicative `1780000059000-DriverWelcomeBonusCopy`, enregistrée dans `src/database/migrations/index.ts`, et copie des notifications ORM. Le pipeline historique et tous les fichiers Terraform sont inchangés.
- Nouveau texte : « 5 000 FC vous sont offerts sous forme de jetons Zwanga pour vous permettre de payer votre abonnement Pro ». La fonction SQL conserve son crédit de 50 PTS, son éligibilité et sa déduplication ; seule la copie conducteur change. Pas de recrédit ni de renvoi aux bénéficiaires existants, pas de modification des notifications déjà stockées.
- Déploiement prévu : build, migrations TypeORM via le workflow existant, puis redéploiement de l'application. Aucune ressource, permission, variable SSM ou prestation payante ajoutée. Aucun apply, accès RDS, push ou déploiement AWS réalisé.
- La migration borne les délais et refuse une forme de fonction inconnue ; surveiller ses logs, le prochain bonus et l'unicité de sa notification. Son `down` restaure le texte futur uniquement, sans annuler de crédit ; ne pas annuler les migrations financières antérieures. Les limites du pipeline historique décrites ci-dessous restent valables.
- Validation et détails métier : [journal financier](../../docs/finance/CHANGELOG.md#2026-10-08--bonus-de-bienvenue-conducteur-présenté-en-fc-pour-pro).
- Contrôles locaux : 64 tests unitaires ciblés et 95 tests PostgreSQL 18 isolés réussis, 3 diagnostics ignorés ; compilation réussie, CI/CD et Terraform confirmés inchangés. Aucun serveur applicatif démarré.

## INFRA-2026-10-08-002 — Retour au CI/CD et à l'infrastructure antérieurs

### Contexte et statut

- Date : 8 octobre 2026, Africa/Kinshasa. Demande explicite de l'utilisateur : retirer les modifications de transition et revenir au CI/CD et à l'infrastructure existants.
- **Appliqué au dépôt uniquement.** Aucun appel AWS, apply, déploiement, changement GitHub distant, migration, écriture financière ou notification réelle effectué pendant cette intervention.
- Référence retenue : `6a45121` (5 octobre 2026), dernier commit avant les modifications CI/CD/Terraform de `cb271cf`. Les changements applicatifs de ce dernier ne sont pas annulés.
- Avant : publication par digest, épinglage de secours, préparation/remplacement/activation et contrôles des anciennes tâches. Des fichiers staging non suivis subsistaient aussi de la préparation précédente ; ce staging n'avait pas été provisionné.
- Après : pipeline historique sur `release`, tags du commit et `latest`, tâche de migrations TypeORM puis `force-new-deployment` et attente de stabilité. Aucun workflow staging restant.

### Fichiers et ressources

| Fichier | Modification |
| --- | --- |
| `.github/workflows/deploy.yml` | Restauration exacte de `6a45121`, sans les phases de transition ajoutées. Tests, build, contrôle documentaire, OIDC, runner ARM64, migrations et attente ECS historiques conservés. |
| `infra-aws/ecs.tf` | Restauration exacte : retrait du circuit breaker et de l'exception `ignore_changes = [task_definition]` ajoutés pour la transition. |
| `infra-aws/oidc.tf` | Restauration exacte : retrait des permissions ajoutées pour l'enregistrement des révisions, la lecture des définitions et l'inspection des anciennes tâches. Permissions historiques conservées. |
| `infra-aws/scripts/deploy-resilient.cjs`, `src/database/deployment-transition.spec.ts` | Suppression de l'orchestrateur abandonné et de ses tests, qui l'importaient. Récupérables dans l'historique Git (`cb271cf`). |
| `.github/workflows/deploy-staging.yml`, `infra-aws/scripts/deploy-staging.cjs`, fichiers source de `infra-aws/environments/staging/`, `infra-aws/tests/staging-isolation.tftest.hcl`, `src/database/staging-deployment.spec.ts` | Suppression des nouveaux fichiers staging locaux non suivis, désormais abandonnés ; aucun state, ressource AWS ou fichier de données supprimé. Ces fichiers non committés ne sont pas récupérables par Git. |
| `infra-aws/README.md`, présent journal | Retour à la procédure historique, ajout des limites actuelles et conservation de l'historique des décisions. |

Le reste des fichiers CI/CD et Terraform suivis était déjà identique à `6a45121`.
Aucune variable, valeur SSM, clé, base, bucket, DNS, VPC, cache ou image ECR modifié
sur AWS. Les secrets ne sont ni lus ni copiés. Les migrations, bonus, commissions,
notifications, KYC, OTP et autres fonctionnalités applicatives sont conservés.

### Impacts et limites

- Disponibilité : retour aux migrations exécutées pendant que l'ancienne application peut encore fonctionner, puis rolling deployment historique. Plus de vérification ajoutée de l'arrêt effectif de toutes les anciennes tâches ni d'image de secours épinglée. Le tag `latest` redevient mutable.
- Données : aucun rollback SQL. La migration `1780000056000` et le mécanisme d'activation financier restent dans le backend. Sans commissions cash existantes, cette migration initialise la politique en attente ; le pipeline historique n'appelle plus l'activation. Le contrôle `/health` accepte un schéma préparé : un CI vert ne prouve donc pas l'activation des nouveaux contrôles cash ni de l'index push différé.
- Définition ECS : si les phases de transition avaient déjà été exécutées hors de cette intervention, un service pointant vers un digest ne suivrait pas automatiquement le nouveau `latest`. Vérifier l'image réellement référencée avant relance ; aucune hypothèse sur l'état AWS réel n'est présentée comme vérifiée.
- IAM : les permissions supplémentaires de transition sont retirées du code ; elles ne sont pas retirées automatiquement du compte AWS. Terraform reprend la gestion de `task_definition` lors d'un éventuel apply.
- Coûts : aucun changement réel ; aucune nouvelle stack staging provisionnée. Le coût temporaire des tâches de migration et du rolling deployment historique reste possible lors d'un futur déploiement.

### Déploiement, surveillance et reprise

1. Relire le diff et vérifier la définition ECS, la disponibilité des sauvegardes RDS et l'état du schéma/activation avant une publication en production.
2. Si des changements Terraform de transition avaient effectivement été appliqués, exécuter un plan et le faire approuver avant tout apply ; ne pas appliquer un ancien plan enregistré. Ne pas détruire de stack ni modifier le state pour revenir au workflow historique.
3. Publier sur `release` uniquement après ces vérifications. Le workflow est revenu au format demandé, pas à un backend antérieur et pas à un schéma antérieur.
4. Surveiller les logs de migrations, événements ECS, cibles ALB et `/health`, puis vérifier les parcours financiers, l'état des contrôles cash et les notifications après déploiement.
5. Une reprise du mécanisme de transition nécessiterait une décision distincte et une restauration coordonnée des fichiers depuis Git après contrôle de l'état réel. Ne pas revenir à un ancien backend incompatible ni exécuter `migration:revert` sur l'historique financier.

### Validation locale

- Égalité avec `6a45121` vérifiée pour le workflow et les deux fichiers Terraform restaurés ; README initialement restauré puis complété par les avertissements ci-dessus.
- Les configurations CI/CD et Terraform suivies sont identiques à `6a45121` ; seuls le README et ce journal diffèrent dans ces répertoires pour documenter le retour.
- YAML des workflows et syntaxe bash de leurs commandes valides ; aucune référence restante aux orchestrateurs supprimés dans le code actif.
- `terraform fmt -check ecs.tf oidc.tf` et `terraform validate` réussis dans WSL, sans plan connecté à AWS.
- `npm run build` réussi. `npm test -- --runInBand` : 132 suites et 1 373 tests réussis ; 7 suites / 157 tests ignorés, dont les tests PostgreSQL nécessitant une activation explicite. Aucun test de déploiement réel ni vérification de l'état AWS.
- `git diff --check` et contrôle documentaire `check-infra-documentation.sh HEAD WORKTREE` réussis.

## INFRA-2026-10-07-001 — Déploiement financier en phases, images immuables et reprise

- **Entrée historique : orchestration CI/CD et changements Terraform annulés le 8 octobre 2026 ; voir `INFRA-2026-10-08-002`.** Le code/migrations applicatifs de cette transition n'ont pas été supprimés.
- **Statut : code local seulement.** Aucun `terraform apply`, déploiement ECS, changement SSM, migration RDS, crédit ou push réel pendant cette intervention.
- Problème : l'ancien workflow installait les contrôles cash avant de remplacer les serveurs, et réutilisait `:latest`. Un service stable pouvait aussi être une ancienne version rétablie par ECS.
- Fichiers : `.github/workflows/deploy.yml`, `infra-aws/scripts/deploy-resilient.cjs`, `ecs.tf`, `oidc.tf`, migration `1780000056000`, commandes `financial-rollout-cli` et tests associés. Les bonus, transferts, commissions sur toutes origines et autres évolutions applicatives sont conservés.
- Séquence : (1) vérifier le service sain et son digest actuel ; (2) épingler une révision de secours au digest réellement exécuté ; (3) préparer le schéma atomiquement avec les contrôles cash en attente lors d'une première transition ; (4) déployer la nouvelle image par digest ; (5) vérifier la définition cible, les conteneurs sains et l'arrêt effectif des anciennes tâches, y compris celles en drainage ; (6) activer la politique financière dans une transaction distincte. L'activation n'est pas un endpoint public.
- Publication ECR : tag de commit conservé, `:latest` n'est plus écrasé. Un échec de l'étape d'épinglage ne déclenche pas de rollback vers une image mutable. Le remplacement suivant utilise le circuit breaker ECS avec rollback vers la révision épinglée. Après activation, un rollback vers un serveur ancien pré-contrat est interdit ; une version compatible et une correction en avant sont nécessaires.
- Terraform active le circuit breaker et ignore les révisions applicatives `task_definition` du service, désormais gérées par CI. Il continue à produire le modèle d'infrastructure de la famille. **Le workflow lit ce dernier modèle avant de créer ses révisions**, donc les nouveaux noms SSM, variables, ressources et sidecars définis par Terraform sont conservés au prochain déploiement ; l'image de secours conserve, elle, la configuration réellement en service.
- IAM : ajout de `RegisterTaskDefinition` limité à la famille applicative, `DescribeTaskDefinition` avec `Resource=*` (pas de portée ressource supportée), et `ListTasks` limité par condition au cluster. Les permissions `RunTask`, `DescribeTasks` et `PassRole` existantes restent bornées. Référence : [autorisations ECS](https://docs.aws.amazon.com/service-authorization/latest/reference/list_ecs.html).
- **Prérequis avant fusion/déploiement sur `release` :** exécuter et relire un plan Terraform, puis appliquer les changements IAM/ECS voulus. Ne pas exécuter en parallèle un autre déploiement manuel/Terraform de l'application. Le premier déploiement comporte un remplacement supplémentaire pour épingler l'ancienne image ; prévoir la capacité temporaire de deux tâches et les tâches de migration/activation. Pas de nouvelle ressource permanente ou secret requis.
- Échec/reprise : si préparation échoue, l'ancien code reste en service (son image a pu être épinglée) ; si ECS revient à l'ancien serveur, le workflow échoue sans activer ; si une ancienne tâche peut encore exécuter du code, activation refusée. Un arrêt/cancel du workflow peut laisser `prepared` : relancer le workflow pour terminer, sans appliquer directement l'activation tant que l'absence des anciens serveurs n'est pas établie. Si des commissions existent déjà avec un serveur non marqué compatible, le précontrôle refuse le déploiement automatique et exige une reprise coordonnée.
- Vérifications locales : `terraform validate` réussi dans WSL, tests AWS simulés et PostgreSQL 18 jetables, compilation backend. Pas de plan connecté à AWS ni essai réel de circuit breaker. La santé applicative vérifie aussi le schéma financier, mais ne remplace pas une recette métier sur staging.
- Référence du mécanisme de rollback : [circuit breaker ECS](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/deployment-circuit-breaker.html). Le retour arrière automatique du code n'annule jamais les écritures financières.

## INFRA-2026-09-21-001 — Rotation du mot de passe FlexPaie payout en production

- Opération autorisée par l'utilisateur le 21 septembre 2026 ; région `eu-central-1`, compte `046374119247` ; statut : secret mis à jour, rolling deployment terminé et service sain.
- Source : uniquement `FLEXPAY_PAYOUT_PASSWORD` du fichier local `.env.production`, renseigné par l'utilisateur. Aucun autre paramètre de ce fichier importé ; aucune valeur secrète affichée, placée en argument de commande ou enregistrée dans ce journal.
- Authentification préalable auprès de l'URL payout de production référencée dans SSM : HTTP 200, succès métier et jeton avec durée de validité positive. Aucun appel `/pay` ni retrait de test déclenché.
- SSM : `/zwanga-api/production/env/FLEXPAY_PAYOUT_PASSWORD` passé de la version `1` à `2`, type `SecureString`, clé `alias/zwanga-api-production-application` conservée ; relecture comparée en mémoire à la valeur locale avec succès.
- ECS : `force-new-deployment` de `zwanga-api-production-api` dans `zwanga-api-production-cluster` à 12 h 00 min 56 s, heure de Kinshasa ; déploiement `ecs-svc/0817787192160772986`. Définition `zwanga-api-production-api:11` conservée ; digest applicatif vérifié identique avant relance : `sha256:7ace0e733127e9bb63d594676360b325ea2ed09ec233fe489e66aef4973c1f06`.
- Disponibilité : stratégie rolling, minimum sain 100 %, maximum 200 % ; l'ancienne tâche reste disponible pendant le démarrage de la nouvelle. Les connexions persistantes peuvent se reconnecter lors du retrait de l'ancienne tâche.
- Aucun changement de code applicatif, IAM, réseau, Terraform ou schéma de base ; aucun solde modifié par cette opération. Coût temporaire du chevauchement des tâches ECS, sans nouvelle ressource permanente.
- Validation finale : déploiement ECS `COMPLETED` et service stable à 12 h 03 min 26 s, heure de Kinshasa ; une tâche `RUNNING`, zéro tâche en attente. Nouvelle tâche `fa178d95b2fb4368b71e05df715dcef1` démarrée à 12 h 01 min 44 s, conteneur API `HEALTHY`, digest conservé ; ancienne tâche retirée du trafic. Cible ALB `healthy` et `https://compute-api.zwanga-app.com/health` en HTTP 200 avec API, base et Redis `ok`.
- Contrôle des logs de démarrage : aucune erreur d'authentification payout ni erreur fatale détectée. Une erreur `ECONNREFUSED 127.0.0.1:2000` du collecteur de traces a été relevée au démarrage ; elle n'a pas bloqué la santé API ni la stabilisation ECS. Ne pas assimiler le contrôle d'authentification préalable à un retrait de bout en bout : aucun transfert de test réalisé.
- Validation locale de la documentation : `git diff --check` réussi et contrôle `check-infra-documentation.sh HEAD WORKTREE` réussi (aucune modification de configuration d'infrastructure versionnée, hors documentation).
- Retour arrière : ne pas supprimer le paramètre ; ne rétablir une ancienne valeur que si elle reste acceptée par FlexPaie, puis relancer ECS. Le retour à une ancienne définition de tâche ne restaure pas la valeur SSM ; aucune restauration automatique de l'ancien mot de passe.

## INFRA-2026-09-19-001 — Validation locale des retraits de jetons achetés

- Référence : `FIN-WALLET-005`, suite de `INFRA-2026-09-18-001` ; opérateur : développement backend/mobile ; statut : validation locale, aucune action AWS exécutée.
- Durcissement des anciennes recharges : une réussite locale sans preuve de vérification complète ne crée pas de nouveaux jetons retirables ; recontrôle prestataire lors d'une vérification de statut.
- Validation : 743 tests backend et 54 tests mobiles ciblés réussis, TypeScript backend/mobile sans erreur ; 3 tests de migration réussis séparément sur PostgreSQL local temporaire. Aucun secret de production ni RDS utilisé dans ces tests.
- Aucun changement IAM, Terraform ou ressource AWS, ni nouvelle variable au-delà du commutateur documenté le 18 septembre. Coûts AWS inchangés par cette intervention.
- Déploiement et retour arrière : suivre la procédure coordonnée de l'entrée précédente ; arrêter les écrivains anciens avant migration, garder `WALLET_WITHDRAWALS_ENABLED=false` jusqu'à validation prestataire/staging. Pour désactiver, fermer les nouvelles demandes sans arrêter les callbacks et la réconciliation. Ne pas supprimer l'historique financier ni revenir à un backend ignorant la ventilation.

## INFRA-2026-09-18-001 — Retrait des jetons achetés, activation contrôlée

### Métadonnées et contexte

- Date : 18 septembre 2026 ; opérateur : développement backend/mobile.
- Référence : `FIN-WALLET-005` ; cible : ECS/RDS/SSM production ; statut : code local, déploiement planifié, non exécuté.
- Avant : achats et fidélité mélangés dans un solde sans ventilation ; pas de retrait d'achats. Revenus conducteur et parrainage déjà séparés.
- Objectif : retirer les achats prouvés, jamais la fidélité, en conservant l'origine après usage/transfert/remboursement.

### Code, configuration et ressources

- Migration `1780000038000` : ventilation disponible/réservée, origine des écritures, table des retraits, contraintes et clés uniques. Backfill conservateur des achats vérifiés ; soldes totaux inchangés.
- API de retrait authentifiée avec KYC, réservation et réconciliation ; client FlexPaie payout existant. Callback de recharge toujours vérifié.
- Nouvelle variable dans les exemples : `WALLET_WITHDRAWALS_ENABLED=false`. Import SSM et référence dans la définition ECS nécessaires avant activation à `true` après validation.
- Réutilisation des sept `FLEXPAY_PAYOUT_*` et de la base HTTPS `FLEXPAY_CALLBACK_BASE_URL` ou `PUBLIC_API_BASE_URL`, incluant le préfixe API. Pas de nouvel identifiant prestataire.
- Aucune ressource AWS, permission IAM, secret, solde ou transaction réelle modifié par ce travail. Pas de nouveau service facturable ; requêtes RDS et appels de vérification supplémentaires.

### Déploiement et disponibilité

1. Sauvegarder RDS et tester sur copie/staging, commutateur désactivé ; auditer les soldes hérités.
2. Suspendre les écrivains portefeuille anciens (instances, cron et callbacks) : ne pas faire de rolling deployment mélangeant ancien et nouveau code.
3. Appliquer les migrations en transaction, puis démarrer seulement les nouvelles instances. Prévoir une fenêtre de maintenance pour les écritures ; verrou limité à cinq secondes.
4. Valider les vrais contrats et callbacks FlexPaie, publier le mobile, importer le paramètre SSM et vérifier le plan/diff ECS avant activation explicite.

### Validation et surveillance

Tests locaux de ventilation, KYC, concurrence, reprises réseau, statuts et migration PostgreSQL isolée ; aucune connexion RDS ni payout réel utilisé. Validation prestataire/staging et appareils encore requise.
Surveiller réservations sans commande, `WALLET_WITHDRAWAL_RECONCILIATION_PENDING` et `WALLET_WITHDRAWAL_LATE_SUCCESS_REVIEW`. Une réponse incertaine ne déclenche pas de second paiement.

### Retour arrière et limites

Désactiver les nouvelles demandes avec le commutateur à `false`, en laissant tourner la réconciliation. Ne pas revenir à l'ancien écrivain de solde. Le down refuse après toute nouvelle écriture ventilée ou tout retrait ; correction en avant requise, aucune suppression de journal.
Les anciens achats sans preuve et transferts non ventilés restent utilisables, mais non retirables automatiquement. Voir [le guide opérationnel](../../docs/finance/purchased-token-withdrawals.md).

## INFRA-2026-09-17-002 — Fidélité par trajet et correction des gains cash subventionnés

### Métadonnées et périmètre

- Date : 17 septembre 2026 ; opérateur : développement backend.
- Environnement : code local destiné à ECS/RDS production.
- Statut : migration et déploiement non exécutés ; aucune modification de solde, SSM, ECS ou transfert FlexPaie.
- Référence : `FIN-LOYALTY-001`.

### Contexte et cause

La finalisation d'un trajet a échoué sur `CHK_driver_earnings_payment_mode` :
le schéma n'autorisait pas les gains `cash` alors que le service prend en charge
la subvention Zwanga de ces trajets. Ce blocage précédait la fidélité passager.
La nouvelle règle fixe une base de 1 jeton pour chaque conducteur/passager
éligible, y compris en cash ; seul le passager payé en jetons/électronique reçoit
le bonus distance/prix.

### Changements et variables

- Migration `1780000037000` : autoriser `cash` dans les gains et ajouter l'unicité
  des crédits de fidélité par utilisateur/trajet/composante, sans reprise de soldes.
- Backend : base distincte du règlement et du bonus, fins manuelles/automatiques
  prises en charge, crédits historiques conservés, logs `TRIP_LOYALTY_COMMITTED`.
- `.env.docker.example`, `.env.example`, `FLEXPAY_SETUP.md` : retrait de
  `ZWANGA_LOYALTY_BASE_REWARD`. Une ancienne valeur SSM est ignorée par le nouveau
  code ; aucune suppression SSM n'est nécessaire pour ce déploiement.
- Aucun nouvel identifiant FlexPaie ni aucune nouvelle variable obligatoire.
- [Guide fidélité](../../docs/finance/trip-loyalty.md) et
  [guide payout](../../docs/finance/flexpaie-payout-configuration.md) ajoutés.

### Validation, déploiement et surveillance

Valider les tests unitaires et le build, puis tester la migration sur staging.
Appliquer la migration via la tâche prévue avant l'activation du nouveau backend.
Contrôler les trajets cash, gratuits, non cash payés tardivement et les reprises
du même événement : un crédit de base et au plus un bonus par utilisateur/trajet.
Le contrôle CI de documentation reste actif ; cet ajout accompagne le changement
de `.env.docker.example`.

Validation locale effectuée : 58 suites / 659 tests Jest réussis, compilation
`npm run build`, `git diff --check` et contrôle de documentation
`check-infra-documentation.sh HEAD WORKTREE` réussis. La migration n'a pas été
exécutée sur une base PostgreSQL ; sa validation staging reste requise.

Surveiller `TRIP_LOYALTY_COMMITTED` et l'absence de nouvelle violation
`CHK_driver_earnings_payment_mode`. Aucun rattrapage historique automatique.
Les secrets payout doivent être confirmés avec FlexPaie avant toute correction
SSM : HTTP 200 à l'authentification ne garantit pas un succès métier.

### Impacts et retour arrière

Pas de nouvelle ressource AWS ; index supplémentaire et transactions de crédit
uniquement. Aucun encaissement cash direct n'est ajouté aux gains retirables.
Le rollback SQL refuse les suppressions de contraintes si de nouvelles écritures
cash/fidélité existent : conserver le schéma et préparer un correctif compatible,
sans effacer les crédits. Aucun secret n'est inclus dans ce journal.

## INFRA-2026-09-17-001 — Runtime FlexPaie payout v1.03 et déploiement des correctifs de sécurité

### Métadonnées

| Champ | Valeur |
| --- | --- |
| Date | 17 septembre 2026 |
| Auteur / opérateur | équipe de développement backend |
| Environnement | développement local ; production ECS Fargate / SSM visée |
| Statut | code versionné, complément documentaire local ; état AWS non vérifié lors de cette mise à jour |
| Type | documentation CI/CD, configuration runtime et sécurité applicative |
| Référence | commit `5991c8d` — `add jwt for socket gateway auth` |

### Contexte, état initial et cause vérifiée

Le commit remplace l'ancien exemple `merchantPayOutService` par la configuration
FlexPaie Payout v1.03 et complète le guide de versement conducteur. Il contient
également les correctifs OAuth et d'autorisation du chat REST/WebSocket.

Le contrôle `check-infra-documentation.sh` classe `.env.docker.example` parmi les
fichiers d'infrastructure. La comparaison `HEAD^ HEAD` échoue localement parce
que cet exemple a changé sans entrée correspondante dans ce journal. Le présent
complément documente le changement ; il ne désactive ni ne contourne le contrôle.

### Modifications du lot documenté

| Fichier | Modification | Objectif |
| --- | --- | --- |
| `.env.docker.example`, `.env.example`, `.env.production.example` | ajout des identifiants et URL payout dédiés, retrait de l'ancienne URL de repli dans l'exemple Docker | configurer le contrat Payout v1.03 |
| `infra-aws/docs/driver-payout-runtime.md` | avertissement sur l'ancien contrat et lien vers `FLEXPAY_SETUP.md` | éviter d'appliquer la configuration historique au nouveau client |
| `docs/oauth-exchange.md` | contrat du code d'échange Redis et configuration `FRONTEND_URL` | coordonner le frontend web et le backend |
| `docs/chat-websocket-security.md` | contrôle d'accès, validation des événements et politique `CORS_ORIGINS` commune | sécuriser le chat et conserver les payloads mobiles valides |
| `infra-aws/docs/CHANGELOG.md` | ajout de cette entrée | satisfaire la traçabilité exigée par la CI/CD |

### Variables et paramètres runtime

Les noms ci-dessous sont documentés sans aucune valeur sensible. Les paramètres
importés sont stockés sous `/zwanga-api/<environment>/env/*` dans SSM
`SecureString`, puis référencés par la définition de tâche ECS.

| Nom | Usage |
| --- | --- |
| `FLEXPAY_PAYOUT_SERVICE_URL` | URL HTTPS `/pay` fournie pour ce compte FlexPaie |
| `FLEXPAY_PAYOUT_USERNAME` | identifiant d'authentification payout dédié |
| `FLEXPAY_PAYOUT_PASSWORD` | secret d'authentification payout dédié ; ne pas utiliser `FLEXPAY_TOKEN` |
| `FLEXPAY_PAYOUT_MERCHANT_CODE` | surcharge du marchand ; repli applicatif sur le marchand FlexPay existant |
| `FLEXPAY_PAYOUT_AUTH_URL` | surcharge facultative de l'URL d'authentification |
| `FLEXPAY_PAYOUT_CHECK_TRANSACTION_URL` | surcharge facultative de l'URL de vérification d'une transaction |
| `FLEXPAY_PAYOUT_BALANCE_URL` | surcharge facultative de l'URL de consultation du solde |
| `FRONTEND_URL` | URL HTTPS explicite du frontend pour le callback OAuth web en production |
| `CORS_ORIGINS` | origines web autorisées pour HTTP et Socket.IO en production |

### Impacts et ressources AWS

- Cette mise à jour ne modifie que le journal : aucun import SSM, plan/apply
  Terraform, changement IAM, redémarrage ECS ou versement réel n'est exécuté.
- L'injection de nouveaux paramètres nécessite une définition de tâche ECS qui
  les référence ; la seule modification d'un fichier `.env` local ne suffit pas.
- Le déploiement du lot backend doit remplacer toutes les anciennes instances
  pour fermer leurs connexions WebSocket et leurs anciens abonnements aux rooms.
- Le callback OAuth web doit être déployé avec son frontend adapté à
  `POST /auth/exchange`. Les endpoints Google/Apple natifs restent inchangés.
- Le lot inclut aussi la migration `AddRideHistoryIndexes1780000036000` : deux
  index d'historique, sans suppression de données. Prévoir sa durée et les
  éventuels verrous de création d'index lors de la tâche de migration ECS.
- Aucun nouveau service AWS ni nouvelle permission IAM n'est prévu par ce
  complément ; l'ajout de paramètres et les tâches de déploiement peuvent
  utiliser les ressources facturables existantes. Aucun coût AWS n'est engagé ici.

### Procédure de déploiement et surveillance

1. Commiter et pousser ce journal avec le lot à livrer. Relancer uniquement
   l'ancien workflow sur le SHA `5991c8d` ne lui ajouterait pas ce document.
2. Vérifier les paramètres réellement présents dans SSM et les références ECS,
   sans afficher les valeurs. Si des paramètres manquent, préparer l'import
   ciblé avec `-IncludeNames` et `-DryRun` avant toute application autorisée.
3. Si l'injection runtime doit évoluer, contrôler un nouveau plan Terraform,
   refuser toute destruction inattendue et appliquer après validation.
4. Déployer le frontend OAuth compatible et le backend via le workflow existant,
   qui exécute les migrations avant de forcer le déploiement du service ECS.
5. Vérifier la stabilité ECS et `/health`, puis surveiller les logs applicatifs :
   connexion Redis, autorisations du chat, échanges OAuth et traitement payout.
   Valider la réception du suivi sur les deux clients d'un trajet de test ; une
   connexion conducteur seule ne prouve pas la réception côté passager.

Les procédures détaillées restent dans [FLEXPAY_SETUP.md](../../FLEXPAY_SETUP.md),
[oauth-exchange.md](../../docs/oauth-exchange.md) et
[chat-websocket-security.md](../../docs/chat-websocket-security.md).

### Validation locale de ce complément

| Contrôle | Résultat |
| --- | --- |
| `bash infra-aws/scripts/check-infra-documentation.sh HEAD^ HEAD` avant modification | échec reproduit : `.env.docker.example` sans changelog |
| `bash infra-aws/scripts/check-infra-documentation.sh HEAD^ WORKTREE` après modification | réussi : changement d'infrastructure accompagné du journal |
| `git diff --check` | réussi |
| Terraform, migration et déploiement AWS | non exécutés ; modification documentaire uniquement |

### Retour arrière et reste à faire

Ce complément documentaire n'a pas de rollback de données ou de ressources.
Pour le lot applicatif, ne pas réactiver les anciens accès non autorisés du chat
ni remettre des tokens OAuth dans une URL afin de contourner un échec de
déploiement. Préférer une correction ciblée ou une version de repli conservant
les protections. Ne supprimer aucun paramètre SSM tant qu'une tâche le référence.
La migration d'index peut rester en place lors d'un retour applicatif compatible.

Le contrôle local ne vaut pas validation de toute la CI/CD ni de la production :
le commit/push, le workflow sur le nouveau SHA et les vérifications AWS restent
à effectuer.

## INFRA-2026-09-02-001 — Retrait de DIDIT_API_BASE_URL du runtime ECS

### Métadonnées

| Champ | Valeur |
| --- | --- |
| Date | 2 septembre 2026 |
| Environnement | production, SSM Parameter Store, ECS Fargate |
| Statut | préparé localement ; `terraform apply` et suppression SSM requis |
| Type | configuration runtime |
| Déclencheur | l'hôte Didit configuré retournait `Not Found` |

### Cause racine

La valeur runtime `https://api.didit.me` surchargeait l'origine officielle utilisée
par l'API de vérification. La création de session attend
`https://verification.didit.me/v3/session/`.

### Modifications préparées

- le service Didit fixe l'origine autorisée et ignore l'ancienne variable ainsi que son alias ;
- les exemples et la documentation ne publient plus `DIDIT_API_BASE_URL` ;
- le script d'import `.env` refuse désormais cette variable retirée ;
- Terraform exclut cette variable de la découverte SSM et des références ECS manuelles ;
- les validations Terraform empêchent sa réintroduction dans la configuration runtime.

### Procédure d'application

1. Exécuter les validations Terraform puis contrôler le plan.
2. Vérifier que la nouvelle Task Definition retire la référence
   `/zwanga-api/production/env/DIDIT_API_BASE_URL`.
3. Appliquer Terraform et attendre la stabilisation du service ECS.
4. Vérifier que la Task Definition active ne référence plus cette variable.
5. Supprimer ensuite seulement l'ancien paramètre dans SSM Parameter Store.
6. Déployer le backend modifié et tester la création d'une session KYC authentifiée.

L'ordre Terraform puis code est sûr : la version backend actuellement déployée possède
déjà la bonne origine de repli lorsque la variable n'est pas injectée.

### Impacts

- aucune migration de base de données, permission IAM ou nouvelle valeur secrète ;
- déploiement roulant ECS attendu, sans coût additionnel.

### Retour arrière

Avant le déploiement du nouveau code, recréer au besoin le paramètre avec l'origine
officielle, retirer son exclusion Terraform puis appliquer. Après déploiement du code,
la surcharge runtime est volontairement ignorée.

## INFRA-2026-09-01-003 — Import ciblé des variables Didit et déploiement ECS

### Métadonnées

| Champ | Valeur |
| --- | --- |
| Date | 1 septembre 2026 |
| Environnement | production, SSM Parameter Store, ECS Fargate |
| Statut | appliqué sur AWS |
| Type | mise à jour runtime applicative |
| Déclencheur | activation du fournisseur KYC Didit en production |

### Modification réalisée

Le script `infra-aws/scripts/import-env-to-ssm.ps1` accepte maintenant
`-IncludeNames` pour importer seulement une liste ciblée de variables depuis un
fichier `.env.*`. Le filtre accepte une liste PowerShell ou une chaîne séparée
par virgules.

Cette protection évite d'écraser accidentellement d'autres paramètres runtime
quand l'opérateur veut uniquement mettre à jour un sous-ensemble de secrets.

### Opération AWS exécutée

Les paramètres suivants ont été importés depuis `.env.production` vers SSM
Parameter Store sous `/zwanga-api/production/env/*`, en `SecureString` et sans
afficher les valeurs :

```text
KYC_PROVIDER
DIDIT_KYC_ENABLED
DIDIT_API_BASE_URL
DIDIT_API_KEY
DIDIT_WORKFLOW_ID
DIDIT_WEBHOOK_SECRET
DIDIT_WEBHOOK_REQUIRE_SIGNATURE
DIDIT_WEBHOOK_TOLERANCE_SECONDS
```

Terraform a ensuite été appliqué avec le plan `didit-env-update.tfplan`.

Résultat :

- nouvelle révision ECS `zwanga-api-production-api:8` ;
- service ECS `zwanga-api-production-api` stable ;
- `desired=1`, `running=1`, `pending=0` ;
- aucune ressource ACM, DNS, ALB ou RDS modifiée ;
- health check public `https://compute-api.zwanga-app.com/health` retourné avec
  `status=ok`, `db=ok`, `redis=ok`.

### Commande d'import ciblé

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\infra-aws\scripts\import-env-to-ssm.ps1 `
  -EnvFile .\.env.production `
  -ProjectName zwanga-api `
  -Environment production `
  -AwsRegion eu-central-1 `
  -IncludeNames KYC_PROVIDER,DIDIT_KYC_ENABLED,DIDIT_API_BASE_URL,DIDIT_API_KEY,DIDIT_WORKFLOW_ID,DIDIT_WEBHOOK_SECRET,DIDIT_WEBHOOK_REQUIRE_SIGNATURE,DIDIT_WEBHOOK_TOLERANCE_SECONDS
```

### Impact sécurité

- les valeurs Didit restent dans SSM/KMS, hors Git et hors Terraform state ;
- ECS reçoit uniquement des références `valueFrom` vers les paramètres ;
- le rôle d'exécution conserve la policy compacte bornée au préfixe
  `/zwanga-api/production/*`.

## INFRA-2026-09-01-002 — Variables runtime pour le KYC Didit

### Métadonnées

| Champ | Valeur |
| --- | --- |
| Date | 1 septembre 2026 |
| Environnement | production/staging, ECS Fargate, SSM Parameter Store |
| Statut | documentation et exemples préparés ; import SSM et apply requis |
| Type | configuration runtime applicative |
| Déclencheur | migration du KYC Zwanga vers Didit |

### Modification réalisée

Les exemples d'environnement et `terraform.tfvars.example` documentent les
variables non secrètes permettant d'activer le fournisseur KYC Didit :

```text
KYC_PROVIDER
DIDIT_KYC_ENABLED
DIDIT_API_BASE_URL
DIDIT_WEBHOOK_REQUIRE_SIGNATURE
DIDIT_WEBHOOK_TOLERANCE_SECONDS
```

Les valeurs secrètes suivantes doivent être créées dans SSM Parameter Store sous
le préfixe runtime de l'environnement, sans être copiées dans Terraform state :

```text
DIDIT_API_KEY
DIDIT_WORKFLOW_ID
DIDIT_WEBHOOK_SECRET
```

### Déploiement requis

1. Créer/configurer le workflow Didit.
2. Ajouter les paramètres SSM sous `/zwanga-api/<environment>/env/*`.
3. Lancer un nouveau `terraform plan/apply` pour générer une nouvelle révision
   ECS contenant les variables.
4. Vérifier dans la task definition que les noms `DIDIT_*` sont injectés.
5. Configurer côté Didit l'URL webhook publique :

```text
https://<api-production>/api/v1/users/kyc/didit/webhook
```

### Impact sécurité

- Les secrets Didit restent hors Git.
- Le webhook est signé par défaut.
- L'ancienne validation Rekognition peut rester désactivée ou disponible en
  secours sans exposer de nouveau droit AWS.

## INFRA-2026-09-01-001 — Policy IAM compacte pour les paramètres SSM runtime

### Métadonnées

| Champ | Valeur |
| --- | --- |
| Date | 1 septembre 2026 |
| Environnement | production, ECS Fargate, IAM, SSM Parameter Store |
| Statut | correction préparée localement ; apply de reprise requis |
| Type | robustesse IAM et injection des secrets runtime |
| Déclencheur | `LimitExceeded: Maximum policy size of 10240 bytes exceeded` sur `zwanga-api-production-execution-secrets` |

### État observé

L'ajout manuel des variables `ADMIN_BOOTSTRAP_*` dans SSM Parameter Store a été
fait sous le bon préfixe :

```text
/zwanga-api/production/env/ADMIN_BOOTSTRAP_SECRET
/zwanga-api/production/env/ADMIN_BOOTSTRAP_PHONE
/zwanga-api/production/env/ADMIN_BOOTSTRAP_FIRST_NAME
/zwanga-api/production/env/ADMIN_BOOTSTRAP_LAST_NAME
/zwanga-api/production/env/ADMIN_BOOTSTRAP_DEFAULT_PASSWORD
```

La définition ECS active au moment du diagnostic était encore
`zwanga-api-production-api:6`, créée le 25 août 2026. Elle ne contenait aucune
référence `ADMIN_BOOTSTRAP_*` dans le conteneur `api`. Le backend recevait donc
une variable absente et retournait :

```json
{
  "message": "Le bootstrap super administrateur n'est pas configuré",
  "error": "Unauthorized",
  "statusCode": 401
}
```

Lors du `terraform apply bootstrap-secrets.tfplan`, AWS a refusé la mise à jour
de la policy inline du rôle d'exécution ECS parce que le document IAM dépassait
10 240 bytes. Avant l'échec, Terraform avait déjà désenregistré la task
definition `zwanga-api-production-api:6`, qui est passée `INACTIVE`.

### Cause racine

La policy `aws_iam_role_policy.ecs_task_execution_secrets` listait chaque ARN
SSM runtime individuellement via `local.runtime_parameter_arns`. Ce modèle est
trop fragile : chaque nouvelle variable importée sous `/env/*` allonge la
policy IAM, alors qu'AWS impose une limite stricte de 10 240 bytes pour une
policy inline attachée à un rôle.

Le workflow GitHub de déploiement force un nouveau déploiement ECS, mais il ne
recrée pas la task definition Terraform. Les nouveaux paramètres SSM ne sont
donc injectés qu'après un `terraform plan/apply` qui génère une nouvelle
révision de task definition.

### Modification réalisée

| Fichier | Modification | Objectif |
| --- | --- | --- |
| `infra-aws/ssm.tf` | remplacement de la liste détaillée des ARN SSM par un ARN préfixe borné `parameter/zwanga-api/production/*` | garder la policy IAM compacte et stable |
| `infra-aws/docs/CHANGELOG.md` | documentation du diagnostic, de la cause, de la reprise et du rollback | conserver la traçabilité infra exigée |

La définition ECS continue de référencer explicitement les paramètres découverts
ou générés. Seule l'autorisation IAM qui permet à ECS de les lire devient
préfixée.

### Impact sécurité

Avant : le rôle d'exécution ECS pouvait lire uniquement les paramètres listés
un par un dans la task definition et dans la policy.

Après : le rôle d'exécution ECS peut lire les paramètres SSM sous le préfixe de
l'environnement courant :

```text
/zwanga-api/production/*
```

Ce périmètre couvre les paramètres générés par Terraform, les secrets importés
sous `/env/*` et le paramètre temporaire de migration sous `/migration/*`. Il ne
donne pas accès aux autres projets, aux autres environnements, ni aux valeurs
hors du préfixe Zwanga production.

### Impact disponibilité et données

- Données métier : aucune migration de base, aucune écriture applicative, aucun
  solde et aucun paiement modifié.
- Disponibilité : une nouvelle révision ECS doit être créée rapidement parce
  que la révision `:6` a été désenregistrée pendant l'apply échoué.
- Sécurité : les valeurs secrètes restent dans SSM `SecureString` et ne sont pas
  écrites en clair dans la task definition.
- Coûts : aucun coût additionnel.

### Reprise contrôlée

1. Régénérer un nouveau plan Terraform après cette correction :

   ```bash
   terraform -chdir=infra-aws plan -out=bootstrap-secrets-retry.tfplan
   ```

2. Refuser le plan s'il contient une destruction non voulue de Route53, ACM,
   ALB, RDS, Redis, SSM ou KMS.

3. Vérifier que le plan contient au minimum :

   - une modification de `aws_iam_role_policy.ecs_task_execution_secrets` ;
   - une création ou nouvelle révision de `aws_ecs_task_definition.backend` ;
   - une mise à jour du service ECS vers cette nouvelle révision.

4. Appliquer :

   ```bash
   terraform -chdir=infra-aws apply bootstrap-secrets-retry.tfplan
   ```

5. Vérifier que la nouvelle task definition contient les noms
   `ADMIN_BOOTSTRAP_*` dans `containerDefinitions[].secrets`.

6. Forcer un redéploiement ECS seulement si Terraform ne l'a pas déjà fait :

   ```bash
   aws ecs update-service \
     --region eu-central-1 \
     --cluster zwanga-api-production-cluster \
     --service zwanga-api-production-api \
     --force-new-deployment
   ```

### Validation attendue

Validations locales déjà effectuées après modification :

| Contrôle | Résultat |
| --- | --- |
| `terraform -chdir=infra-aws fmt -check` | réussi |
| `terraform -chdir=infra-aws validate` | réussi |

Validations à effectuer après le prochain `apply` :

```bash
aws ecs describe-services \
  --region eu-central-1 \
  --cluster zwanga-api-production-cluster \
  --services zwanga-api-production-api \
  --query 'services[0].taskDefinition' \
  --output text
```

Puis :

```bash
aws ecs describe-task-definition \
  --region eu-central-1 \
  --task-definition <nouvelle-task-definition> \
  --query "taskDefinition.containerDefinitions[?name=='api'].secrets[].name" \
  --output text
```

Les noms suivants doivent apparaître :

```text
ADMIN_BOOTSTRAP_SECRET
ADMIN_BOOTSTRAP_PHONE
ADMIN_BOOTSTRAP_FIRST_NAME
ADMIN_BOOTSTRAP_LAST_NAME
ADMIN_BOOTSTRAP_DEFAULT_PASSWORD
```

Le test HTTP de bootstrap ne doit plus retourner
`Le bootstrap super administrateur n'est pas configuré`.

### Retour arrière

Si la nouvelle task definition ne démarre pas, revenir à la dernière révision
ECS active connue qui contient une image saine et des secrets valides. Comme la
révision `:6` est `INACTIVE`, éviter de compter dessus pour un nouveau
déploiement. La correction IAM peut rester en place : elle réduit la taille de
policy et ne modifie aucune donnée.

## INFRA-2026-08-26-001 — Paramètres runtime du versement conducteur

Statut : configuration et documentation préparées localement ; aucun changement AWS exécuté.

Résumé : ajout de `DRIVER_PAYOUT_MIN_AMOUNT_CDF` à la configuration de production importable dans SSM. Les paramètres FlexPay de payout existants sont recensés, avec une procédure de plan, déploiement ECS, validation, surveillance et retour arrière. Le document exige que tout plan comportant une suppression ACM, DNS, ALB, SSM, RDS ou Redis soit refusé.

Impacts : aucun secret documenté, aucune ressource AWS modifiée à ce stade, aucun solde ou paiement recalculé. La valeur prendra effet après import SSM et nouvelle révision ECS.

Documentation complète : [driver-payout-runtime.md](./driver-payout-runtime.md).

## INFRA-2026-08-25-004 — Restauration et protection du domaine HTTPS public

### Métadonnées

| Champ | Valeur |
| --- | --- |
| Date | 25 août 2026 |
| Environnement | production, Route53, ACM et ALB `eu-central-1` |
| Statut | correction préparée, plan validé, application en cours |
| Type | incident DNS/HTTPS et durcissement Terraform |
| Déclencheur | `Could not resolve host: compute-api.zwanga-app.com` |

### État observé et preuve

Le domaine parent `zwanga-app.com` résolvait avec les NS Vercel. La délégation publique de `compute-api.zwanga-app.com` vers la zone Route53 `Z0100742PIM0UW6FZED7` fonctionnait également. Cependant, cette zone enfant ne contenait plus que les enregistrements `NS` et `SOA` : aucun alias `A` ne permettait d'atteindre l'ALB.

L'état Terraform ne contenait plus `aws_acm_certificate.api`, `aws_route53_record.api_alias`, `aws_lb_listener.https` ni `aws_vpc_security_group_ingress_rule.alb_https`. ACM ne contenait plus de certificat pour le domaine.

CloudTrail a confirmé l'événement `DeleteCertificate` du 25 août 2026 à `14:52:06Z` pour le certificat se terminant par `c3647798-12f0-4bf9-a031-c85b9dbcf906`. Son `userAgent` identifie Terraform `1.14.6` et le provider AWS `6.58.0`. La suppression a réussi sans erreur AWS.

### Cause racine

`api_domain_name` et `route53_hosted_zone_id` avaient tous les deux `null` comme valeur par défaut. Leurs valeurs n'étaient conservées que dans les arguments de certaines commandes manuelles. Un apply ultérieur sans ces arguments évaluait tous les `count` HTTPS à zéro et demandait légitimement à Terraform de supprimer les ressources précédemment gérées.

La configuration ne possédait ni source versionnée auto-chargée pour ces valeurs non sensibles, ni précondition de production, ni `prevent_destroy` sur la chaîne HTTPS.

### Modifications réalisées

| Fichier | Modification | Objectif |
| --- | --- | --- |
| `.gitignore` | exception pour `infra-aws/production.auto.tfvars` | versionner uniquement la configuration de production non sensible |
| `infra-aws/production.auto.tfvars` | domaine, Hosted Zone ID et autres identifiants stables | auto-charger les valeurs à chaque plan/apply |
| `infra-aws/domain.tf` | précondition bloquante `production_https_guard` | refuser une production sans domaine et source de certificat |
| `infra-aws/domain.tf` | `prevent_destroy` sur ACM et les enregistrements Route53 critiques | empêcher une suppression implicite |
| `infra-aws/alb.tf` | `prevent_destroy` sur le listener HTTPS | préserver le point d'entrée TLS |
| `infra-aws/security-groups.tf` | `prevent_destroy` sur l'entrée publique `443/TCP` | préserver l'accessibilité HTTPS |
| `infra-aws/variables.tf` | descriptions alignées avec le caractère obligatoire en production | éviter l'interprétation erronée de variables facultatives |
| `infra-aws/docs/public-api-https.md` | architecture, diagnostic, validation et retour arrière | fournir le runbook permanent |

### Plan de restauration contrôlé

Le plan ciblé généré après ajout des protections contient `8 créations`, `1 modification` et `0 destruction` :

- nouveau garde-fou Terraform ;
- nouveau certificat ACM et sa validation DNS ;
- CAA, CNAME ACM et alias `A` Route53 ;
- règle entrante HTTPS du Security Group ;
- listener HTTPS `443` ;
- modification du listener HTTP pour rediriger vers HTTPS.

Il ne modifie ni ECS, ni RDS, ni Redis, ni SSM, ni les données ou paiements.

### Impacts

- Disponibilité : le domaine reste indisponible pendant l'émission du nouveau certificat ; l'URL HTTP technique de l'ALB reste disponible jusqu'au basculement du listener.
- Sécurité : le port public `443/TCP` est ouvert uniquement sur l'ALB. Le trafic ALB vers ECS conserve sa règle restreinte existante.
- Données : aucune migration et aucune écriture métier ou financière.
- Coûts : certificat ACM public sans coût additionnel direct ; zone Route53 et ALB déjà existants ; aucun nouvel ALB.
- Exploitation : une suppression volontaire future exige de retirer explicitement les protections dans le code et de faire revoir le plan.

### Validation

| Contrôle | Résultat |
| --- | --- |
| Délégation NS publique | réussie vers les quatre serveurs Route53 de la zone enfant |
| Contenu initial de la zone Route53 | uniquement `NS` et `SOA`, alias `A` absent |
| CloudTrail `DeleteCertificate` | origine Terraform confirmée |
| `terraform fmt` | réussi |
| `terraform validate` | réussi |
| Plan de restauration | `8 add`, `1 change`, `0 destroy` |
| ACM `ISSUED` | à compléter après application |
| Résolution DNS publique | à compléter après application |
| Test HTTPS `/health` | à compléter après application |
| Plan post-application | à compléter après application |

### Retour arrière

Il n'existe aucun rollback de données. En cas d'échec avant émission du certificat, conserver le CNAME de validation et diagnostiquer la délégation ou le CAA. Ne pas supprimer à nouveau le certificat ou l'alias. Pour une désactivation volontaire, retirer les protections dans une modification dédiée, faire approuver le plan destructif et coordonner le changement avec les clients mobiles.

## INFRA-2026-08-25-003 — Restauration du proxy d'échantillonnage X-Ray

### Métadonnées

| Champ | Valeur |
| --- | --- |
| Date | 25 août 2026 |
| Environnement | production, ECS Fargate `eu-central-1` |
| Statut | déployé et validé en production |
| Type | observabilité, ADOT Collector et X-Ray |
| Déclencheur | erreurs `ECONNREFUSED 127.0.0.1:2000` toutes les cinq minutes dans le conteneur `api` |

### Contexte et état observé

Chaque instance de l'application journalisait périodiquement un échec HTTP sur `http://localhost:2000/GetSamplingRules`. Les messages apparaissaient après les requêtes de production, car l'auto-instrumentation crée des traces pour les opérations HTTP, mais ils étaient répétés selon le cycle de rafraîchissement du sampler et non pour chaque appel métier.

La tâche `aed3d876a15d4d90bc622a98683ea18f`, utilisant la définition `zwanga-api-production-api:5`, a été inspectée en lecture seule :

- les conteneurs `api` et `aws-otel-collector` étaient `RUNNING` ;
- l'application était `HEALTHY` ;
- le collecteur ADOT `v0.49.0` écoutait correctement sur `4317` et `4318` ;
- le paramètre `AOT_CONFIG_CONTENT` contenait le receiver OTLP et l'exporter X-Ray, mais aucune extension `awsproxy` ;
- l'application utilisait `OTEL_TRACES_SAMPLER=xray`, dont le proxy par défaut est `localhost:2000` et le rafraîchissement par défaut cinq minutes.

### Cause racine

La configuration activait deux parties distinctes de l'observabilité : la production/exportation des traces et l'échantillonnage distant. La première était complète, mais la seconde ne l'était pas. Le sampler Node tentait de consulter les règles X-Ray tandis que le collecteur n'exposait aucun proxy sur le port attendu.

`OTEL_TRACES_SAMPLER_ARG` recevait en plus uniquement une valeur numérique. Pour le sampler `xray`, cette variable attend des options nommées telles que `endpoint` et `polling_interval`; le taux fixe appartient à la ressource AWS `aws_xray_sampling_rule` et non à cet argument.

### Modifications réalisées

| Fichier | Modification | Objectif |
| --- | --- | --- |
| `infra-aws/ecs.tf` | ajout de `extensions.awsproxy` sur `0.0.0.0:2000` | servir les règles X-Ray au sampler Node |
| `infra-aws/ecs.tf` | activation de `service.extensions: [awsproxy]` | démarrer réellement l'extension |
| `infra-aws/ecs.tf` | ajout du port interne `2000/TCP` au sidecar | déclarer explicitement l'endpoint de la tâche |
| `infra-aws/ecs.tf` | argument du sampler remplacé par endpoint local et intervalle de 300 secondes | aligner le SDK et le collecteur |
| `infra-aws/ecs.tf` | image ADOT épinglée à `v0.49.0` | rendre les déploiements reproductibles |
| `infra-aws/variables.tf` | description corrigée de `xray_sampling_rate` | préciser que le taux configure la règle centralisée AWS |
| `infra-aws/docs/xray-remote-sampling.md` | guide complet du flux et du diagnostic | documenter exploitation et retour arrière |

Avant l'application, le paramètre SSM existant `/zwanga-api/production/env/AWS_S3_BUCKET_NAME` a été importé dans l'état Terraform. Sa valeur n'a pas été lue ni changée manuellement. L'application du plan a uniquement normalisé sa description, son identifiant de clé KMS et ses tags Terraform ; cette synchronisation a empêché Terraform de tenter de recréer un paramètre déjà présent.

### Impacts

- Disponibilité : aucune modification d'un endpoint métier, d'un port ALB ou du health check NestJS. Le changement provoquera un rolling deployment ECS normal.
- Observabilité : le sampler récupérera les règles centralisées ; les erreurs périodiques disparaîtront et le taux Terraform sera effectivement appliqué.
- Sécurité : aucun port entrant n'est ajouté au Security Group. Le port `2000` reste dans l'interface réseau partagée de la tâche. Les permissions X-Ray en lecture et écriture existaient déjà sur le rôle de tâche.
- Données et paiements : aucune migration, aucun changement de schéma et aucune écriture financière.
- Coûts : pas de nouvelle ressource persistante. L'échantillonnage fonctionnel peut modifier le volume réel de traces vers le taux centralisé configuré à 5 %, ce qui est le comportement attendu.
- Reproductibilité : le collecteur ne suivra plus implicitement les futures versions publiées sous le tag `latest`.

### Déploiement réalisé

1. Validation de la configuration et de la documentation locale.
2. Import du paramètre S3 existant dans l'état Terraform.
3. Examen puis application d'un plan ciblé : remplacement de la définition de tâche et mise à jour en place des trois paramètres SSM concernés.
4. Création de la définition `zwanga-api-production-api:6`.
5. Exécution d'une tâche de contrôle isolée avec la révision `:6`, puis arrêt de cette tâche après validation.
6. Rolling deployment du service `zwanga-api-production-api` de la révision `:5` vers `:6`.
7. Drainage automatique de l'ancienne tâche `aed3d876a15d4d90bc622a98683ea18f` après passage en bonne santé de la nouvelle tâche.

### Validation réalisée avant déploiement

| Contrôle | Résultat |
| --- | --- |
| État ECS initial et health check applicatif | tâche `:5` active et application saine malgré l'erreur de télémétrie |
| Logs initiaux du collecteur | OTLP `4317/4318` opérationnel, proxy `2000` absent |
| Lecture de `AOT_CONFIG_CONTENT` | cause confirmée sans lecture d'un secret applicatif |
| Comparaison avec la documentation ADOT/AWS | `awsproxy` requis pour le sampler X-Ray distant |
| `terraform fmt -check -recursive` | réussi |
| `terraform validate` | réussi |
| contrôle documentaire de l'infrastructure | réussi pour tous les fichiers d'infrastructure détectés |
| Tâche de contrôle sur la révision `:6` | conteneur API `HEALTHY`, collector prêt, aucun échec de démarrage |
| Logs ADOT sur la tâche de contrôle | `X-Ray proxy server started on 0.0.0.0:2000` puis `Everything is ready` |
| Déploiement du service | `COMPLETED`, une tâche désirée et une tâche active sur `:6` |
| Endpoint ALB `/health` | HTTP `200`, statut application, PostgreSQL et Redis à `ok` |
| Recherche CloudWatch sur la nouvelle tâche après plus de cinq minutes | aucune occurrence de `GetSamplingRules` ni de `ECONNREFUSED` |
| Plan Terraform ciblé après application | aucune modification restante |

### Surveillance et retour arrière

La procédure de surveillance détaillée se trouve dans [xray-remote-sampling.md](./xray-remote-sampling.md). Le critère principal est l'absence de nouvelle erreur `GetSamplingRules` après un intervalle supérieur à cinq minutes, accompagnée de traces récentes dans X-Ray.

Si le nouveau sidecar ne démarre pas ou si l'application devient instable, remettre le service sur la révision de définition ECS précédente. Aucun rollback de données n'est requis. Cette action restaure cependant l'erreur d'échantillonnage et ne constitue qu'un retour temporaire.

## INFRA-2026-08-25-002 — Gouvernance documentaire obligatoire

### Métadonnées

| Champ | Valeur |
| --- | --- |
| Date | 25 août 2026 |
| Environnements | tous |
| Statut | implémenté et validé localement |
| Type | documentation, contrôle qualité et CI/CD |
| Déclencheur | exigence de documenter chaque modification ou mise à jour d'infrastructure |

### Contexte et objectif

L'infrastructure possédait un guide d'installation complet, mais aucun registre imposant de documenter séparément chaque évolution, son risque, ses preuves et son retour arrière. Une modification Terraform pouvait donc être fusionnée sans conserver son contexte opérationnel.

L'objectif est de rendre la documentation indissociable du changement Git et de fournir un historique exploitable lors d'un incident, d'un audit de sécurité, d'une estimation de coût ou d'un retour arrière.

### Modifications réalisées

| Fichier | Modification | Objectif |
| --- | --- | --- |
| `infra-aws/docs/README.md` | règles, périmètre et responsabilités | définir ce qui doit être documenté |
| `infra-aws/docs/change-template.md` | modèle détaillé réutilisable | uniformiser le niveau de preuve |
| `infra-aws/docs/CHANGELOG.md` | registre chronologique | conserver l'historique réel |
| `infra-aws/scripts/check-infra-documentation.sh` | comparaison Git entre base et tête | détecter une modification sans journal |
| `.github/workflows/infra-documentation.yml` | contrôle sur pull request et branche `release` | empêcher la fusion ou le déploiement non documenté |
| `.github/workflows/deploy.yml` | contrôle documentaire placé avant les tests et le build | empêcher directement un déploiement AWS non documenté |
| `infra-aws/README.md` | liens et organisation actualisée | rendre le processus visible dès l'entrée dans le dossier |

Le contrôle couvre Terraform, les scripts AWS, les workflows AWS, le `Dockerfile`, les fichiers Compose déployables et leur exemple d'environnement Docker. Les modifications limitées au dossier documentaire ne sont pas considérées comme des mutations d'infrastructure.

### Informations exigées

Chaque entrée doit décrire le contexte, l'état avant/après, les fichiers et ressources, les variables sans leurs secrets, les impacts disponibilité/sécurité/données/coûts, la procédure de déploiement, les validations, la surveillance et le retour arrière.

Le contrôle automatique exige que `infra-aws/docs/CHANGELOG.md` change en même temps qu'un fichier d'infrastructure. La qualité et l'exactitude des informations restent soumises à la revue humaine.

### Impacts

- Disponibilité et données : aucun changement sur une ressource AWS ou sur les données applicatives.
- Sécurité : réduction du risque de modification IAM, SSM ou réseau non tracée ; interdiction explicite de documenter les valeurs secrètes.
- Coût AWS : aucun.
- CI : ajout d'un job Ubuntu limité à cinq minutes et utilisant uniquement Git ; coût GitHub Actions faible.
- Exploitation : toute évolution d'infrastructure nécessite désormais une entrée documentaire dans le même changement.

### Validation réalisée

| Contrôle | Résultat |
| --- | --- |
| Analyse syntaxique Bash du script | réussie |
| Exécution locale sur les changements non commités | réussie, journal détecté |
| Vérification du YAML du workflow | réussie |
| `git diff --check` | réussi |

### Déploiement, surveillance et retour arrière

Le workflow devient actif après son arrivée sur GitHub. Le workflow de déploiement exécute aussi le contrôle avant toute construction d'image, migration ou mutation ECS. Son résultat doit en complément être déclaré obligatoire dans la protection de la branche `release` afin de bloquer les pull requests non conformes avant fusion.

En cas de faux positif, corriger le périmètre dans le script et documenter la correction. Le retour arrière consiste à retirer le workflow et le script ; il n'affecte aucune ressource AWS, mais il supprime la garantie automatique et doit donc être explicitement approuvé et journalisé.

## INFRA-2026-08-25-001 — Protection et restauration du paramètre S3 ECS

### Métadonnées

| Champ | Valeur |
| --- | --- |
| Date | 25 août 2026 |
| Environnement | production, `eu-central-1` |
| Statut | appliqué et validé |
| Type | Terraform, SSM Parameter Store et ECS Fargate |
| Déclencheur | échec de la tâche de migration du workflow GitHub Actions |

### Contexte et symptôme

La tâche ECS temporaire chargée d'exécuter les migrations TypeORM ne démarrait pas. ECS retournait `ResourceInitializationError` et signalait comme paramètre invalide `/zwanga-api/production/env/AWS_S3_BUCKET_NAME`. Aucun flux applicatif ni aucune migration n'avait commencé, ce qui expliquait l'absence de flux CloudWatch pour le conteneur et le code de sortie inconnu.

Les déploiements précédents réussissaient parce que ce paramètre existait encore au moment où leurs tâches ECS démarraient.

### Cause racine vérifiée

CloudTrail a enregistré le 25 août 2026 à `14:51:29Z` un appel `DeleteParameter` pour `/zwanga-api/production/env/AWS_S3_BUCKET_NAME`. L'agent appelant était Terraform `1.14.6` avec `terraform-provider-aws 6.58.0`, sous l'opérateur `eugene`.

`aws_ssm_parameter.application_s3_bucket_name` était conditionné par `application_s3_bucket_name != null`. Un `terraform apply` de production lancé sans cette variable a donc planifié la suppression du paramètre. Pendant le même cycle, la source de données d'auto-découverte SSM pouvait encore voir le nom existant et le classer comme variable externe lorsque la variable Terraform était `null`. La définition ECS conservait alors une référence vers le paramètre que Terraform supprimait.

### Modifications du dépôt

| Fichier | Modification | Objectif |
| --- | --- | --- |
| `infra-aws/variables.tf` | `application_s3_bucket_name` obligatoire en production et validation du nom | empêcher un apply destructeur par omission |
| `infra-aws/variables.tf` | interdiction de `AWS_S3_BUCKET_NAME` dans les maps runtime et externes | conserver une seule source de vérité |
| `infra-aws/ssm.tf` | réservation permanente du nom `AWS_S3_BUCKET_NAME` | empêcher sa redécouverte comme secret externe pendant une suppression |
| `infra-aws/terraform.tfvars.example` | valeur de production et permission Rekognition explicites | rendre la configuration attendue visible |
| `infra-aws/scripts/import-env-to-ssm.ps1` | avertissement dédié pour la variable S3 ignorée | orienter l'opérateur vers Terraform et IAM |
| `infra-aws/README.md` | description du garde-fou et de la responsabilité Terraform | documenter l'exploitation future |

### Opération AWS effectuée

Le paramètre `/zwanga-api/production/env/AWS_S3_BUCKET_NAME` a été recréé en `SecureString`, chiffré avec l'alias KMS applicatif `alias/zwanga-api-production-application`. Sa valeur désigne le bucket existant `medias-zwanga` dans `eu-central-1`.

Aucun identifiant AWS permanent n'a été ajouté à ECS, SSM, GitHub ou au dépôt. Le rôle de tâche ECS reste la source d'autorisation pour S3 et le rôle d'exécution reste limité à la lecture des paramètres runtime et au déchiffrement KMS.

### Impacts

- Disponibilité : la tâche de migration bloquée peut maintenant démarrer ; le service ECS déjà actif n'a pas été interrompu.
- Données : aucune migration et aucune écriture PostgreSQL n'ont été exécutées pendant l'échec initial ou le test de vérification.
- Sécurité : aucune permission IAM supplémentaire n'a été accordée ; la valeur reste chiffrée dans SSM.
- Coût : création d'une version standard SSM et exécution d'une tâche Fargate de vérification très courte ; impact négligeable.
- Déploiements futurs : un plan Terraform de production sans nom de bucket échoue désormais avant toute modification AWS.

### Validation réalisée

| Contrôle | Résultat |
| --- | --- |
| Existence du bucket `medias-zwanga` dans `eu-central-1` | confirmé |
| Comparaison des références ECS avec Parameter Store | 98 références, 0 manquante |
| `terraform fmt -check -recursive` | réussi |
| `terraform validate` | réussi |
| Dry-run de l'import `.env` | avertissement Terraform affiché pour `AWS_S3_BUCKET_NAME` |
| Tâche ECS Fargate de vérification avec commande inoffensive | secrets chargés, conteneur arrêté avec code `0` |

### Déploiement et suivi

1. Versionner les modifications Terraform et documentaires.
2. Relancer le workflow GitHub Actions échoué.
3. Vérifier la réussite de la tâche TypeORM, puis la stabilité du service ECS.
4. Surveiller `/ecs/zwanga-api-production/api`, les événements ECS et les alarmes de déploiement.

### Retour arrière

Le paramètre SSM ne doit pas être supprimé tant qu'une définition ECS le référence. Pour retirer S3 dans un environnement non productif, il faut d'abord appliquer une définition de tâche sans `AWS_S3_BUCKET_NAME`, vérifier qu'aucune tâche active ne dépend du bucket, puis supprimer le paramètre et les permissions. En production, le garde-fou doit rester actif ; son retrait nécessite une conception de remplacement et une nouvelle entrée dans ce journal.

### new env for super admin
dans .env.docker.example
### ajout des variables d'environnement sur le bonus au premier trajet
nouvelle fonctionnalité dans service trip et booking

adding pawa pay services
