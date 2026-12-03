# Contrôle des noms de profil et rappels de correction

## Règle métier

Les inscriptions par téléphone, Google et Apple refusent les suites de clavier
manifestes comme `XZCXZCXZ ZXCXZC`, les répétitions excessives, les chiffres, les
symboles et certaines valeurs de remplacement. Le même contrôle s'applique aux
noms modifiés par un utilisateur non validé KYC. La réponse explique de saisir le
véritable nom et de contacter le support si le refus est erroné.

Cette heuristique ne certifie pas une identité et ne détecte pas tous les faux
comptes. Elle n'utilise ni dictionnaire de noms ni obligation de voyelles. Les
majuscules, accents, alphabets non latins, noms courts, apostrophes et traits
d'union restent permis. La politique KYC existante reste prioritaire : un nom
approuvé et verrouillé ne peut pas être remplacé librement.

## Comptes existants

- Une relève par minute, par lots de 100, entre 09 h et 18 h à Kinshasa. Chaque
  compte éligible est revérifié au plus tôt 24 h après son précédent contrôle.
  Un retard de traitement peut repousser cette vérification.
- Seuls les passagers et conducteurs actifs, non supprimés, en état `active` ou
  `pending_kyc` sont concernés. Aucun rappel pour un nom déjà validé par KYC.
- Pour un profil suspect avec jeton push : au plus un rappel mis en file tous les
  sept jours, trois au maximum pour les mêmes noms. Le compteur mesure les mises
  en file, pas les réceptions garanties sur téléphone. Sans jeton, aucun rappel
  n'est consommé ; le compte sera revérifié lors d'un prochain passage.
- Aucune suspension, suppression, modification de nom ni restriction de trajet
  automatique. Une correction remet l'état des rappels à zéro au contrôle suivant.
- Le push demande d'ouvrir « Profil → Modifier le profil ». La nouvelle version
  mobile ouvre directement `/edit-profile` depuis le push ou la boîte de réception.
  Une ancienne version peut nécessiter cette navigation manuelle.

## Fiabilité et séparation des alertes

Le scheduler BullMQ `profile-name-review-v1` transmet uniquement `{version:1}`.
Les noms restent en PostgreSQL. Une transaction courte sélectionne les comptes
avec `SKIP LOCKED`, insère les notifications et avance les échéances/compteurs
ensemble. Une clé d'événement unique protège les reprises concurrentes.

L'envoi utilise la file normale de notifications existante, pas la file urgente
des courses. Les pushes FCM/Expo ont une priorité normale et une durée de vie
maximale d'une heure chez le fournisseur. Avant chaque tentative, le serveur
revérifie le profil, son empreinte, le statut du compte, le KYC, l'horaire et
l'expiration de la notification (24 h). Un rappel devenu inutile est supprimé de
l'envoi. La réception effective dépend des permissions et du service push.

Si `BULLMQ_ENABLED=false`, le cron API conserve la relève. Si ce paramètre est
`true`, seul le worker la déclenche. Les contrôles SQL restent actifs dans les
deux modes et empêchent un double rappel pendant une transition. Les autres
notifications et traitements de trajet ne changent pas.

## Mise en service

1. Exécuter la migration `1780000151000-ProfileNameReview` avant de démarrer les
   nouvelles versions API/worker. Elle ajoute quatre colonnes internes et un
   index partiel sur les comptes éligibles. Les limites de verrouillage et de
   durée font échouer la migration si la base est trop occupée ; ne pas les
   supprimer pour forcer le passage.
2. Déployer le même code sur API et worker. Le contrôle des nouvelles inscriptions
   et les rappels de profil sont actifs dès le démarrage, après migration, sans
   variable d'environnement dédiée. Les rappels respectent toujours les horaires,
   les plafonds et les contrôles d'éligibilité décrits ci-dessus.
3. Le paramètre BullMQ existant choisit uniquement le lieu d'exécution (worker
   ou cron API) ; il ne désactive pas cette fonctionnalité. Aucune configuration
   supplémentaire n'est à ajouter dans `.env`, SSM ou `operators.tfvars`.
4. Sous Terraform, le plan ajoute les alarmes d'attente/échec de la troisième file ; le
   dimensionnement de Redis, RDS et ECS est inchangé. Relire le plan complet
   avant toute application ; cette préparation locale n'a rien appliqué sur AWS.
5. Observer la santé du worker, les métriques de `profile-name-review-v1`, puis
   l'état des notifications `profile_name_review` sans exporter noms ni jetons.

Le retour arrière conserve les colonnes et compteurs ; la migration refuse un
effacement automatique de cet historique qui pourrait entraîner des rappels répétés.

## Tests locaux isolés

Le runner n'utilise ni `.env`, ni base applicative, ni Redis existant. Il crée
PostgreSQL et Redis temporaires sur loopback et bloque les connexions distantes.
Sous Windows, Redis utilise WSL Ubuntu ; aucun émulateur ni service AWS nécessaire.

```powershell
$env:AUDIT_TEST_POSTGRES_BIN = 'C:/Program Files/PostgreSQL/18/bin'
node test/run-background-jobs-redis.cjs --profile-names
```

Ce scénario couvre la validation des noms, les trois parcours d'inscription,
la correction du profil, les comptes exclus, les plafonds, la transaction et son
rollback, deux workers BullMQ réels, les payloads sans données personnelles,
la suppression des rappels obsolètes et les régressions ciblées des notifications
de trajet. Le test mobile est `node --test tests/notificationEffects.test.js`
depuis `zwanga`.

Vérifications du 30 novembre 2026 après retrait du paramètre d'activation :
172 tests backend ciblés réussis (13 suites,
dont PostgreSQL/Redis/BullMQ réels isolés), 19 tests mobiles de routage et 7 tests
statiques de configuration/déploiement. Compilation TypeScript backend sans
émission réussie. Ces contrôles ne constituent pas un `terraform plan` ni une
validation de l'infrastructure AWS déployée.

La réception native sur appareil et l'activation en production restent à vérifier
après déploiement ; aucun SMS ou push réel n'est envoyé par ces tests.
