# Mise en service des correctifs du 28 décembre 2026

Ce guide complète [l’audit initial](audit-2026-12-28-securite.md). Les changements sont locaux. Aucun envoi réel ni changement de production pendant cette recette.

## Priorités avant livraison

1. **Clé Apple, point 01.** Vérifier la révocation de la clé exposée en décembre dans App Store Connect. Si elle est encore active, la révoquer immédiatement, provisionner une nouvelle clé, actualiser les références concernées puis vérifier un import en lecture. Conserver la date et le résultat du contrôle sans copier la clé. [Procédure Apple](https://developer.apple.com/help/app-store-connect/get-started/app-store-connect-api/).
2. **Compatibilité, points 06 et 09.** Rejouer les inscriptions classiques, Google et Apple sur les versions distribuées. Les profils EAS contrôlés ont `EXPO_PUBLIC_ENABLE_SIGNUP_OTP=true` et `EXPO_PUBLIC_REQUIRE_ACCOUNT_PHONE_OTP=true`. Une ancienne version sans preuve SMS ne pourra plus créer de compte. Mettre à niveau ces clients avant l’API. Les onze routes Google Maps et Yandex exigent désormais un JWT avec quota. Tester recherche et itinéraire authentifiés.
3. **Docker Hub, point 08.** Vérifier l’environnement GitHub `dockerhub`, le restreindre à `master`, y placer `DOCKERHUB_USERNAME` et `DOCKERHUB_TOKEN` puis retirer les copies du dépôt après contrôle. Les PR construisent sans publication. [Consignes GitHub Actions](https://docs.github.com/en/actions/reference/security/secure-use).
4. **SOS.** Vérifier les comptes actifs `admin` et `super_admin`. Les SMS exigent un numéro RDC vérifié. Pour un compte back-office, la validation manuelle relève du super-admin après vérification de la possession du numéro. Activer les notifications web dans chaque navigateur admin et prévoir une permanence humaine.

## Paramètres à préparer

Sous `/zwanga-api/production/env/`, vérifier les paramètres existants. Voici la cible demandée. Conserver les SMS à `false` pendant la première livraison si les destinataires ou le routage restent à vérifier.

```dotenv
DIDIT_KYC_ARCHIVE_ENABLED=true
DIDIT_KYC_ARCHIVE_RETENTION_DAYS=0
DIDIT_KYC_ARCHIVE_INDEFINITE_CONFIRMED=true
DIDIT_WEBHOOK_REQUIRE_SIGNATURE=true
REGISTRATION_PHONE_OTP_REQUIRED=true
SAFETY_ADMIN_SMS_ENABLED=true
```

- **Didit, points 04 et 10.** La durée illimitée exige le couple exact `0` et `true`. Sans confirmation, les nouvelles archives sans échéance sont bloquées. Le worker signale `DIDIT_KYC_ARCHIVE_PAUSED_INDEFINITE_RETENTION_UNCONFIRMED`. Les échéances existantes restent inchangées. Les purges déjà dues et suppressions explicites restent effectives. Une durée de 1 à 3 650 jours reste possible. Vérifier `DIDIT_WEBHOOK_SECRET` ou `DIDIT_KYC_WEBHOOK_SECRET`, la clé API, `DIDIT_KYC_MEDIA_HOSTS`, `AWS_S3_BUCKET_NAME` et `AWS_S3_PUBLIC_BUCKET=false`. Aucun changement d’arbitrage ou de collecte complète.
- **SMS.** Vérifier `MOBISHASTRA_PROFILE_ID`, `MOBISHASTRA_PASSWORD`, `MOBISHASTRA_SENDER_ID` et le routage de `MOBISHASTRA_SMS_URL`. Si `MOBISHASTRA_PROXY_REQUIRED=true`, `MOBISHASTRA_PROXY_URL` doit fonctionner depuis l’API et le worker. Conserver la politique réseau existante. Le transport SOS est indépendant du marketing.
- **Push web.** Vérifier `ADMIN_WEB_PUSH_PUBLIC_KEY`, `ADMIN_WEB_PUSH_PRIVATE_KEY` et `ADMIN_WEB_PUSH_SUBJECT` côté API. Conserver la paire VAPID valide. Le push mobile utilise le jeton courant du destinataire.
- **Démarrage.** La production refuse un réglage OTP explicitement à `false`. L’API refuse la désactivation de la signature Didit. L’activation des SMS sans les identifiants requis bloque le démarrage. Éviter toute substitution des secrets par les exemples vides.

### Prévisualiser sous PowerShell

Préparer un fichier local ignoré `.env.production` propre à la cible et vérifier le compte AWS. La commande limite la sélection aux six réglages. Enlever `-DryRun` uniquement pendant la fenêtre validée après avoir contrôlé les valeurs. Le script écrase par défaut les paramètres sélectionnés. Pour une valeur gérée par Terraform, modifier sa source de vérité.

```powershell
$names = @(
  'DIDIT_KYC_ARCHIVE_ENABLED',
  'DIDIT_KYC_ARCHIVE_RETENTION_DAYS',
  'DIDIT_KYC_ARCHIVE_INDEFINITE_CONFIRMED',
  'DIDIT_WEBHOOK_REQUIRE_SIGNATURE',
  'REGISTRATION_PHONE_OTP_REQUIRED',
  'SAFETY_ADMIN_SMS_ENABLED'
)
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\infra-aws\scripts\import-env-to-ssm.ps1 -EnvFile .\.env.production -Environment production -AwsRegion eu-central-1 -IncludeNames ($names -join ',') -DryRun
```

## Ordre de déploiement

1. Livrer la reconnaissance de `safety_admin_alert` dans l’admin et vérifier l’actualisation du service worker. Le clic doit ouvrir le bon ticket.
2. Contrôler le plan Terraform avec les variables habituelles. Vérifier les références SSM des deux définitions ECS, les alarmes de `safety-admin-sms-v1`, le retrait de la définition de restauration et l’absence de remplacement des bases ou caches.
3. Vérifier les migrations en attente sur la cible. La nouvelle migration `1780000187000-SafetyAdminSms` dépend de `users`, `safety_alerts` et `support_tickets`. L’arbre local contient aussi `1780000184000`, `1780000185000` et `1780000186000`. Vérifier leur état réel avant livraison.
4. Livrer le même digest pour les migrations, le worker puis l’API. [ECS charge les paramètres au démarrage de chaque tâche](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/secrets-envvar-ssm-paramstore.html). Vérifier les nouvelles révisions actives, `/health/live`, puis `/health`, y compris la présence de la table SMS si le canal est actif.
5. Tester les deux canaux avec des destinataires de recette consentants. Un SOS de production cible tous les administrateurs actifs. Livrer le bouton mobile après le backend compatible. Sur téléphone, vérifier ouverture sans envoi, annulation, confirmation, double appui et perte réseau. L’appel à la police reste indépendant.

## Règles et surveillance des SOS, points 02, 05 et 07

Seuls `emergency` et `manual_alert` ouvrent un ticket urgent et préparent les envois. Un trajet étranger ou terminé reste sans rattachement. Aucun GPS, numéro de tiers ou texte libre dans les notifications de SOS. Un SOS actif du même auteur est réutilisé pendant deux minutes. Chaque administrateur reçoit au plus une intention SMS par auteur pendant cet intervalle, même après résolution et réouverture.

Le worker se réveille toutes les dix secondes avec repli cron de l’API si BullMQ est désactivé. Les droits, l’état du ticket et l’ancienneté de l’alerte sont revérifiés. Les envois en attente sont écartés si le ticket est attribué, si l’alerte est résolue ou si elle est trop ancienne. Une réponse SMS incertaine nécessite une vérification manuelle sans renvoi automatique. Une acceptation du fournisseur ne prouve aucune intervention humaine.

Contrôles agrégés en lecture seule après migration.

```sql
SELECT count(*) AS admins_actifs,
       count(*) FILTER (WHERE "isPhoneVerified" AND phone IS NOT NULL) AS numeros_verifies
FROM users WHERE role IN ('admin','super_admin') AND "isActive"
  AND status='active' AND "deletedAt" IS NULL;

SELECT state, count(*) FROM safety_admin_sms
WHERE "createdAt" >= now() - interval '24 hours' GROUP BY state;

SELECT status, count(*) FROM notifications
WHERE data->>'type'='safety_admin_alert' AND "createdAt" >= now() - interval '24 hours'
GROUP BY status;

SELECT d.status, count(*) FROM admin_web_push_deliveries d
JOIN notifications n ON n.id=d."notificationId"
WHERE n.data->>'type'='safety_admin_alert' AND d."createdAt" >= now() - interval '24 hours'
GROUP BY d.status;
```

Surveiller les tickets urgents sans affectation, les SMS `pending`, `uncertain` et `skipped`, les échecs push et les alarmes de file. Pour couper les SMS, désactiver le paramètre sur les deux services et renouveler les tâches. Conserver les tickets et la table. Vérifier les intentions de moins de dix minutes avant réactivation.

## Opérations séparées

- **RDS, point 03.** Laisser `enable_database_role_isolation=false` jusqu’au provisionnement de trois identités distinctes sans privilèges maître. Accorder à l’API et au worker les droits nécessaires sur leurs tables, séquences et fonctions, sans propriété des objets ni DDL. Le rôle de migration doit pouvoir modifier les objets existants et attribuer les droits sur les nouveaux. Tester sur une copie isolée. Préparer trois SecureString sous `/zwanga-api/production/database/` nommés `API_URL`, `WORKER_URL` et `MIGRATION_URL`. Vérifier TLS et `SELECT current_user` pour chaque usage. Activer ensuite la variable Terraform et livrer le workflow compatible. Tant que cette étape reste ouverte, les connexions existantes sont conservées. [Recommandations Amazon RDS](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/UsingWithRDS.MasterAccounts.html).
- **Restauration, point 12.** Laisser `enable_database_restore_task=false`. Réserver l’activation à une fenêtre autorisée avec sauvegarde testée, validation indépendante de l’hôte et de la base, accès dédié et `RESTORE_URL` sous le même préfixe SQL. Le lanceur demande le nom de la base et la confirmation d’import. Désactiver à la fin.
- **Docker local, point 11.** Renseigner des valeurs distinctes pour `DATABASE_PASSWORD`, `REDIS_PASSWORD` et `GRAFANA_ADMIN_PASSWORD` dans l’environnement utilisé par Compose. Aligner les clients et volumes déjà initialisés, sans supprimer de données. Vérifier avec `docker compose config --quiet`.

## Vérifications locales

| Contrôle | Résultat |
| --- | --- |
| Backend Jest, 20 suites ciblées | 456 réussites, PostgreSQL isolé, SMS et Web Push simulés |
| BullMQ sur Redis isolé | 8 réussites |
| Architecture, infrastructure, sécurité et politiques CI | 154 réussites, aucun test ignoré |
| Admin et mobile | 38 et 29 réussites, dont navigation, confirmation SOS, push web et profils OTP |
| TypeScript sans émission | API, admin et mobile validés |
| Infrastructure | Terraform validé, contrôle du journal réussi, syntaxe Bash du lanceur contrôlée sans restauration, Compose validé avec secrets fictifs |
| Import SSM | Simulation sur le modèle de production, six noms sélectionnés, aucune écriture |

Les tests ciblés ont été exécutés sous Node 24.11.0. Rejouer la CI avec le moteur déclaré dans le projet avant publication. Aucun test de charge, de livraison opérateur, d’alerte sur appareil physique ou de déploiement AWS dans cette passe.
