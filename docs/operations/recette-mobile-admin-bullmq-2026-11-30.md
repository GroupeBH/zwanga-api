# Recette locale mobile, admin et BullMQ — 30 novembre 2026

## Conclusion

Les scénarios BullMQ exercés passent. Un plantage Android reproductible a été
corrigé dans la navigation historique de messagerie. Les correctifs admin portent
sur la vérification de session, la reprise MongoDB et la route de recrutement.
À la demande explicite de l'utilisateur, le module backend **États financiers**
a également été implémenté et testé avec l'interface admin existante.

**Cette campagne ne valide pas chaque bouton de chaque rôle.** Elle combine des
tests automatisés, des intégrations avec bases jetables, un parcours natif de
37 routes et une exploration de 33 pages admin. Les écritures sensibles et les
services externes ne sont pas validés sur le téléphone réel.

Aucun déploiement AWS, rotation de secret, test de charge, paiement, campagne SMS
réelle ou vérification Didit réelle n'a été déclenché. Les modifications locales
préexistantes, notamment celles des tests de charge, ont été conservées.

## Résultats vérifiés pendant cette campagne

| Périmètre | Résultat | Portée réelle |
| --- | --- | --- |
| Contrôle complet mobile | 4 494 réussis, 0 échec, 1 ignoré sur 4 495 | TypeScript, ESLint, frontières réseau, parité native et tests JavaScript ; Ruby absent pour le cas ignoré |
| Suite admin | 287 réussis, aucun échec | Tests Node des dossiers `tests` et `lib/features`, dont 21 nouveaux cas ; TypeScript sans émission réussi |
| Métier PostgreSQL | 283 réussis, 13 suites | Réservations cash/jetons, cohérence financière, changement de conducteur, covoyageurs, fiches publiques, opérations mobiles, documents, flottes et crédits |
| Régressions financières et sécurité | 41 réussis, 4 suites | Réservations, arrivée/paiement, recouvrement et preuves de dépôt FlexPay ; bases jetables/fournisseurs simulés |
| BullMQ / Redis réel | 7 réussis | Isolation Redis, concurrence, reprise, planifications et arrêt |
| BullMQ interapplications, reprise avec contrôle des noms | 8 réussis, aucun ignoré | HTTP, PostgreSQL et Redis réels ; composants admin dans Chromium, hook KYC et routage mobile ; trois files, fournisseurs simulés |
| Android physique | 37 routes visitées | 36 avec hiérarchie applicative ; invitation arrêtée à la permission Contacts. Pas de nouveau crash dans le parcours après correction |
| Admin connecté | 33 pages ouvertes | Aucun écran d'erreur JavaScript relevé ; cela ne signifie pas que toutes les fonctions métier sont disponibles |
| Nouveau module États financiers | 41 réussis, 2 suites, aucun ignoré | PostgreSQL jetable, Nest HTTP, calculs, rôles, limites, deux exports et interface admin réelle dans un banc Chromium isolé |
| Reprise admin ciblée | 39 réussis | États financiers (18), AuthGuard (9), MongoDB (2), recrutement (10) ; pas une seconde exécution de toute la suite admin |
| Reprise suppression/réinscription | 199 réussis, 7 suites | PostgreSQL/PostGIS jetables : suppression volontaire, sanction admin, antécédent inconnu, concurrence et OTP ; aucune suppression sur le compte du téléphone |
| Reprise routage mobile des notifications | 19 réussis | Correction de profil, KYC et notifications financières ; tests JavaScript, pas de livraison FCM réelle |
| Banc navigateur/worker isolé | 6 réussis | Attente du document, propagation des vraies erreurs, fermeture propre et port de santé éphémère |

Le contrôle mobile complet a été **rejoué après la correction finale**. La première
passe s'était arrêtée sur une assertion expérimentale concernant le clipping des
listes ; l'hypothèse a été abandonnée après échec de sa validation native. Ni cette
modification de listes ni ses assertions expérimentales ne sont conservées.

## Correctifs appliqués

