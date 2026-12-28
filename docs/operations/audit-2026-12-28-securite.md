# Audit de sécurité du backend Zwanga — 28 décembre 2026

## Décision proposée

**Ne pas donner de feu vert inconditionnel à la prochaine livraison.** Les premiers contrôles portent sur les secrets déjà exposés, les privilèges PostgreSQL et la confidentialité des alertes d’urgence. Vérifier aussi les réglages de preuve du numéro et de signature Didit sur la révision ECS candidate. Les résultats locaux ne permettent pas de conclure à une compromission ou de certifier la production.

| Priorité | Action | Responsable proposé | Preuve attendue |
| --- | --- | --- | --- |
| Immédiate | Clore l’incident de clé Apple (01) | Exploitation | Révocation documentée et accès de remplacement validé |
| Avant livraison | Retirer les téléphones des journaux et contrôler le rattachement des alertes (02, 05) | Backend et exploitation | Tests d’autorisation et absence de données personnelles dans les sorties |
| Avant livraison | Vérifier le rôle SQL, la preuve du téléphone et la signature Didit (03, 04, 06) | Infrastructure et identité | Matrice de droits et de configuration validée sur le candidat |
| Avant toute promesse de secours | Confirmer ce que l’alerte transmet réellement (07) | Produit et opérations | Parcours de réception vérifié ou limitation annoncée |
| Avant la prochaine publication Docker | Isoler la publication et figer les actions (08) | CI | Une demande de fusion construit sans secret de publication |
| Prochain cycle | Encadrer les coûts, la conservation, les services locaux et les restaurations (09 à 12) | Équipe technique | Tests et contrôles indiqués ci-dessous |

La gravité reflète l’impact et les conditions nécessaires. **Confirmé** décrit le code ou les tests observés. **Conditionnel** indique qu’un réglage, une permission effective ou un état externe décide du risque. Les numéros ci-dessous sont propres à ce rapport. Les références A1, N10, etc. renvoient aux audits antérieurs.

## Périmètre et méthode

- Dépôt `zwanga-backend`, branche `LAB-8-Mettre-en-place-le-parrainage-dans-la-plateforme`, base `71fc9bc`. L’état initial compte 47 fichiers suivis modifiés et 18 entrées non suivies. Le rapport inclut les modifications locales, dont les migrations `1780000184000`, `1780000185000` et `1780000186000`. Cette base ne constitue pas à elle seule un candidat reproductible.
- Revue des contrôles NestJS, de l’accès aux données, des paiements, des intégrations, de Terraform, de la CI et de Docker. Suivi ciblé des constats de décembre cités dans ce rapport. Seuls les tests existants et les vérifications locales ont été utilisés sur le projet.
- Inventaire statique par analyse TypeScript des décorateurs directs, hors fichiers `*.spec.ts`. Sur 1 210 fichiers TypeScript, 116 classes de contrôleur dans 101 fichiers définissent 816 méthodes HTTP. 80 portent `@Public` directement ou via leur classe, 345 portent `@Roles` et 9 portent `@RequireFinanceOtp`. On dénombre aussi 3 passerelles, 16 gestionnaires `@SubscribeMessage` et 56 méthodes `@Cron`. Ces ensembles se recoupent. L’inventaire ne résout ni les décorateurs composés, ni les modules activés à l’exécution, ni les autorisations métier dans les services.
- Périmètre local uniquement. Aucun changement applicatif, de configuration ou d’infrastructure. Aucune requête vers la production Zwanga, aucun envoi de SMS, aucune décision KYC, aucun mouvement d’argent. Les prestations externes des tests sont simulées. Les vérifications npm et documentaires utilisent des sources externes. Aucune valeur de secret n’est reproduite.

## Priorité immédiate et gravité élevée

### 01 — La clôture de l’incident de clé Apple reste à prouver

**Incident documenté, état actuel inconnu.** `infra-aws/docs/CHANGELOG.md:1582-1584` distingue la correction de l’affichage et la rotation de la clé exposée. Le contrôle de l’historique actuel ne prouve aucune révocation. L’accès résiduel dépend des permissions et de l’état de l’ancienne clé.

