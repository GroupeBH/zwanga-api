# BullMQ en production

Le 23 décembre 2026, les deux tâches API de production ont chargé
`BULLMQ_ENABLED=true`. Le worker desservait alors sept files.
Voir [le journal de la bascule et les contrôles de production](../../infra-aws/docs/CHANGELOG.md)
à l’entrée `INFRA-2026-12-23-002`. Les résultats de recette datés ci-dessous
correspondent aux versions testées à ces dates.

BullMQ `6.7.10` et ioredis `6.1.0` sont verrouillés dans npm. Le client `redis`
historique du cache, du tracking et des OTP n'est pas remplacé.

## SOS administrateurs en préparation locale, 28 décembre 2026

La huitième file `safety-admin-sms-v1` réveille le traitement toutes les dix secondes.
Elle ne contient aucun numéro, texte ou identifiant d’alerte. PostgreSQL conserve les
intentions d’envoi dans `safety_admin_sms`. Si BullMQ est désactivé, le cron de l’API
reprend le même traitement sous verrou SQL. Les push restent dans les files de
notifications de l’API. Voir [la procédure de mise en service](correctifs-2026-12-28-securite.md)
pour la migration, les deux interrupteurs et les contrôles avant activation.

## Périmètre livré

### Imports Google Play et App Store Connect (9 décembre 2026)

La file `store-imports-v1` réveille toutes les 30 secondes le planificateur et le
processeur Stores. `StoreJobsModule` ne charge ni contrôleurs ni cron ; le repli
`StoreScheduler` de l’API ne tourne que lorsque BullMQ est désactivé. Les baux,
intentions, autorisations d’écriture et limites restent dans les services SQL
existants. Les erreurs partielles sont détaillées dans les jobs/records Stores,
distincts des compteurs techniques de réveil BullMQ.

Les paramètres `STORE_*` nécessaires sont explicitement autorisés dans la tâche
worker ; la CI reprend uniquement cette liste depuis la définition API. Avant
activation, confirmer les permissions WIF du **rôle worker**, l’accès Google Play
Reporting/GCS et les permissions Apple. Aucun nouveau flag ni service facturable
de calcul n’est introduit ; deux alarmes CloudWatch supplémentaires sont prévues
quand les workers sont actifs. Les alertes et la purge Stores restent côté API.
Voir [les données, limites et étapes d’activation](../store-management.md).

### Reprise de l'arbitrage KYC Didit (7 décembre 2026)