### 1. Android : redirection de l'ancien onglet Messages

Reproduction sur TECNO BF6 / Android 12, APK de développement ARM 32 bits : accueil,
profil, trajets, ancien onglet Messages. Le téléphone affichait une erreur native
Fabric `addViewAt`, avec « child already has a parent ». La vue parente correspondait
au `ScreenContainer` du navigateur d'onglets. L'accès direct à `/notifications`
fonctionnait dans le scénario comparatif.

Le remplacement d'une route pendant le montage de cet onglet caché supprimait son
navigateur parent. La route historique publique `/messages` est désormais un alias
de la pile principale, toujours protégé par la session, vers
`/notifications?section=messages`.

Fichiers du dépôt mobile :

- déplacement de `app/(tabs)/messages.tsx` vers `app/messages.tsx` ;
- retrait de l'onglet caché dans `app/(tabs)/_layout.tsx` ;
- déclaration dans `components/ProtectedAppStack.tsx` ;
- adaptations des tests `notificationsHub.test.js` et `accountTabs.test.js`.

La route publique `/messages`, le nombre d'onglets visibles, les contrôles de rôle
et les réglages de virtualisation restent préservés. Aucun patch React Native,
changement de dépendance ou désactivation globale de l'architecture native.

Validation : 32 tests ciblés de navigation/session, contrôle complet mobile et
reprise native de la séquence auparavant défaillante, puis parcours élargi.
Quatre appuis réels sur les onglets Messages / Assistance / Activité / Messages
ont aussi sélectionné les sections attendues. Le parcours trajets → `/messages`
→ boîte de réception → bouton Retour Android restaure bien l'écran des trajets.
Cela ne prouve pas l'absence de
tout autre crash, notamment en release, sur iOS ou pendant une course réelle.

### 2. Admin : ne pas considérer une panne de vérification comme un accès validé

`AuthGuard` pouvait appeler `setAuthenticated(true)` en présence de cookies mais
sans profil vérifié, notamment après un échec réseau. Un ancien indicateur Redux
pouvait également laisser afficher les enfants avant le traitement de l'erreur.
Il ne s'agissait pas d'une preuve de contournement des autorisations du backend.

Le rendu privé exige maintenant un profil de rôle autorisé sans erreur de
vérification. Une erreur transitoire garde les jetons récupérables mais affiche
un état bloquant avec **Réessayer**. Les refus 401/403 conservent la suppression de
session et le retour à la connexion. Un profil malformé ne provoque plus l'accès
à une propriété `user.role` inexistante.

Neuf tests dédiés dans `zwanga-admin/tests/authGuard.test.cjs` couvrent les erreurs,
les cookies seuls, le profil malformé et les accès légitimes. Aucun changement des
permissions du serveur ou des styles existants.

### 3. Admin : reprise après une panne initiale de MongoDB

Dans `lib/mongodb.ts`, la promesse rejetée restait en cache jusqu'au redémarrage.
Le cache de cette tentative est maintenant libéré après échec, en vérifiant son
identité pour ne pas effacer une tentative plus récente. Les appels simultanés
partagent toujours une connexion ; la sélection du serveur est bornée à 5 secondes.

Deux tests avec connecteur simulé reproduisent l'échec initial, la reprise et la
concurrence. Ils ne certifient pas une reconnexion à un cluster MongoDB réel.

### 4. Admin : durcissement de l'API de recrutement

Dans `app/api/recrutement-terrain/route.ts` :

- neutralisation des débuts de formule dans les exports CSV, guillemets et retours
  chariot correctement échappés ; l'export XLS garde ses cellules texte échappées ;
- corps POST lu avec une limite de 16 000 octets, erreur 413 au-delà ;
- JSON malformé traité en 400 sans connexion à la base ;
- refus des origines explicitement étrangères pour POST/DELETE ;
- identifiant de suppression validé avant accès MongoDB, autorisation admin conservée.

Dix tests de régression couvrent aussi une candidature valide et une suppression
autorisée. Les écritures MongoDB de ces tests sont simulées. Le contrôle d'origine
est une défense complémentaire, pas un remplacement de l'autorisation ou de la
configuration du proxy.