- Vérifier dans App Store Connect la révocation de la clé concernée et les événements disponibles depuis l’exposition. Si elle est encore active, la révoquer sans délai et rétablir l’intégration avec un accès limité. Contrôler séparément les autres secrets déjà affichés en clair, y compris les identifiants partagés entre environnements.
- Conserver la date, l’identifiant non secret, le résultat du contrôle et la validation d’un import en lecture. Garder les valeurs hors du rapport, des tickets et des sorties de terminal. Voir les [consignes OWASP de révocation](https://cheatsheetseries.owasp.org/cheatsheets/Secrets_Management_Cheat_Sheet.html).

### 02 — Les alertes de sécurité écrivent les numéros des tiers dans les journaux

**Confirmé dans le code.** `src/safety/safety.service.ts:272-277,680-708` transmet les numéros des contacts actifs à `logger.warn` avec l’identifiant du compte et la nature de l’alerte. `src/common/logger/logger.formats.ts:5-10,15-36` conserve le texte de ce message. Les journaux peuvent donc associer des proches à une situation sensible. Leur diffusion effective et leur durée de conservation restent inconnues.

- Remplacer la liste par un compteur, un identifiant technique de l’événement et son résultat. Examiner les accès et la rétention des journaux déjà produits avec l’équipe habilitée. Préserver les éléments nécessaires au suivi d’incident.
- Tester les sorties JSON et console avec des valeurs entièrement fictives, y compris les erreurs de notification. Vérifier l’absence de numéro, nom, position précise et jeton. Voir les [recommandations OWASP sur les données de journalisation](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html).

### 03 — Terraform partage le compte maître RDS avec l’API et le worker

**Confirmé dans Terraform, droits effectifs à vérifier** (S4). `infra-aws/database.tf:15-24` définit le propriétaire initial. `infra-aws/ssm.tf:12-16,98-99` réemploie ces identifiants dans `DATABASE_URL`. La référence générée rejoint les secrets de l’API dans `infra-aws/ecs.tf:61-70` et du worker dans `infra-aws/background-jobs.tf:50,61-65,240`. Une erreur d’écriture ou un incident dans un processus applicatif aurait une portée étendue sur la base. L’étendue exacte des droits doit être mesurée pour chaque rôle connecté.

- Relever les droits réels de chaque processus sans imprimer les URL. Séparer les identités API, worker, migration et restauration. Limiter les droits par schéma, table, séquence et fonction, y compris les privilèges par défaut des futurs objets. Réserver les changements de structure au rôle de migration.
- Tester sur une copie anonymisée les écritures métier, les fonctions SQL, les travaux BullMQ et le refus des opérations administratives pour les rôles d’exécution. Basculer progressivement avec validation des connexions et procédure de retour. [AWS recommande des comptes applicatifs limités](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/UsingWithRDS.MasterAccounts.html).

### 04 — Une configuration dégradée peut désactiver la preuve d’origine Didit

**Élevée si la combinaison est active.** `src/users/didit-kyc.service.ts:858-875` exige par défaut une signature. Si l’option est explicitement désactivée et si les deux secrets possibles sont absents, la vérification retourne `bypassed`. Dans `:341-381`, la relecture obligatoire de la décision fournisseur protège le mode `simple`. Le mode dégradé ne bénéficie pas de cette exigence. L’intégrité des décisions dépend alors de la configuration et de la disponibilité du fournisseur. Le fichier local impose la signature et contient un secret. Aucune conclusion sur ECS.

- Interdire ce mode hors tests isolés. Si les webhooks Didit sont utilisés, vérifier le secret au démarrage et refuser tout traitement sans preuve authentifiée. Préserver le contrôle du lien entre dossier, session et compte.
- Couvrir en tests de configuration les options contradictoires et l’indisponibilité du fournisseur. Exiger que l’état du dossier reste inchangé quand la preuve manque.

## Gravité moyenne et risques conditionnels

### 05 — L’alerte ne vérifie pas le lien de l’auteur avec la course

**Confirmé sur le parcours relu.** Le contrôleur authentifie l’auteur et lui attribue l’alerte (`src/safety/safety.controller.ts:34,89-93`). `src/safety/safety.service.ts:243-272` vérifie l’existence du trajet et de la réservation séparément. Il manque un contrôle explicite de la participation et de la cohérence du couple. Le DTO accepte tous les types de la liste interne (`src/safety/dto/safety-alert.dto.ts:5-13`). Le risque porte sur l’intégrité du dossier d’alerte. Aucune lecture des données d’un tiers n’a été démontrée.

- Valider la participation, la relation entre réservation et trajet et les types autorisés pour chaque source. Réserver les événements internes au serveur. Conserver un chemin d’alerte sans trajet si le contexte est incertain, pour éviter de perdre un signalement légitime.
- Tester avec des comptes fictifs le conducteur, le passager, le tiers, les références incohérentes et l’absence de trajet. Voir les [contrôles d’autorisation par objet d’OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html).

### 06 — La preuve du numéro à l’inscription dépend d’un réglage facultatif

**Confirmé localement, à vérifier sur ECS** (N10). `src/auth/auth.service.ts:241-244,292-295,1241,1599,1635-1659` utilise `REGISTRATION_PHONE_OTP_REQUIRED`, désactivé par défaut et dans le fichier local. Sans justificatif, le parcours permet une création avec numéro non vérifié. La création classique marque le compte en attente de KYC. Cela peut immobiliser le numéro d’un tiers et alourdir la récupération. Un compte ainsi créé n’obtient pas automatiquement le statut vérifié.

- Contrôler le réglage effectif et la compatibilité des clients mobiles encore supportés. Exiger une preuve consommable une seule fois pour toute nouvelle association de numéro, y compris Google et Apple. Prévoir une transition et un parcours support pour les comptes existants.
- Tester à la fois la première création, la preuve déjà consommée, un autre numéro, l’expiration et la reprise après erreur. Conserver les plafonds OTP et la restriction géographique.

### 07 — La création d’une alerte ne garantit aucune réception par un tiers

**Écart fonctionnel confirmé, priorité élevée si le produit promet une assistance extérieure** (H1). `src/safety/safety.service.ts:274-277,680-727` peut enregistrer l’alerte sans contact disponible. Avec des contacts, l’envoi vers ceux-ci reste à implémenter. La notification présente cible le jeton du titulaire. `src/safety/trusted-contact-policy.ts:1-4` documente un choix de partage manuel pour d’autres messages de trajet. Ce choix ne tranche pas le contrat du SOS. Le libellé actuel du mobile n’a pas été vérifié.

- Distinguer dans le produit les états enregistré, transmis et reçu. Tant que la réception n’est pas vérifiée, ne promettre aucune intervention. Définir le destinataire, les consentements, la supervision et le traitement des échecs avant d’activer un canal.
- Recette sur destinataires fictifs avec succès, absence de contact, panne du fournisseur et reprise sans doublon. Ne pas activer silencieusement les SMS aux proches.

### 08 — La publication Docker Hub est accessible dans les demandes de fusion internes

**Confirmé dans le workflow, exécution dépendante des droits GitHub.** `.github/workflows/docker-publish.yml:4-9,23-26,39-61,66-93` autorise la publication pour un push sur `master` et une PR issue du même dépôt. Le job récupère alors le secret Docker Hub et utilise des actions référencées par version majeure. Les PR issues de forks suivent la construction sans publication. Le tag `latest` est limité à `master`. Le workflow AWS sur `release` est distinct.

- Séparer construction des PR et publication depuis une référence protégée, réserver les secrets à l’environnement de publication et figer les actions sur des SHA complets validés, conformément aux [recommandations GitHub Actions](https://docs.github.com/en/actions/reference/security/secure-use).
- Vérifier la matrice PR interne, fork et push protégé. Les deux premières doivent construire sans connexion au registre ni publication. Vérifier également les autorisations du jeton Docker Hub.

### 09 — Des services de cartographie restent publics

**Exposition confirmée, impact financier conditionnel.** Sept méthodes Google et quatre Yandex portent `@Public` dans `src/google-maps/google-maps.controller.ts:35-87` et `src/yandex-maps/yandex-maps.controller.ts:30-78`. Des quotas globaux et locaux sont présents. Les plafonds et alertes de consommation des fournisseurs restent à vérifier. Les appels peuvent consommer la capacité destinée aux trajets.

- Documenter les usages avant connexion, exiger une identité pour les fonctions privées, suivre séparément le coût de chaque opération et tester le comportement au plafond avec des fournisseurs simulés. Voir [OWASP API4 sur les limites de ressources](https://owasp.org/API-Security/editions/2023/en/0xa4-unrestricted-resource-consumption/).

### 10 — Les archives KYC peuvent être conservées sans échéance

**Décision de conservation à documenter.** `src/users/kyc-evidence/kyc-evidence.policy.ts:47-73` accepte zéro jour. `src/users/kyc-evidence/kyc-evidence.repository.ts:76-79,96-99` convertit zéro en échéance nulle. Ce choix est documenté dans `infra-aws/docs/CHANGELOG.md:2778`. Le risque dépend du volume, de la finalité et des règles de conservation. L’archivage est désactivé dans la configuration locale examinée. Les données stockées sur AWS n’ont pas été consultées.

- Faire approuver les durées par type de pièce, documenter les exceptions et contrôler les archives déjà créées. Vérifier sur données synthétiques la révocation, la purge de l’objet, les versions S3 et le traitement des sauvegardes. Ne pas supprimer de pièces existantes sans décision de conservation.

### 11 — Les ports locaux méritent une restriction explicite

**Configuration de développement.** `docker-compose.yml:9-10,28-36,89-90,143-144,159-164` publie plusieurs services sans adresse hôte et autorise Redis sans mot de passe si le réglage est vide. La portée réseau dépend de Docker et du pare-feu. L’exposition depuis le réseau local n’a pas été testée. [Docker publie par défaut sur les adresses de l’hôte](https://docs.docker.com/engine/network/port-publishing/).

- Garder les services internes sur le réseau Compose. Limiter les ports nécessaires au PC à la boucle locale et exiger des identifiants de développement distincts. Préserver séparément l’accès voulu à l’API de recette sur téléphone. Vérifier les adresses publiées et le refus de connexion sans authentification.

### 12 — Une tâche de restauration destructive reste définie dans Terraform

**Risque opérationnel conditionnel.** `infra-aws/database-import.tf:29-38,59-66,83-93` définit une tâche de restauration avec nettoyage préalable, le rôle de tâche ECS et le paramètre de destination RDS. La sécurité dépend des droits de lancement et de délégation de rôle. Le dépôt ne prouve ni que la tâche est enregistrée actuellement ni qu’elle a été exécutée.

- Réserver la tâche aux fenêtres de restauration, avec rôle dédié, validation indépendante de la cible, sauvegarde vérifiée et surveillance des lancements. Contrôler les autorisations effectives en lecture. Répéter uniquement sur une base jetable. Le contrôle de syntaxe exécuté pendant cet audit ne lance aucune restauration.

## Protections à conserver et suivi des audits précédents

Ces conclusions sont limitées au chemin cité. La présence d’un mécanisme ne garantit pas la couverture de tous ses appelants.

| Domaine | Preuve relue et résultat |
| --- | --- |
| Authentification et rôles | `src/app.module.ts:139-152` installe les gardes globaux. `src/auth/strategies/jwt.strategy.ts:45-63` contrôle le jeton courant, l’état du compte et le rôle relu en base. Les deux connexions utilisent la protection partagée (`src/auth/auth.service.ts:361,640`), la récupération réinitialise la protection (`:554-558`) et le profil renvoie au support pour un changement de numéro (`src/users/users.service.ts:350-372`). Améliorations A1, A2 et N51. |
| OTP publics et communication | `src/otp/public-otp.policy.ts:7-31` limite les indicatifs, avec la RDC par défaut, et borne les destinations distinctes. Les tests Redis incluent l’isolation OTP, les connexions et les limites partagées. Vérifier la liste activée sur ECS. Amélioration N68. |
| Administration financière | `src/partners/field-performance.controller.ts:33-36` et `src/partners/field-bonus.policy.ts:5-26` exigent super-admin, OTP financier, dernier mois civil clos et plafond équivalent à 50 000 FC. `src/driver-settlements/driver-payout-recovery.controller.ts:99-125` protège les trois opérations sensibles par rôle et OTP. Améliorations N2 et N12. |
| Paiement à l’arrivée | `src/bookings/bookings.service.ts:1912-1928` vérifie la preuve avant le débit du portefeuille. `src/bookings/payments/arrival-payment-evidence.ts:13-37` tient compte des litiges, du consentement et, selon le parcours, de la proximité récente des deux appareils. La seule déclaration du conducteur ne suffit plus sur ce chemin. La position GPS reste fournie par le client. Amélioration F1. |
| FlexPay et pawaPay | Le callback FlexPay relu renvoie un accusé minimal (`src/payments/payments.controller.ts:44-50`). Les tests de récupération simulent les succès tardifs. Les callbacks pawaPay passent par la vérification de signature exigée en production (`src/payments/payments.controller.ts:61-92`, `src/payments/pawapay.service.ts:271-285`). La compatibilité avec un vrai callback signé reste à confirmer avant activation. Aucun changement de fournisseur recommandé sur ce seul audit. |
| Temps réel et partage | `src/common/services/ws-session.service.ts:65-84` revérifie la connexion. `src/tracking/tracking.gateway.ts:325-329` limite l’événement de position du passager à la salle conducteur avec écho à l’émetteur. `src/tracking/tracking.service.ts:109-162` vérifie révocation, échéance et autorisation. Améliorations R1, A3 et D3. |
| Trajets en pause | `src/trips/trip-history.ts:6-18` classe les anciennes pauses selon un seuil stable pour la pagination. Cette requête ne modifie ni réservation ni règlement. La suite SQL d’expiration passe, dont les contrôles des paiements en cours et des écritures concurrentes. L’exécution planifiée et l’affichage sur téléphone restent à vérifier. |
| Documents et identité | `src/users/users.service.ts:477-484,535-565` bloque le parcours historique lorsque le fournisseur moderne est actif et soumet les dépôts historiques à revue. `src/common/image-upload-policy.ts:21-25` valide le format et réencode. `src/pro-services/personal-documents.controller.ts:32-39,125-167` et `personal-documents.service.ts:327-387` appliquent des réponses privées, un filtrage par destinataire et un audit de consultation. Amélioration N29. |
| Équipes et parrainage | `src/partners/internal-teams.controller.ts:82-86` exige le super-admin. `src/partners/team-directory.controller.ts:75-79,104,179` distingue l’autorisation explicite de publication. `src/partners/field-requests.service.ts:26-45` impose une recherche ciblée, limite les pages, abrège le nom et exclut les rôles internes. Amélioration N69. |
| Consentement et installations | `src/sms-marketing/retention.controller.ts:98-132,151-182` versionne les choix, contrôle la preuve téléphonique, les exclusions et le secret d’installation par empreinte. Les tests PostgreSQL rejouent retrait du consentement, changement d’appareil et traitement concurrent avec transport simulé. |
| HTTP et infrastructure | Validation des entrées dans `src/main.ts:192-198`, réponses privées et documentation réservée au développement et aux tests dans `src/common/http-security.ts:5-29`. `src/common/trusted-proxy.ts:4-28` et `infra-aws/ecs.tf:22,57,70` encadrent le proxy. La sonde utilise `/health/live` dans `infra-aws/production.auto.tfvars:53`. Les groupes de sécurité définissent les sources autorisées (`infra-aws/security-groups.tf:84-115`). RDS est privé et chiffré (`infra-aws/database.tf:29-37`). Améliorations N8 et N9. |
| Livraison et staging | Le workflow AWS distingue vérification et déploiement avec OIDC réservé au job sur `release` (`.github/workflows/deploy.yml:27-57,112-124`). Les anciens workflows sont manuels et conditionnés par des variables (`gcloud.yml:4,17` et `main.yml:4,40`). En staging, vérification ponctuelle de la portée SSM et de la branche OIDC (`infra-aws/environments/staging/iam.tf:13-19,37,73`). L’image finale exécute `USER node` (`Dockerfile:34-41`). |

## Vérifications exécutées

| Contrôle local | Résultat final |
| --- | --- |
| `npm audit --omit=dev` puis `npm audit --include=dev` en JSON | Zéro avis signalé dans les deux périmètres à la date du contrôle |
| `node scripts/security/check-sensitive-artifacts.cjs` puis `--history` | Aucun chemin interdit détecté dans les deux modes |
| Gitleaks 8.30.1, historique Git local avec `--all --full-history`, masquage intégral et exceptions du dépôt | Code 0 sur les références locales, 482 commits atteignables |
| Gitleaks sur les sources et le diff suivi par rapport à HEAD | Le scan direct de `src` retourne 1 avec cinq alertes. Le diff retourne 0. Analyse ci-dessous |
| `git diff --check` et `tsc --noEmit --incremental false -p tsconfig.build.json` | Réussis sur l’état local |
| `node --test --test-concurrency=1 test/*.test.cjs test/architecture/*.test.cjs` | 147 réussites et un contrôle Linux ignoré sur Windows. Le fichier de rendu Terraform rejoué sous WSL passe 6/6, dont ce contrôle. Total distinct de 148 contrôles |
| Jest ciblé, deux lots disjoints en série | 101 suites et 1 778 tests, puis 108 suites et 1 304 tests, tous réussis |
| PostgreSQL 18 isolé avec PostGIS | 14 suites distinctes, 313 tests réussis, dont 130 sur les dossiers de documents, les annulations et l’expiration des trajets. Le premier démarrage de `pg_ctl` était bloqué dans le bac à sable. Après relance, les cinq suites nécessitant des variables spécifiques ont été rejouées avec leurs paramètres propres |
| Redis temporaires sur la boucle locale | 58 tests OTP, connexion, administration et paiements, 8 tests BullMQ et 11 tests d’historique des positions réussis. Scripts `test/run-otp-redis.cjs`, `test/run-background-jobs-redis.cjs` et `test/run-location-history-redis.cjs` |

**Bilan Jest de 3 472 tests réussis dans 230 suites distinctes**, sous Node 24.11.0. Le dépôt exige Node `>=24.22.1 <25` et épingle 24.22.1 dans `.nvmrc` et le Dockerfile. Rejouer le candidat dans l’environnement CI épinglé.

Les cinq détections `generic-api-key` de `src/driver-settlements/driver-settlements.service.spec.ts:404,442,483,507,522` sont des valeurs de test du champ `idempotencyKey`. Aucun identifiant de service n’a été identifié dans ces cinq lignes. Le fichier figure déjà dans des exceptions historiques. Aucune exception ajoutée. Le scan ne porte pas sur les clones tiers, les caches GitHub, les artefacts CI ou les journaux distants.

Les suites PostgreSQL portent sur les documents personnels, les demandes de documents, les équipes, le marketing, le KYC, les régressions de réservation, les annulations, l’expiration, l’arrivée, les paiements tardifs, les reprises de versements, les revues de remboursement du crédit, la messagerie support et les migrations. `src/database/operations-sprint.postgres.spec.ts:11-45` vérifie l’application unique des trois migrations sur un schéma synthétique et la compatibilité de certaines écritures héritées. Cette vérification ne confirme pas l’état du schéma de production.

## Limites et conditions de clôture

1. **Version à livrer.** Identifier le commit candidat, intégrer les fichiers non suivis nécessaires et comparer son image et ses migrations aux versions réellement exécutées. Le résultat actuel couvre une sélection de tests. Il reste à rejouer la CI complète, notamment le parcours de bout en bout avec le worker compilé, le test du conteneur final et le scan de son système de base.
2. **Environnements.** Contrôler en lecture les rôles PostgreSQL, les définitions de tâches et références SSM, les permissions IAM effectives, les protections GitHub, les règles S3, les journaux et les alertes. Aucune validation du plan Terraform ou de la configuration cloud effective pendant cet audit.
3. **Métier.** Ne pas considérer les anciens constats non cités comme clos. Restent à arbitrer ou revalider les règles de dette cash (N31), les avantages promotionnels et remboursements (M3, M6), le périmètre des données des agents terrain (N70), les durées de conservation et le contrat du SOS.
4. **Autres surfaces.** Les dépôts mobile, admin, web, partenaire et le service OTP séparé sont hors de cette revue. Aucun test d’intrusion, de charge ou sur appareil réel. Une recette de bout en bout en préproduction doit couvrir les transitions entre ces clients et le backend, notamment l’inscription avec preuve du numéro, les alertes et les paiements avec les fournisseurs en bac à sable.