`kyc-review-sync-v1` réveille chaque minute les décisions admin non confirmées.
Migration `1780000156000` avant API/worker ; même clé Didit serveur avec
`read:sessions` et `write:sessions`. Trois opérations au maximum par passage,
baux et intentions en SQL, reprise idempotente. Une panne fait échouer la relève
pour le monitoring sans perdre la décision. Le worker enregistre le subscriber
transactionnel des notifications pour conserver les mêmes effets KYC que l'API,
sans charger les contrôleurs ni le dispatcher d'envois. Le dispatcher API existant
livre l'outbox après commit. Sans worker, reprise manuelle disponible dans l'admin.
Voir [le contrat d'arbitrage](../finance/kyc-didit-integration.md).

### Expiration des trajets courts ou vides en cours (mise à jour du 14 décembre 2026)

Le module `trips/ongoing-expiry` ajoute la file `ongoing-trip-expiry-v1`, réveillée
toutes les cinq minutes. En l'absence de BullMQ, le cron API équivalent reste
actif ; les baux SQL protègent aussi les exécutions multi-réplicas. Aucun nouveau
flag d'environnement n'est requis.

- Seuls les trajets `ongoing`, non expirés, sont concernés. L'âge part du démarrage
  réel (`startedAt`), ou du départ prévu (`departureDate`) si ce démarrage n'a pas
  été enregistré sur un ancien trajet. Un départ prévu ancien ne suffit pas à
  expirer une course qui vient réellement de commencer.
- **Sans passager actif : plus de 5 heures**, quelle que soit la distance, sans
  appel Google ni besoin de coordonnées. Une réservation `pending`, `accepted`
  ou `boarding_uncertain` non déposée protège le trajet, même avant embarquement.
  Une demande liée encore active, ou introuvable, le protège aussi : l'absence
  d'une réservation ne prouve pas à elle seule que la course commandée est vide.
  Les réservations refusées, annulées, expirées, terminées ou `no_show` ne sont
  pas des passagers actifs ; leurs paiements et leur historique restent intacts.
- **Avec passager : plus de 24 heures et moins de 25 km par la route** (ancien
  seuil : 30 km). La distance est la somme des tronçons routiers Google du départ
  à l'arrivée actuellement enregistrés, en mode conduite, strictement inférieure à 25 000 m.
  Ce n'est ni une distance à vol d'oiseau, ni la distance GPS réellement parcourue.
- Les limites sont strictes : exactement 5 h, 24 h ou 25 km ne suffisent pas.
  La règle des trajets vides est prioritaire, même au-delà de 24 h. Son motif est
  `empty_ongoing_trip_over_5h` et sa distance d'expiration reste `null`, non inventée.
- Vingt candidats au maximum par passage, appels séquentiels bornés à cinq secondes.
  Les routes longues, inconnues ou en erreur sont revérifiées une heure plus tard.
  Un bail abandonné devient récupérable après dix minutes. Une erreur fait échouer
  le job pour le monitoring, sans empêcher le traitement des autres candidats.
- La transaction revérifie le statut, les dates, le bail et les points du trajet.
  Pour les trajets vides, elle revérifie surtout l'absence de passager après prise
  du verrou d'admission et des verrous de réservation : une réservation concurrente
  empêche l'arrêt à 5 heures. Les points ne conditionnent que la règle routière.
  Elle inscrit `expired`, `expiredAt`, `expirationReason` et la distance constatée,
  expire les réservations non déposées et la demande associée encore sélectionnée.
  Les notifications `trip_expired` vont dans l'outbox SQL dans la même transaction.
  Le conducteur est notifié dans les deux cas ; à 24 heures, chaque passager dont
  la réservation expire et l'auteur de la demande liée expirée le sont également,
  sans doublon. L'envoi push réel dépend ensuite du dispatcher API et des jetons
  de notification valides ; une écriture dans l'outbox n'est pas une preuve de réception.
- Aucune validation de dépose, aucun `completedAt`, recalcul de prix, encaissement,
  remboursement ou règlement conducteur n'est déclenché. Les arrivées/paiements
  déjà enregistrés restent intacts ; un paiement antérieur en attente reste un
  dossier à régulariser, pas un remboursement automatique.
- Les triggers SQL empêchent une ancienne sauvegarde GPS de rouvrir le trajet ou
  les réservations expirées. L'historique et le filtre admin incluent `expired`.
  L'activité mobile et l'autorisation lisent SQL ; les listes de lecture mises
  en cache peuvent conserver leur ancienne projection jusqu'à leur TTL habituel.

Déploiement : migration `1780000155000` d'abord, puis API et worker de la même
version. Les règles du 14 décembre réutilisent ce schéma et cette file : pas de
nouvelle migration, variable d'environnement ou ressource AWS. Leur préparation
locale ne les active pas sur le worker déjà en production.
Le worker doit recevoir le paramètre SSM existant `GOOGLE_MAPS_API_KEY` ;
le plan Terraform ajoute cette référence et les alarmes de la nouvelle file.
Ne pas ouvrir le service Google sans clé ou en autorisant un repli à vol d'oiseau.
Valider le rendu `expired` sur les versions mobile/admin avant activation en
production. Les triggers de cette migration ne sont pas créés par `synchronize`.
Le retour arrière refuse de supprimer l'audit si des expirations existent.

Coût : pas de nouveau worker ni de Redis ; appels Directions et deux alarmes
CloudWatch supplémentaires. Surveiller le quota Google, `FailedJobs`,
`OldestWaitingSeconds` et le journal agrégé `ongoing_trip_expiry_sweep`.

Pour un trajet signalé encore actif au-delà de 24 h, vérifier en lecture seule son
statut, `startedAt`/`departureDate`, ses réservations et sa demande, le bail et la
distance routière, puis la version et les erreurs du worker. Si `BULLMQ_ENABLED`
est actif sur l'API, son cron de repli ne tourne pas : un worker absent ou une file
en échec peut laisser ces trajets actifs. Un trajet occupé dont l'itinéraire est
inconnu/en erreur reste protégé ; aucune approximation géographique ne l'expire.

Validation locale du 14 décembre 2026 : 68 tests ciblés passent (29 unitaires,
39 PostgreSQL/PostGIS isolés, Node et PostgreSQL en UTC), ainsi que les 32 contrôles
d'architecture et TypeScript `--noEmit`. Le scénario réel Redis/BullMQ/SQL des
deux expirations passe, y compris le rejeu et les notifications non dupliquées.
Aucun push réel, SMS, paiement, changement AWS ou déploiement n'a été effectué.
La recette BullMQ élargie n'est pas entièrement validée : 5 scénarios passent,
3 scénarios SMS échouent par délai d'attente, le smoke test du worker compilé
échoue sur `store-imports-v1`, et le navigateur admin n'est pas exécuté.
L'artefact de smoke test `tmp/jobs-e2e/backend-dist` date du 7 décembre et ne
contient pas cette file Stores : il doit être reconstruit avant de refaire ce
contrôle. Les délais SMS restent à diagnostiquer séparément. Ces limites ne sont
pas une preuve du fonctionnement, ni d'un défaut, du worker de production.

### Autres traitements

| Traitement | Avant | Avec `BULLMQ_ENABLED=true` sur les API |
| --- | --- | --- |
| Relève des campagnes SMS | Cron API toutes les 10 s | Scheduler `sms-marketing-v1`, worker séparé |
| Archivage et purge des preuves KYC | Cron API chaque minute | Scheduler `kyc-evidence-v1`, worker séparé |
| Vérification des noms de profil | Cron API chaque minute, actif après migration et déploiement | Scheduler `profile-name-review-v1`, lots de 100 ; aucun paramètre d'activation dédié |
| Analyse des annonces de mises à jour | Cron API toutes les 30 s | Scheduler `app-updates-v1`, worker séparé ; conserve `APP_UPDATES_ENABLED` de l'API |
| GPS, dispatch, progression/embarquement/dépose, alertes de trajet | Traitements actuels | Inchangés |
| Paiements, portefeuilles, recouvrement, OTP | Traitements actuels | Inchangés |
| Expiration des trajets en cours | Cron API toutes les 5 min | `ongoing-trip-expiry-v1` |
| Imports Stores | Cron API toutes les 30 s si la bascule sélective est désactivée | `store-imports-v1` traite les imports demandés. `STORE_SYNC_ENABLED` régit la création automatique des imports |
| Reprise de l’arbitrage Didit | Worker ou reprise manuelle dans l’admin | `kyc-review-sync-v1` chaque minute, sans cron API équivalent. L’activation de l’arbitrage reste indépendante |
| Campagnes push, autres maintenances | Traitements actuels | Inchangés |

Le worker programme les réveils et PostgreSQL conserve les enregistrements
métier. Toute migration d’un autre cron demande sa propre recette métier et
des tests de concurrence.

`start:jobs` ne charge **ni AppModule ni ScheduleModule**, aucun contrôleur métier,
aucun gateway WebSocket et aucun autre cron. Le seul endpoint est
`127.0.0.1:5201/health/live`, utilisé par ECS, sans ALB.

## Durabilité et sécurité

- Les intentions SMS, budgets globaux, autorisations, désinscriptions et baux restent
  en PostgreSQL. KYC conserve ses révisions, baux, tentatives et purges. Aucune
  nouvelle migration SQL pour le moteur BullMQ lui-même ; les migrations métier
  SMS/KYC et `1780000151000-ProfileNameReview` doivent être appliquées avant démarrage.
- Redis contient uniquement `{version:1}` : pas de téléphone, texte, URL signée,
  jeton, document ou information personnelle. Les files séparées empêchent une
  capture KYC longue de bloquer les SMS, la revue des noms ou les annonces de mise à jour.
- `upsertJobScheduler` avec identifiants stables ; concurrence locale **et globale**
  de 1 par file, y compris pendant un rolling deployment. Pool SQL limité à 3 par
  worker (jusqu'à 12 connexions pour 2 workers en rolling à 200 %).
- Les jobs sont des signaux de relève : `attempts=1`. Les reprises métier utilisent
  les politiques SQL existantes, notamment **pas de renvoi automatique d'un SMS
  dont l'acceptation fournisseur est incertaine**. Un job bloqué peut être repris
  par BullMQ : la sécurité finale dépend toujours des baux/écritures SQL, pas
  d'une promesse d'exécution « exactement une fois ».
- Maintien des schedulers toutes les minutes après reconnexion/recréation de Redis.
  Les files métier restent récupérables en base après perte de Redis. Le Valkey
  managé utilise snapshots 7 jours + réplication ; ce n'est pas une garantie AOF
  ou de non-perte des derniers signaux. Ils sont recréables ; les enregistrements
  métier ne dépendent pas de leur conservation.
- Redis dédié, TLS vérifié en production, AUTH, `noeviction` vérifié par `INFO
  memory` au démarrage puis chaque minute. Pas de repli sur le cache, ni partage
  simplement via un numéro de DB différent. Les alias DNS différents doivent
  aussi être vérifiés par l'opérateur : le contrôle local compare les endpoints.
- Métadonnées conservées : maximum 100 jobs terminés/1 h, 500 échoués/7 jours,
  flux d'événements limité à environ 1 000. Les durées de rétention BullMQ sont
  nettoyées à l'occasion des traitements, pas par un timer d'effacement garanti.
- Arrêt propre SIGTERM/SIGINT : arrêter les prises, attendre les tâches en cours,
  fermer Redis puis SQL. Limite processus 110 s, délai ECS 120 s. Une capture KYC
  plus longue peut être interrompue ; son bail SQL permet la reprise après expiry.
- Activer BullMQ ne valide **aucune** campagne et n'active pas les prérequis
  Mobishastra. `SMS_MARKETING_PROVIDER_CONFIRMED` et le lien de désinscription
  restent requis. Les OTP ne sont pas déplacés.

## Configuration locale

API : conserver `BULLMQ_ENABLED=false` tant qu'aucun worker n'est prêt. Il n'ouvre
alors aucune connexion BullMQ. Pour un environnement de recette isolé :

1. Démarrer un Redis distinct (port distinct, `maxmemory-policy noeviction`, AUTH,
   persistance adaptée), et une base de recette déjà migrée.
2. Configurer `BULLMQ_REDIS_URL` dans le fichier privé de recette, un préfixe
   `BULLMQ_PREFIX` propre à cet environnement, et `BULLMQ_ENABLED=true` pour le worker.
   Ne pas recopier les identifiants de production.
3. `npm run build`, puis `npm run start:jobs` dans un processus séparé. Ne pas lancer
   le worker depuis PM2/API automatiquement. Vérifier sa santé locale.
4. Redémarrer ensuite les API de recette avec `BULLMQ_ENABLED=true`. Les six
   planificateurs API couverts par la bascule cessent de lancer leurs traitements.
   Les autres continuent.

Les rappels de nom sont actifs après migration et déploiement, sans variable
d'environnement dédiée. Leur émission reste assurée par la file de notifications PostgreSQL de
l'API ; BullMQ ne fait que déclencher l'analyse. Voir [la procédure dédiée](profile-name-review.md).

Le préfixe des schedulers est celui du worker ; il doit être identique entre ses
réplicas et distinct entre environnements. Ne pas utiliser `keyPrefix` d'ioredis.

## Infrastructure préparée et coût

Voir `infra-aws/background-jobs.tf` et `background-jobs-monitoring.tf` :

- service Fargate jobs, 0,25 vCPU / 1 Gio, 0 worker par défaut, 1 à 2 explicitement,
  pas d'autoscaling automatique dans cette étape ; même architecture/image que l'API ;
- Valkey 7.2 dédié, deux `cache.t4g.micro`, Multi-AZ/failover, TLS/AUTH/KMS ;
- aucun inbound worker, sorties limitées DNS/HTTPS, PostgreSQL, son Valkey et
  TCP/3128 vers le SG existant du proxy Mobishastra ; règles additives, sans toucher
  celles des API ni gérer le state du proxy ;
- IAM worker limité à `kyc/evidence/*` et aux versions de ce préfixe. Secrets
  injectés depuis une liste contrôlée ; aucun JWT ni identifiant de paiement.
  Le rôle d'exécution partagé garde la permission existante de lire le préfixe SSM
  applicatif ; ce n'est pas une isolation IAM complète de ce rôle technique.
- logs KMS, heartbeat, échecs, attente BullMQ, mémoire des deux nœuds vers SNS.

Estimation **illustrative**, prix enregistrés le **10 novembre 2026** en
eu-central-1, 744 h, hors taxes/remises/crédits : Valkey +21,43 USD/mois ; un worker
+9,97 ; son IPv4 +3,72. **Environ +35,12 USD/mois**, soit **198,71 USD** sur le
modèle existant à 163,59 USD. Logs/métriques/S3/transferts, bursts et déploiements
peuvent ajouter davantage. Le budget 175 USD n'est donc plus respecté par ce modèle.
Ne pas réduire silencieusement RDS, l'API ou le cache pour compenser. Aucun coût
nouveau n'est engagé tant qu'aucun apply n'a été autorisé.

## Déploiement progressif, à faire après validation et accord de coût

Les garde-fous de scan de secrets restent bloquants. Cette intégration ne réalise
ni la rotation des secrets précédemment signalés ni la purge de l'historique ;
vérifier séparément la clôture de cet incident avant la mise en production.

1. Avant la première CI modifiée, appliquer uniquement un **plan complet relu** avec
   les flags jobs encore désactivés : cela prépare notamment les permissions CI
   (lecture du seul flag SSM, déchiffrement limité à son contexte KMS, service/famille
   jobs). Ne jamais appliquer un plan qui réduit RDS/Redis/API ou retire les alertes.
2. Pour provisionner : garder `enable_background_jobs=false`,
   `background_jobs_desired_count=0` et fournir le SG existant du proxy dans le
   fichier opérateur privé. Le profil `profiles/background-jobs.prepare.tfvars.json`
   active seulement l'infrastructure dédiée ; son Redis est déjà facturable.
   Depuis `infra-aws`, exemple de préparation (ne pas committer le plan) :

   ```bash
   terraform plan -var-file=operators.tfvars -var-file=profiles/background-jobs.prepare.tfvars.json -out=jobs.prepare.tfplan
   terraform show jobs.prepare.tfplan
   # Seulement après revue et autorisation : terraform apply jobs.prepare.tfplan
   ```

3. Déployer le code par CI : migrations, épinglage du worker au même digest que
   l'API, puis déploiement API. À desired=0, aucun worker n'est démarré. Le script
   ne change jamais le dimensionnement. La CI bloque si le flag API est déjà true
   alors que le worker manque/est arrêté, ou si le déploiement worker échoue/rollback.
4. Après épinglage, passer `background_jobs_desired_count=1` via un nouveau plan
   complet relu, toujours flag API false. Surveiller SQL, heartbeat et les métriques
   des files. Les baux SQL protègent le court chevauchement avec les cron API ; ne pas
   profiter de cette phase pour lancer une campagne de masse.
5. Vérifier les permissions S3, le proxy privé, le Sender ID, les migrations et
   la recette SMS synthétique/Didit avant toute campagne réelle. Ne pas désactiver
   les contrôles métier pour obtenir une santé verte.
6. Passer `enable_background_jobs=true` via plan revu, puis redéployer les API.
   ECS lit SSM au démarrage des conteneurs. Vérifier que toutes les tâches API
   ont été créées après la nouvelle version du paramètre, que la révision et
   l’image sont celles attendues et qu’un seul déploiement est actif.
   Surveiller les cibles ALB et les sept files pendant au moins 30 minutes.

Ne pas réutiliser le profil de préparation lors d'une application ultérieure après
la bascule : il contient volontairement desired=0/enable=false. Reporter la décision
retenue dans les variables opérateur privées pour éviter une régression.

Staging EC2/Ansible n'est **pas** basculé automatiquement : conserver le flag false
jusqu'à l'ajout explicite du processus worker et du Redis dédié dans cette racine.
Ne pas importer les paramètres BullMQ de production dans staging.

## Surveillance et retour arrière

Heartbeat/health mesurent l'orchestrateur, **pas** la livraison SMS ou la qualité KYC.
Les alarmes `OldestWaitingSeconds`/`FailedJobs` portent sur les signaux BullMQ des sept files,
pas le stock des campagnes et archives en PostgreSQL. Examiner aussi les compteurs
et erreurs métier existants dans l'admin et les logs. Les erreurs métier déjà
traitées par les services restent dans SQL/logs et ne font pas forcément échouer
le signal BullMQ. Mesurer le retard métier avant toute augmentation de concurrence.

### Retour à la configuration précédant la bascule

1. Dans le fichier privé `operators.tfvars`, rétablir `enable_background_jobs=false`.
   Conserver l’infrastructure et le worker. Pour rétablir aussi le cron des
   imports Stores, vérifier que la révision API contient
   `STORE_IMPORTS_BULLMQ_ENABLED=false`. Si cette option est activée, elle
   transfère les imports au worker même lorsque le réglage global vaut faux.
2. Depuis `infra-aws` sous WSL, définir `plan` comme chemin d’un nouveau
   fichier dans un répertoire privé hors du dépôt. Générer un plan complet
   avec `terraform plan -var-file=operators.tfvars -out="${plan:?}"`.
   Vérifier le compte, la région et le plan. Pour cette bascule seule,
   attendre une unique mise à jour de `BULLMQ_ENABLED` dans SSM.
   Appliquer le plan vérifié avec `terraform apply "${plan:?}"`.
3. Vérifier le paramètre SSM, la santé des cibles et l’absence de déploiement
   concurrent. Renouveler les tâches sur la révision API active en limitant
   la commande d’écriture à une tentative. En cas de réponse perdue, lire
   les déploiements ECS avant de réessayer.

   ```bash
   AWS_MAX_ATTEMPTS=1 aws ecs update-service --region eu-central-1 \
     --cluster zwanga-api-production-cluster --service zwanga-api-production-api \
     --force-new-deployment --query 'service.deployments[?status==`PRIMARY`].id' --output text
   ```

4. Confirmer le nouvel identifiant de déploiement, les heures de création
   des tâches, les deux sondes et la reprise des traitements. Le retour
   automatique d’ECS à une ancienne révision ne restaure pas la valeur SSM.

L’arrêt du worker est une opération distincte. Sans worker, les décisions
Didit non confirmées nécessitent une reprise manuelle. Conserver Redis, ses
snapshots et les tables métier. Ne jamais vider une file ni réémettre un SMS
incertain pour tester la reprise. En panne de Redis, les traitements attendent
jusqu’au rétablissement du service ou à la remise en route explicite des crons.

## Validation locale

- `npm run test:jobs:redis` : serveur local jetable authentifié, aucun `.env`, SQL
  applicatif ou fournisseur. Deux réplicas, concurrence globale, scheduler unique,
  remplacement de worker, recréation de scheduler, payload rejeté et drainage testés.
- Tests configuration/cutover, régression SMS/KYC, déploiement simulé et budget.
- Résultats de la première recette du 27/11 : les 5 scénarios Redis jetable passent ; les 43 tests SMS
  PostgreSQL jetable et les 23 contrôles Node CI/IAM/budget passent. Les suites
  configuration, bootstrap Nest, HTTP SMS, politiques et KYC simulé passent aussi.
  Audit npm de production : aucune vulnérabilité signalée au moment du contrôle.
- `terraform validate` n'effectue ni plan live ni preuve de permissions AWS.
- La compilation et ces tests ne valident ni l'ARM ECS réel, ni le failover AWS,
  ni un seuil de 750/1 000 trajets. Refaire la CI sous Node >=24.22.1 ; Node local
  est actuellement 24.11.0.

## Recette inter-applications du 27 novembre 2026

**Verdict de la recette initiale : chaîne BullMQ validée dans l'environnement
local isolé ; recette utilisateur complète non validée. Trois défauts admin ont
d'abord été rapportés sans correction, à la demande de l'utilisateur. Ils ont
ensuite été corrigés localement sur sa nouvelle demande (voir ci-dessous).
Aucun changement en production.**

### Scénarios exécutés

- Régressions complémentaires : **239/239 tests backend** (15 suites SMS,
  configuration/boot worker et preuves KYC), **13/13 tests admin SMS**,
  **39/39 tests JavaScript du parcours/SDK Didit mobile**, **11/11 contrôles
  Node de configuration jobs, déploiement simulé et permissions KMS**.
  Compilation Nest réussie. La limite volontaire de heap de 768 Mio était
  insuffisante ; relance réussie seule avec `--max-old-space-size=1536`.
- **7/7 tests Redis réels** : deux réplicas, un seul traitement simultané par
  file, scheduler unique/recréé, remplacement du worker, rejet des payloads
  inattendus, erreurs expurgées, drainage, reconnexion après fermeture forcée des
  connexions et refus d'un serveur configuré `allkeys-lru`. Ce dernier test
  provoque volontairement l'avertissement BullMQ sur la politique d'éviction.
- **7/7 scénarios inter-applications** : HTTP Nest réel, PostgreSQL jetable et
  migrations SMS/KYC ciblées, Redis jetable authentifié, services applicatifs réels.
  Les définitions de requêtes proviennent des dépôts admin/mobile, pas de copies
  des contrats API dans les tests.
- Campagne créée/testée/lancée via le client admin : elle reste en SQL sans
  worker, les cron API ne consomment plus, le redémarrage du worker la traite.
  Rejeu de lancement et deux instances de service/worker : aucun SMS doublonné
  dans les scénarios exercés. Une désinscription ou annulation avant relève
  empêche l'envoi. Un résultat fournisseur incertain n'est pas renvoyé à la reprise.
- Hook mobile `useDiditKycFlow` réel : création de session, résultat SDK simulé,
  synchronisation HTTP et approbation KYC. L'archive attend le worker ; une panne
  simulée laisse le travail en SQL sans annuler l'approbation. Après reprise :
  trois images et trois pièces annexes archivées via le code de stockage réel,
  accès admin privé, refus HTTP 403 pour le passager, purge et maintien du KYC.
- Chromium isolé avec les composants SMS admin, RTK Query et dialogue de
  confirmation réels : création, audience, test, lancement **après rechargement
  de contournement**, puis statut « Terminée » reçu par le polling normal.
  Un seul appel au fournisseur simulé pour ce destinataire ; aucune requête
  externe du navigateur et aucune exception JavaScript observées.
- Processus `dist/background-jobs/main.js` réellement démarré : santé HTTP 200,
  route métier HTTP 404, heartbeat EMF présent, arrêt propre code 0. Sous Windows,
  le harnais émet SIGTERM dans le processus via IPC pour appeler le gestionnaire
  réel ; ce n'est pas un test de signal POSIX/Fargate.

Observation finale de la dernière exécution : file SMS, 20 jobs terminés ; file KYC,
4 terminés ; zéro job échoué, actif ou en attente immédiate ; un job différé
par file (prochaine relève périodique normale). Les nombres de jobs terminés
varient avec les relèves automatiques. Les payloads vérifiés restent `{version:1}`.

Attention : l'erreur KYC injectée produit volontairement une reprise **métier SQL**,
pas un échec BullMQ. Une file verte ne suffit donc pas à certifier le traitement
des archives ou la livraison des SMS. Contrôler aussi les états et compteurs SQL.

### Défauts admin reproduits lors du premier passage — historique

1. **Bloquant pour l'envoi sans rechargement** : après « M'envoyer un test »,
   « Enregistrez vos modifications. » reste affiché et le bouton d'envoi est
   désactivé. `CampaignEditor.tsx`, fonction `sameDraft`, compare deux
   `JSON.stringify` ; PostgreSQL JSONB change l'ordre des clés de l'audience,
   alors que son contenu est identique. Le test vérifie l'égalité des objets et
   l'inégalité des chaînes. Recharger la campagne réhydrate le brouillon et
   permet de poursuivre la recette. Un résultat vert avec ce contournement
   **ne clôture pas le défaut**.
2. **Affichage incohérent après rechargement** : `AudienceBuilder.tsx` initialise
   `listText` une seule fois, avant le chargement asynchrone de l'audience.
   La zone de numéros et son compteur peuvent rester vides (« 0 numéro reconnu »)
   alors que l'audience enregistrée et l'estimation contiennent un destinataire.
   Ce n'est pas une perte SQL ; ne pas modifier la campagne à l'aveugle.
3. **Destinataire figé dans un état ancien** : `CampaignDetail.tsx` actualise la
   campagne toutes les 10 s et les destinataires toutes les 15 s, puis arrête les
   deux actualisations dès que la campagne est terminée. Reproduit : compteur
   « Envoyés : 1 », API destinataires `sent`, mais ligne encore « En attente »
   après 16 s supplémentaires. Prévoir un dernier rafraîchissement des destinataires
   à la transition terminale ; aucun changement n'a été effectué dans ce tour.

Lors de ce premier passage, aucun fichier source de `zwanga-admin` n'avait été
modifié. Recommandations : comparer sémantiquement le brouillon et synchroniser la liste lors du
chargement initial sans écraser une saisie en cours, avec tests de régression.
Captures locales synthétiques : `tmp/jobs-e2e/admin-dirty-blocker.png` et
`tmp/jobs-e2e/admin-completed.png` (artefacts ignorés par Git).

### Correctifs admin autorisés et appliqués ensuite le 27 novembre

- `sameSmsDraft` compare les champs indépendamment de l'ordre des clés JSON.
  Création et mise à jour reprennent les valeurs enregistrées, sans écraser une
  saisie plus récente pendant la requête. Les contrôles de révision/test restent actifs.
- `AudienceBuilder` hydrate les numéros chargés après le premier rendu, sans
  effacer une frappe partielle ni reformater le texte à chaque changement.
- `CampaignDetail` force un dernier rafraîchissement des destinataires au passage
  à `completed`, `cancelled` ou `failed`, après une éventuelle requête ancienne
  encore en cours. Le rafraîchissement ne boucle pas ; pages/filtres réouverts
  relisent le serveur.
- Aucun CSS ni structure visuelle modifié. Aucun changement de `.env` ni du
  fonctionnement des workers/backend métier. 22 tests admin et le contrôle
  TypeScript ciblé passent.
- Le test navigateur ne tolère plus le contournement : il doit lancer la campagne
  **sans rechargement**, voir le destinataire **Envoyé**, puis vérifier sur un
  second brouillon non envoyé la restitution des numéros après réouverture.
  Capture : `tmp/jobs-e2e/admin-audience-reloaded.png`.
- Rejeu après corrections : **7/7 scénarios d'intégration réussis**, y compris
  le navigateur sans contournement et l'arrêt du worker compilé. Dernière
  observation : 18 signaux SMS et 4 KYC terminés, aucun échec/actif/en attente
  immédiate, un prochain signal différé par file. Aucun appel fournisseur réel.
- Le nettoyage du profil Chromium utilise des reprises asynchrones bornées pour
  laisser Windows libérer les fichiers après l'arrêt. Le profil jetable laissé
  par un premier échec de nettoyage a été supprimé ; aucun profil personnel touché.

### Reproduire sans fournisseurs ni configuration de production

Pré-requis : dépendances backend/admin/mobile installées, dépôts frères
`../zwanga-admin` et `../zwanga`, binaires PostgreSQL explicitement désignés,
Redis local (Windows : distribution WSL Ubuntu), Chromium pour la partie écran.
Le runner filtre l'environnement ; il ne charge pas `.env`, ne réutilise pas la
base applicative et ne vide jamais un Redis existant. Les services et répertoires
jetables qu'il crée sont arrêtés/nettoyés à la fin normale de la recette.

PowerShell, depuis le backend :

```powershell
node --max-old-space-size=1536 node_modules/typescript/bin/tsc -p tsconfig.build.json --outDir tmp/jobs-e2e/backend-dist --incremental false
node --max-old-space-size=512 test/jobs-e2e/build-admin.cjs
$env:AUDIT_TEST_POSTGRES_BIN = 'C:\Program Files\PostgreSQL\18\bin'
# Adapter à un Chromium installé ; ne pas utiliser le profil personnel du navigateur.
$env:JOBS_E2E_CHROME = 'C:\chemin\vers\chromium\chrome.exe'
npm.cmd run test:jobs:redis
npm.cmd run test:jobs:e2e
```

Sans `JOBS_E2E_CHROME`, le scénario navigateur est **ignoré**, pas validé. Le worker
de test utilise un port de santé éphémère via un préchargement réservé au banc ;
le contrat de production `127.0.0.1:5201` est toujours vérifié, sans occuper ce
port ni arrêter le worker local. La compilation séparée ci-dessus ne remplace
pas le `dist` du backend en cours d'exécution. Ces tests inter-dépôts ne sont pas ajoutés à la CI
backend seule, qui ne dispose pas nécessairement des deux autres dépôts.

### Limites explicites

- Mobishastra, Didit, SDK/caméra natifs et S3 sont simulés : aucun SMS, document
  personnel ou objet AWS réellement envoyé. Le stockage utilise les traitements
  réels, mais une interface S3 en mémoire.
- Le navigateur exécute les vrais composants admin dans un hôte de recette, pas
  le serveur Next complet : login, middleware, CSS global et déploiement non certifiés.
- Le mobile est testé au niveau JavaScript/hook/API, **pas sur téléphone ni
  émulateur Android/iOS**. Reprendre la recette native sur appareils avant livraison.
- La fixture d'identité est réduite ; seules les migrations SMS/KYC et de revue des noms concernées
  sont appliquées. Ce test ne remplace pas la répétition de toutes les migrations
  de production, la CI sur la version Node requise ou un test de charge.
- Ni TLS/KMS/IAM réels, ni Multi-AZ/failover AWS, ni capacité 750/1 000 trajets ne
  sont validés par cette recette. Le fonctionnement des trajets n'est pas déplacé
  vers BullMQ dans cette intégration.

### Reprise du 30 novembre : troisième file et correction du profil

Le scénario interapplications exécute désormais réellement `profile-name-review-v1`,
en plus des files SMS et KYC. Il vérifie la création d'un unique rappel malgré les
rejeux, le routage mobile vers `/edit-profile`, le refus HTTP d'un nom fantaisiste
ou d'un compteur injecté, puis la correction via le vrai `UsersService` et PostgreSQL.
La correction rend le rappel déjà en attente non distribuable ; le redémarrage
du worker ne recrée pas de rappel. Aucun push fournisseur n'est envoyé.

Le processus worker compilé doit terminer une tâche sur chacune des trois files,
exposer seulement sa santé et ses métriques, puis sortir normalement. Les
conditions navigateur attendent maintenant la création du document HTML après
navigation, sans masquer les exceptions JavaScript réelles. Résultat du rejeu :
8 scénarios réussis, aucun ignoré, trois files sans tâche échouée.

Références officielles : [production et noeviction](https://docs.bullmq.io/guide/going-to-production),
[Job Schedulers](https://docs.bullmq.io/guide/job-schedulers/),
[connexions](https://docs.bullmq.io/guide/connections),
[arrêt propre](https://docs.bullmq.io/guide/workers/graceful-shutdown).