### 5. États financiers : backend de calcul et exports

Le défaut initial était réel : les routes attendues par l'admin n'existaient pas.
Le nouveau module `src/admin/financial-statements` fournit l'état JSON et les
exports XLS/PDF, réservé aux administrateurs, sans changer les styles admin.
Le catalogue, les requêtes, le calcul, la validation et les exports sont séparés.

Les états sont en CDF, avec devises étrangères séparées, déduplication globale des
paiements de réservation, distinction jetons/argent, retards présentés comme
sous-ensembles, et contrôles de rapprochement. Un instantané SQL en lecture seule
couvre les deux périodes. Les attentes de verrou, requêtes et calculs concurrents
sont bornés ; une erreur n'expose ni requête ni état financier partiel.

Validation supplémentaire : **41 tests réussis**, dont attente d'un vrai verrou
SQL puis reprise, commit concurrent ne modifiant pas l'instantané, et annulation
tardive rendant une position historique indisponible. Cinq onglets, un filtre et
les deux téléchargements ont été exercés dans Chromium avec les vrais composants
admin/client API, PostgreSQL et HTTP réels, identité d'authentification de test.
Ce n'est pas une nouvelle connexion complète au serveur Next.js.

Le PDF a été rendu et inspecté visuellement ; le contrôle de types du nouveau
module et de ses tests est sans diagnostic. La compilation de production a été
vérifiée. ESLint passe sur les 13 fichiers TypeScript concernés, sans erreur ni
avertissement. Aucun solde n'est modifié et aucun nouveau job BullMQ n'est introduit.
Les données de test sont fictives et les connexions distantes sont bloquées.

Les dates de bascule historiques des jetons restent **à confirmer**. Les montants
non reconstituables valent `null` plutôt que zéro et les totaux concernés restent
indisponibles. [Méthode complète et limites](../finance/financial-statements.md).

Après reconnexion du compte de test conducteur sur le téléphone USB, les quatre
appuis Messages / Assistance / Activité / Messages et le parcours trajets → ancien
lien Messages → Retour Android ont été rejoués avec succès. Aucun paiement,
envoi de message ni changement de dossier n'a été effectué par ces appuis.

## BullMQ : ce qui a réellement été sollicité

La configuration actuelle déclare **trois files**, `sms-marketing-v1`,
`kyc-evidence-v1` et `profile-name-review-v1`. Cela ne signifie pas que tous les crons, alertes de trajet ou
calculs de dispatch sont migrés vers BullMQ. SQL reste la file métier durable ;
Redis contient le déclenchement versionné, pas les numéros, SMS ni documents KYC.

Essais exécutés :

- absence puis retour du worker, planification et reprise avec deux workers ;
- concurrence globale et prévention des doubles destinataires ;
- annulation/désinscription prises en compte avant livraison ;
- résultat fournisseur incertain non renvoyé aveuglément ;
- hook KYC mobile réel vers HTTP/SQL/BullMQ et lecture privée admin de l'archive ;
- composants admin réels dans Chromium avec fournisseurs SMS/Didit/S3 simulés ;
- payload inattendu refusé, redaction des erreurs, panne/reconnexion Redis ;
- refus d'une politique Redis d'éviction, santé du worker, métriques et arrêt propre ;
- serveur worker limité à sa route de santé, sans routes métier.
- contrôle des noms réellement exécuté par BullMQ, rappel SQL unique malgré les
  rejeux, puis modification multipart via le client mobile et le vrai `UsersService` ;
- refus HTTP d'un nom fantaisiste et d'une modification des compteurs internes ;
  une correction valable invalide le rappel en attente, y compris après reprise du worker.

Contrôle initial du worker local (avant l'ajout de la troisième file) : `/health/live` répond 200, Redis
dédié en `noeviction`, zéro tâche en échec, zéro en attente immédiate et zéro active
au moment du relevé. Une tâche différée par file correspond au prochain réveil
périodique. Les compteurs de tâches terminées ne sont **pas** des compteurs de SMS
livrés ou de KYC réellement archivés chez le fournisseur.

Dans l'admin connecté, ouverture de l'éditeur, blocages du brouillon vide, bascule
de planification et onglets Campagnes/Désinscriptions/Service ont été manipulés.
Le brouillon de cet essai d'interface n'a pas été sauvegardé et aucun SMS n'est parti.
La sauvegarde, l'envoi et la reprise métier sont couverts par l'intégration isolée,
pas par un envoi réel depuis le compte admin local.

### Reprise après les changements de politique des comptes et des noms

Les huit scénarios interapplications ont été rejoués avec la troisième file
fonctionnelle. Le worker compilé dans un répertoire de test distinct termine une
tâche sur chacune des trois files, expose sa santé en 200, refuse les routes
métier en 404 et sort avec le code 0 après son gestionnaire d'arrêt. Le banc ne
réutilise ni le port ni les connexions du worker de développement.

Deux défauts du banc ont été corrigés : conflit avec le port 5201 déjà occupé,
et lecture de `document.body.innerText` avant création du document après une
navigation Chromium. L'attente du document ne masque pas les erreurs JavaScript
réelles ; les tests dédiés le vérifient. Aucun contrôle métier n'a été supprimé.

Sur le téléphone USB, ADB était d'abord hors ligne, puis seul le tunnel Metro
8082 restait présent. L'API mobile visait bien `http://127.0.0.1:5200` ; restauration
du tunnel `tcp:5200`, puis lecture forcée du profil : HTTP 200. La destination du
rappel ouvre réellement `/edit-profile`, avec trois champs et sans plantage ni
permission système. L'écran conserve le verrouillage des noms après KYC.
Quatre appuis natifs Messages / Assistance / Activité / Messages passent aussi.
Aucun profil, KYC, paiement ou message n'a été modifié/envoyé dans cette reprise
sur appareil. Le rappel a été utilisé comme donnée de navigation synthétique,
pas reçu via FCM ; les modifications de nom sont testées uniquement en base jetable.

La compilation TypeScript isolée réussit à 1,5 Gio de tas après un premier échec
de la limite de 768 Mio. Le lancement PostgreSQL des tests de comptes a été bloqué
dans le bac à sable ; la relance autorisée, toujours locale avec garde réseau,
réussit les 199 tests. Ces incidents d'environnement ne sont pas des défauts métier.
Le navigateur admin connecté de la première passe n'était plus accessible ; la
présente passe admin concerne les vrais composants dans l'hôte de test Chromium,
et ne constitue pas un nouveau parcours connecté complet du serveur Next.

## Anomalies et limites restantes

1. **États financiers : défaut corrigé localement, rapprochement à faire.** Le
   module répond avec les données SQL dans l'intégration isolée ; il n'est pas
   déployé en production. Confirmer les dates historiques de conversion et les
   limites des journaux avant une utilisation comptable. Aucun montant fictif
   n'est injecté dans l'application pour masquer une absence de données.
2. **QR conducteur : restriction attendue pour ce compte.** Le compte utilisé est
   `pending_kyc`. L'API publique exige un conducteur actif ; sa réponse 404 ne permet
   pas de valider le partage de QR d'un conducteur actif. Aucune validation KYC n'a
   été forcée pour faire passer le test.
3. **Invitation : permission Contacts non accordée.** Le parcours s'est arrêté sur
   la demande Android, refermée sans autorisation. Aucun contact lu ni invitation envoyée.
4. **Fournisseurs réels et parcours sensibles non exercés.** Pas de paiement/retrait,
   SMS promotionnel/OTP réel, Didit/S3 réel, suppression de compte ou attribution
   manuelle réelle de crédits dans cette passe. Les tests isolés ne les certifient pas.
5. **Couverture de rôles et états incomplète sur appareil.** Pas de trajet routier,
   GPS en veille, deuxième téléphone passager, ni parcours natif de chaque dossier
   existant. Les tests PostgreSQL et JavaScript correspondants ne les remplacent pas.
6. **Recrutement connecté non exercé contre MongoDB.** Les correctifs de route sont
   testés avec dépendance simulée ; l'admin `/candidatures` a été exclu du parcours
   connecté. La limitation par IP existante reste en mémoire et dépend de la bonne
   normalisation des en-têtes par le proxy : durcissement distribué à prévoir.

### Incidents de l'environnement de test, distincts des défauts produit

- Metro a épuisé son tas limité à 1 Gio pendant l'ouverture de nouveaux écrans.
  Relance à 2 Gio, un seul worker, après vérification de 4,7 Gio libres. Reprise au
  dernier écran, pas de changement de configuration de production.
- Les rechargements complets rapides des 33 pages ont redemandé les lectures
  communes et déclenché des 429. Nouvelle passe par les liens SPA avec cache conservé :
  neuf pages, aucune erreur API. Les limites serveur n'ont pas été relevées.
- Le formulaire admin a été accessible via l'origine de développement `localhost`.
  Aucun diagnostic définitif de la première attente d'hydratation sur `127.0.0.1` ;
  ne pas l'attribuer à un défaut d'authentification établi.
- Un 404 de `favicon.ico` a été observé dans la passe SPA ; ce n'est pas une erreur
  de l'API métier. Les autres erreurs recensées restent distinguées dans les preuves.
- Le banc Chromium conservait le délai de secours de fermeture après la sortie
  normale du processus, ce qui pouvait provoquer l'avertissement Jest de fermeture
  tardive. Le délai et l'écouteur sont maintenant libérés dans les deux cas.
  Deux tests Node dédiés passent et la dernière intégration financière se termine
  sans cet avertissement. Aucun `forceExit` ni affaiblissement du contrôle ajouté.

## Preuves et reprise

Preuves locales privées, ignorées par Git :

- backend `tmp/operations/recette-20261130/` : journaux `mobile.log`, `admin.log`,
  `native-read.json`, `admin-read.json`, `admin-spa.json`, `admin-sms-ui.json`,
  `worker-final.json` et captures de diagnostic ;
- mobile `.expo/isolated-e2e-2026-11-30-screen-audit-postgres.{log,json}` ;
- mobile `.expo/isolated-e2e-2026-11-30-postgres-fixes.{log,json}` ;
- journaux Metro `.expo/usb-metro-recette-20261130.*.log`.
- backend `tmp/operations/recette-20261130/financial-statements-tests.json` et
  `financial-statements-handles.json` : résultats des 41 tests ;
- backend `tmp/operations/recette-20261130/financial-lint.json` : contrôle statique ciblé ;
- backend `tmp/financial-statements-browser/` : capture admin, résultat des cinq
  onglets/deux exports, fichiers XLS/PDF et rendus de la fixture synthétique.
- backend `tmp/operations/recette-20261130/account-policy-resume.json` et
  `native-profile-resume.{json,png}` : reprise comptes et écran natif ;
- backend `tmp/jobs-e2e/admin-completed.png` et `admin-audience-reloaded.png` :
  nouvelle exécution des composants admin sur données synthétiques.

Ne pas committer ces preuves brutes, le profil Chrome de test, les cookies, les
variables locales, les plans Terraform ni les données personnelles.

Commandes reproductibles, avec Node 24.22.1 compatible et dépendances installées :

```powershell
# Dans zwanga
node scripts/check-release.cjs
node scripts/audits/run-isolated-e2e.cjs screen-audit-postgres 'C:\Program Files\PostgreSQL\18\bin'
node scripts/audits/run-isolated-e2e.cjs postgres-fixes 'C:\Program Files\PostgreSQL\18\bin'

# Dans zwanga-admin
$recetteTests = @(rg --files tests lib/features | Where-Object { $_ -match '\.test\.cjs$' })
node --test --test-concurrency=1 @recetteTests
node node_modules/typescript/bin/tsc --noEmit --incremental false

# Dans zwanga-backend : les scripts créent leur propre Redis jetable
node test/run-background-jobs-redis.cjs
node --max-old-space-size=1536 node_modules/typescript/bin/tsc -p tsconfig.build.json --outDir tmp/jobs-e2e/backend-dist --incremental false
node test/jobs-e2e/build-admin.cjs
$env:AUDIT_TEST_POSTGRES_BIN = 'C:\Program Files\PostgreSQL\18\bin'
$env:JOBS_E2E_CHROME = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
node test/run-background-jobs-redis.cjs --e2e
node test/run-account-phone-policy.cjs 'C:\Program Files\PostgreSQL\18\bin' --detectOpenHandles
node --test test/jobs-e2e/browser.test.cjs test/jobs-e2e/worker-health.test.cjs
```

Le test du worker autonome utilise désormais un port éphémère attribué par le
système, via un préchargement exclusif au test. Aucun worker existant n'est arrêté.
La surcharge USB mobile reste locale ; ne pas l'embarquer dans une configuration
de build destinée à la production.

Suite recommandée : rapprocher les états financiers sur une période connue, puis compléter
une matrice de parcours avec comptes synthétiques des rôles manquants et deux
appareils pour les trajets/GPS en veille. Les services externes nécessitent leurs
environnements de test et un accord distinct avant des opérations réelles.

## 2026-11-30 — Deux téléphones de développement connectés

- Appareils contrôlés : Vivo V2034A (Android 10/API 29, USB) et TECNO BF6
  (Android 12/API 31, ADB sans fil). Les deux appareils sont distincts ; l'ancienne
  double entrée USB/sans-fil du seul TECNO ne représentait pas deux téléphones.
- Le Vivo contenait initialement une version non débogable de `com.zwanga`.
  Une variante séparée `com.zwanga.dev` aurait nécessité sa propre configuration
  Firebase. L'utilisateur a ensuite désinstallé lui-même la version normale :
  aucun changement Firebase ni création de variante séparée n'a été effectué.
- Après vérification de l'absence du paquet sur le Vivo, installation réussie
  de l'APK de développement existant : version 1.0.20/code 137, débogable,
  ABI `armeabi-v7a` acceptée par cet appareil. Confirmation d'installation
  accordée par l'utilisateur sur le téléphone. Aucun effacement de données ou
  remplacement forcé exécuté par l'agent ; aucune nouvelle compilation.
- Redirections ADB 5200 et 8082 configurées par appareil. Le manifeste fourni
  par Metro indique l'environnement `development` et l'API
  `http://127.0.0.1:5200/api/v1/`. Les deux applications ont ouvert le serveur
  Metro `http://127.0.0.1:8082` et exposent chacune un runtime React Native.
- Vérification depuis chacun des deux runtimes : appel réseau natif vers
  `/health/live` sur le backend local, réponse HTTP 200 sur chaque téléphone.
  Le premier contrôle via l'attente de promesse CDP ne remontait que la promesse
  React Native ; le contrôle final attend explicitement son résultat puis retire
  son état de diagnostic temporaire. Aucun contournement d'authentification.
- Écran d'accueil du Vivo vérifié visuellement. La connexion d'un deuxième compte
  de test, les trajets à deux utilisateurs, les notifications distantes et le GPS
  en veille restent à tester. Cette préparation ne valide pas ces parcours ni
  une nouvelle exécution des traitements BullMQ. Aucun déploiement ou changement
  AWS, `.env`, Firebase ou du code mobile.
- Captures privées locales, ignorées par Git :
  `tmp/operations/recette-20261130/vivo-dev-launch.png` et
  `tmp/operations/recette-20261130/tecno-dev-launch.png`. Ne pas les publier.

### Sessions de recette autorisées et contrôles authentifiés

- Les identifiants fournis par l'utilisateur sont utilisés uniquement sur l'API
  locale, sans les inclure dans les scripts, captures de connexion ou rapports.
  Les alias ci-dessous correspondent à l'ordre des comptes fournis, sans numéro
  de téléphone, PIN, jeton ou identifiant personnel.
- Compte 1 : session conducteur déjà présente sur le TECNO, correspondance
  confirmée et profil relu avec succès. Identité approuvée, téléphone vérifié et
  habilitation conducteur active selon la réponse du backend local.
- Compte 2 : connexion réussie sur le Vivo par saisie dans les champs natifs
  téléphone/PIN ; son rôle réel est conducteur. Déconnexion ensuite via l'action
  normale de l'application pour sélectionner un compte passager distinct.
- Comptes 3 et 4 : un essai d'authentification locale chacun, suivi de la lecture
  du profil, réussit (HTTP 200). Le compte 3 est conducteur, le compte 4 passager.
  Les jetons de ces contrôles HTTP sont restés en mémoire du processus de test.
- Compte 4 : connexion supplémentaire réussie via les champs natifs sur le Vivo ;
  la session finale possède le rôle passager. Les comptes 2, 3 et 4 ne sont pas
  marqués vérifiés par téléphone dans les profils locaux inspectés. Aucun OTP
  envoyé, aucun statut de vérification modifié ni contrôle contourné.
- Contrôle final depuis chacun des deux runtimes authentifiés :
  `GET /users/me`, `GET /trip-requests/my-requests` et
  `GET /notifications?limit=5&offset=0` répondent tous HTTP 200, soit six lectures
  réseau vérifiées. Les contenus personnels n'ont pas été consignés.
- Limites : ces contrôles valident la connexion des deux appareils et leurs
  accès authentifiés locaux, pas encore un trajet partagé, la réception d'une
  offre, une alerte push, le GPS en veille ou l'exécution d'un job BullMQ. Aucun
  trajet créé, paiement, SMS ou appel de recette à l'API de production.

### Demande ciblée sur deux appareils : reprise partielle, puis arrêt demandé

- Préparation via les paramètres de navigation existants : points fictifs de
  départ/arrivée proches du conducteur de test, sans modifier le GPS du téléphone.
  Références, passage à la deuxième étape, choix de l'heure et envoi effectués par
  les contrôles Android du Vivo. Une place, paiement cash, conducteur ciblé vérifié
  avant envoi ; aucune diffusion ouverte aux autres conducteurs.
- Création confirmée par l'API locale : demande `pending`, conducteur cible conservé.
  Il s'agit d'un départ à heure choisie, pas d'une validation du dispatch immédiat.
  Le TECNO a ouvert automatiquement le détail de la même commande. Une lecture SQL
  en mode lecture seule a retrouvé une seule notification liée à cette demande,
  destinée au conducteur de test, marquée `sent`, sans erreur enregistrée.
  L'ouverture native est observée ; le canal précis de livraison (push ou temps
  réel) n'a pas été isolé.
- La liaison ADB du TECNO a disparu avant l'acceptation ; le Vivo présentait une
  autorisation Android de localisation, puis les deux appareils se sont déconnectés.
  L'acceptation, le suivi avant départ, l'embarquement et l'arrivée ne sont donc pas
  validés par ce scénario. Aucun défaut applicatif n'est déduit de cette déconnexion.
- À la demande de l'utilisateur, arrêt des essais. Nettoyage via l'API locale avec
  le compte propriétaire : annulation HTTP 200 de la seule demande créée, puis
  relecture confirmant `cancelled`, sans trajet associé ni paiement démarré.
  Aucun effacement de données, changement AWS ou déploiement.
- Contrôle du worker existant : santé HTTP 200, Redis dédié en `noeviction`, aucun
  job en attente active ou en échec dans les files SMS marketing/KYC ; chacune
  possède un réveil différé. La file `profile-name-review-v1` ne présente aucun
  job ni réveil différé sur cette instance locale. Les tests isolés des trois files
  précédemment consignés ne prouvent donc pas que ce processus exécute la dernière
  version : vérifier l'artefact et les trois planificateurs avant déploiement.
- Cette reprise ne rejoue pas les suites de validation ni une inspection AWS.
  La recette reste partielle et ne constitue pas un feu vert de déploiement global.
