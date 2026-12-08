# Audit local backend, mobile et admin — 7 décembre 2026

## État de la recette

**Recette partielle, pas de feu vert de production.** Les contrôles automatisés,
le nouveau build Android et les premiers écrans sur téléphone sont vérifiés.
La réservation gratuite, son acceptation et son annulation avant embarquement
ont été rejouées sur les deux téléphones. Neuf scénarios BullMQ avec PostgreSQL,
Redis et navigateur admin isolés sont validés. Le trajet en mouvement, les
autres actions métier admin et la couverture exhaustive restent à terminer.
La passe étendue de ce jour a ensuite parcouru 36 routes sur Vivo et 34 pages
admin en navigation SPA, avec des interactions ciblées et des mesures locales.
Elle a confirmé des défauts d'accessibilité et de présentation, sans crash observé
sur ce parcours. Voir « Extension de la recette » et les matrices associées.

Les comptes utilisés sont ceux autorisés par l'utilisateur pour des essais
locaux. Aucun identifiant, PIN, jeton ou contenu de `.env` n'est reproduit ici.
Aucun déploiement AWS, changement Terraform, migration de production ou test de
charge n'a été effectué. Aucun SMS ni paiement réel n'a été demandé. Les cartes
de l'application peuvent contacter leur fournisseur : l'isolation réseau des
tests Node ne constitue pas un blocage réseau global des téléphones.

## Résultats vérifiés

| Contrôle | Résultat | Limite |
| --- | --- | --- |
| Tests mobiles JavaScript, 536 fichiers, relancés après le correctif des places | 4 621 réussis, 0 échec, 1 ignoré ; environ 9 min | Le test Ruby/iOS est ignoré faute de Ruby. Ce ne sont pas les intégrations PostgreSQL `.test.cjs`. |
| Tests admin, 39 fichiers | 298 réussis, aucun échec ni test ignoré | Ne couvre pas chaque action de chaque page dans le navigateur. |
| Admin dans Chrome, session ouverte par l'utilisateur | Nouvelle passe SPA : 34 pages, 68 lectures GET API réussies, zéro 429 et zéro exception JavaScript | L'ancienne passe par rechargement complet avait produit 34 réponses 429 ; aucun quota n'a été relevé. Actions métier non exhaustives. |
| Compatibilité des dépendances backend | 17 tests réussis sous Node 24.22.1 | Pas d'installation neuve `npm ci` Linux dans cette recette. |
| WebSocket, chat, tracking et Firebase backend | 65 tests réussis dans 6 suites | Tests ciblés ; pas la suite backend complète. |
| Sessions, confidentialité, annulation, subventions, paiements et expiration | 106 tests réussis dans 7 suites supplémentaires | Dépendances simulées ; ne remplace pas les régressions PostgreSQL. |
| TypeScript backend de production | `tsc -p tsconfig.build.json --noEmit --incremental false` réussi | Ce n'est pas un déploiement de l'image Docker. |
| BullMQ sur Redis jetable réel | 8 tests réussis | Ne valide pas les outboxes métier avec PostgreSQL ni leur effet dans l'interface. |
| BullMQ métier, PostgreSQL/PostGIS + Redis + Chrome isolés | 9 tests réussis, dont le vrai worker compilé et l'écran SMS admin | Fournisseurs SMS, Didit, S3 et itinéraire simulés ; ne certifie pas le worker de l'API locale ni AWS. |
| Construction Android native | `:app:assembleDebug` réussi en 8 min 1 s ; 703 tâches | Debug ARM32, ni release ni validation ARM64/iOS. |
| TECNO : installation et démarrage | APK installé, SHA-256 identique à l'artefact construit | Essai sur appareil réel avec Metro ; performances différentes d'une release. |
| TECNO : authentification | Connexion par l'interface réussie, rôle conducteur, API locale confirmée | Pas de création de compte ni de demande d'OTP. |
| TECNO : navigation | Accueil, Mes trajets, Services et Profil ouverts ; session conservée, aucune requête RTK rejetée au dernier relevé | Observation de ces écrans, pas de tous leurs boutons ou mutations métier. |
| Vivo : installation du nouveau build | Installation manuelle confirmée par comparaison SHA-256 du paquet installé ; même APK que le TECNO | Les protections d'installation Android sont conservées. |
| Vivo : authentification et mode passager | Connexion par l'interface, API locale confirmée ; bascule en accueil passager | Le compte a le rôle conducteur et utilise le mode passager ; aucune modification de rôle. |
| Deux appareils : réservation / acceptation / annulation | Scénario rejoué après correctif : capacité serveur, cache et écran conducteur 4 → 3 → 4 | Défaut initial du compteur corrigé et rejoué, voir constat 9. Aucun départ/embarquement/dépose/paiement ; pas de double création. |

Les tests automatisés mobiles/admin et le lot backend complémentaire utilisent
un environnement minimal et un garde réseau limité aux adresses locales. Le
test Redis crée puis ferme sa propre instance, sans purger les Redis existants.

### Artefact Android

- Fichier : `../zwanga/android/app/build/outputs/apk/debug/app-debug.apk`.
- Généré le 7 décembre 2026 à 10 h 36 min 57 s, heure de Kinshasa.
- Version déclarée : `1.0.20`, code `137` ; aucune incrémentation de version.
- Taille : 98 066 026 octets.
- SHA-256 : `8c841376ec7b4756a6c7892fa5d3ff4f43231b55aad6441506562964aa6b0a4d`.
- ABI construite : `armeabi-v7a`, supportée par les deux appareils contrôlés.
- Build hors ligne, un worker Gradle, heap Java 1 Gio ; Node 24.22.1 local
  vérifié et Java 17. Le Node global n'a pas été remplacé.
- Sur le TECNO : aucun marqueur fatal dans le tampon Android `crash` du PID
  courant au relevé. Cela ne prouve pas l'absence de crash antérieur ni de futur
  défaut en arrière-plan.

Les modifications mobiles préexistantes ont été conservées et compilées. Cette
recette conserve le style admin ; le correctif fonctionnel mobile des places
est détaillé au constat 9, distinct de la construction native initiale.
Les données de l'application n'ont pas été effacées pour installer le build.
Le fichier remis au Vivo est
`Téléchargements/Zwanga-dev-20261207-8c841376.apk`. Après installation manuelle,
le paquet installé a été contrôlé : son SHA-256 correspond à l'artefact construit.
Aucun réglage de sécurité Android n'a été modifié par l'agent.

### Recette BullMQ métier et correctifs du harnais

La compilation isolée dans `tmp/jobs-e2e/backend-dist` et le bundle des vrais
composants SMS admin réussissent. Le test utilise son propre cluster PostgreSQL,
Redis à port/mot de passe éphémères et Chrome. Aucun secret de `.env` ni fournisseur
réel n'est utilisé. Le worker de cette recette ne remplace pas celui de l'API 5200.

Deux défauts du harnais ont été trouvés puis corrigés :

- `test/jobs-e2e/worker-process.cjs` supprimait son répertoire temporaire sans
  attendre la fermeture complète du processus sous Windows. Attente de `close`,
  délai borné et tentatives bornées sur les verrous transitoires ; les erreurs
  persistantes restent des échecs. Les contrôles métier ne sont pas assouplis.
- `test/jobs-e2e/fixture.ts` avait un schéma `trips` minimal antérieur au job
  d'expiration. Ajout des colonnes prérequises/PostGIS et application de la vraie
  migration `OngoingTripExpiry1780000155000` dans la base jetable seulement.

`src/background-jobs/jobs.e2e.spec.ts` appelle désormais le vrai service
d'expiration au lieu d'un handler vide. La régression vérifie un trajet routier
de 29 999 m, strictement plus vieux que 24 h : expiration SQL, deux notifications
durables sans doublon, aucune dépose ni modification du paiement. Le cas à
exactement 24 h reste en cours. Le rejeu ne rappelle pas le fournisseur d'itinéraire.

Les neuf scénarios couvrent aussi la reprise après absence/remplacement de worker,
deux workers sans double SMS, désinscription/annulation avant envoi, résultat
fournisseur incertain sans renvoi, KYC du client mobile vers stockage simulé et
lecture privée admin, correction de profil et obsolescence des rappels, et
monitoring sans données personnelles dans les jobs. Chrome valide le lancement
SMS sans rechargement, la réception simulée et la restauration de l'audience.
Les définitions des endpoints mobiles sont exécutées en Node dans cette suite :
ce parcours KYC n'a pas été réalisé dans le SDK sur les téléphones.

Le processus worker compilé retourne 200 sur sa santé, 404 sur une route métier,
émet son heartbeat EMF, traite les cinq files et s'arrête avec code 0.
Les annonces de mise à jour sont désactivées dans cette fixture : cette famille
est vérifiée en démarrage/no-op, pas comme une campagne de diffusion réelle.

### Recette physique sans déplacement

La lecture authentifiée confirme que le trajet gratuit sélectionné appartient
au conducteur de test et n'a aucun autre passager actif. Une seule réservation
est créée via le formulaire Vivo, avec un repère signalant explicitement le test.
Elle est `pending`, sans occupation de place et avec `paymentStatus=not_required`.
Une alerte native Zwanga avec Refuser/Accepter et l'invitation dans l'application
sont observées sur le TECNO. L'acceptation est faite dans la fenêtre de
l'application, pas par le bouton de notification Android : ce dernier n'est
donc pas certifié par ce scénario.

Après acceptation, le serveur indique `accepted` et trois places restantes ;
le Vivo affiche la confirmation. L'annulation depuis le Vivo donne `cancelled`,
quatre places et un trajet toujours `upcoming`, sans pickup/dropoff. L'historique
de cette réservation fictive est conservé ; aucune réservation active de cette
recette n'est laissée en attente. Lors du premier passage, le TECNO recevait
l'état « Annulée », mais son compteur de places n'était pas actualisé ; le rejeu
après correction valide désormais aussi ce compteur (constat 9). La dernière capture
Vivo après annulation a échoué sur un timeout USB ; la confirmation serveur
est acquise, pas cette capture finale. Les essais de refus, chat, trajet en mouvement,
changement de destination et GPS en veille restent distincts et non validés ici.

## Constats et limites à traiter

### 1. Services BullMQ locaux indisponibles — blocage de recette

Au contrôle de 10 h 52 environ, les ports locaux API 5200, Redis 6379, Metro 8082
et admin 3000 répondent. Redis jobs 6381 et la santé du worker 5201 ne répondent
pas. La lecture des files ne peut donc pas aboutir.

La configuration locale sur disque active BullMQ et désigne Redis jobs 6381 ;
elle ne prouve pas les variables effectives des processus déjà démarrés.
`src/trips/ongoing-expiry/ongoing-trip-expiry.scheduler.ts` n'exécute le cron de
secours que lorsque BullMQ est désactivé. Les schedulers SMS/app updates suivent
également un choix entre worker et secours.

Conséquence conditionnelle : avec BullMQ effectivement activé et sans worker
fonctionnel, ces traitements périodiques ne sont pas assurés par les crons de
secours. Il faut vérifier les variables effectives, démarrer un worker isolé
avec fournisseurs simulés et prouver l'exécution de chaque famille métier avant
de valider la recette. Les huit tests techniques BullMQ ne suffisent pas.
Le worker métier isolé décrit ci-dessus fonctionne désormais ; il ne réactive
pas les envois du Redis jobs local 6381. Lors du nouveau contrôle de 11 h 21,
6381 et 5201 restent fermés.

Ces huit tests vérifient notamment la concurrence entre deux réplicas, la
recréation des ordonnanceurs, le catalogue des jobs, le rejet des payloads
inattendus, l'arrêt propre, la non-persistance d'erreurs sensibles, la reconnexion
Redis et le refus d'une politique d'éviction incompatible.

**Aucune conclusion sur l'état BullMQ de production n'est tirée de ces ports locaux.**

### 2. Fixture d'intégration réservations désynchronisée — confirmé dans le code

`../zwanga/tests/helpers/bookingBackendFixture.cjs:72` construit encore
`BookingsService` avec l'ancien jeu d'arguments. Le constructeur actuel injecte
notamment `BookingReadsService`, `CancelBookingService`,
`ChangeBookingStatusService` et `CreateBookingService` ; `create` délègue à
`this.creation.execute` dans `src/bookings/bookings.service.ts`.

La fixture doit être remise en phase avec les dépendances réelles avant de
relancer ce parcours PostgreSQL isolé. La suite mobile JavaScript verte ne
couvre pas cette fixture. L'échec d'exécution de cette intégration n'a pas été
rejoué dans cette recette : ne pas le présenter comme une nouvelle erreur de
production observée.

### 3. Jetons admin accessibles au JavaScript — durcissement de sécurité

`../zwanga-admin/lib/utils/cookies.ts:13` et `:19` écrivent access token et
refresh token avec `js-cookie`. Une exécution JavaScript malveillante dans cette
origine pourrait donc les lire. Les protections `sameSite: strict` et `secure`
en production n'en font pas des cookies `HttpOnly`.

La durée de 90 jours du cookie refresh n'est pas une preuve d'une validité serveur
de 90 jours. Aucun XSS exploitable n'a été démontré dans cette recette.
La CSP déclarée dans `../zwanga-admin/next.config.mjs:24` couvre notamment
`frame-ancestors`, `object-src` et `base-uri`, mais pas `script-src`. D'éventuels
en-têtes ajoutés par l'hébergement n'ont pas été inspectés.

Une évolution vers une session gérée côté serveur/cookies HttpOnly doit préserver
rotation, déconnexion, contrôles d'origine et protection CSRF ; ce n'est pas un
simple changement d'attribut possible depuis `js-cookie`.

### 4. Limiteur du formulaire recrutement — limites de résistance aux abus

`../zwanga-admin/app/api/recrutement-terrain/route.ts:81` conserve une Map locale
par IP. Le code contrôle le compteur temporel, mais ne retire pas les anciennes
clés et ne borne pas leur nombre. Les réplicas ne partagent pas les compteurs.
L'IP est prise dans `x-forwarded-for` puis `x-real-ip` (`:97`).

Le risque d'usurpation de cette IP dépend de la normalisation par le proxy de
confiance, non vérifiée en production. Il s'agit d'un risque conditionnel, pas
d'une attaque réussie. Prévoir une limite de cardinalité/expiration et vérifier
la frontière de confiance du proxy avant de considérer ce limiteur distribué.

### 5. Avertissement d'import circulaire mobile — impact non reproduit

Metro signale le cycle `notificationApi.ts` → `notifications/confirmedChange.ts`
→ `notificationApi.ts`. Les tests JavaScript terminent sans échec et les écrans
contrôlés s'ouvrent. Les notifications de changement confirmé doivent encore
être rejouées sur deux appareils avant de conclure à l'absence d'effet.

### 6. Conditions matérielles et autorisations

- Le TECNO est en charge USB mais descend à 2 % pendant cette recette. Les longs essais
  écran éteint/GPS ne sont pas représentatifs à ce stade.
- La localisation était initialement non autorisée. Après reconnexion, le Vivo
  affiche « Position partagée » et propose d'activer le suivi en veille.
  Le suivi en arrière-plan n'est pas validé. Aucun contournement de l'autorisation
  système ni position GPS fictive n'a été imposé.
- L'utilisateur a ouvert la session admin locale lui-même. Aucune session n'a
  été fabriquée et aucun compte administrateur n'a été créé pour contourner cela.

### 7. Parcours admin : distinguer le harnais de test du produit

Le premier parcours observait des écrans d'authentification encore en attente
alors que le profil serveur était chargé. Remettre la fenêtre Chrome de test au
premier plan et garder son focus a permis l'affichage, sans modification du
code admin ni de la session. Ce premier relevé n'est donc pas un défaut
d'authentification démontré.

Après correction du harnais et attente de l'affichage, les 34 pages du menu
visitées disposent de leur contenu principal, sans page d'erreur globale ni
exception JavaScript observée. Cela inclut les États financiers, le KYC, les
réservations, le support, SMS marketing, les mises à jour et les opérations
mobiles. Le nombre de boutons a été relevé, pas leur fonctionnement individuel.

Les rechargements complets rapprochés réinitialisent les caches du navigateur.
Ils ont produit 34 réponses 429, réparties sur `/safety/admin/reports`,
`/admin/stores/status` et `/notifications`. Les dernières pages ne présentaient
plus de 429 au relevé. Ne pas masquer ces réponses ni relever les quotas pour
faire passer la recette : la prochaine passe doit privilégier la navigation SPA,
une cadence raisonnable et l'arrêt du parcours au premier 429.

### 8. Interruption du serveur de développement mobile

Metro lancé avec 768 Mio de heap s'est arrêté avec un dépassement de mémoire.
Il a été relancé à 1 536 Mio, un seul worker, API locale inchangée. Le pont ADB,
devenu non répondant, a été redémarré ; les deux appareils et leurs redirections
USB ont été retrouvés. Les sessions ont été conservées et le scénario de
réservation ci-dessus a ensuite abouti. Cela confirme une limite du harnais de
développement, pas un crash natif Android ou une limite de capacité en production.

### 9. Compteur de places conducteur obsolète après annulation — corrigé et rejoué

Après annulation par le passager, la lecture authentifiée de l'API donne
`availableSeats=4` et `booking.status=cancelled`. Le TECNO montre le passager
« Annulée » et « Passagers · 0 », mais encore « 3 places » plusieurs minutes après.
Le cache RTK `getTripById` contient toujours 3, avec focus et réseau actifs.

La cause du défaut de polling est visible dans
`../zwanga/hooks/trip-detail/useTripDetailData.ts:57` : l'intervalle est calculé
à partir de `tripFromStore`, pas du trajet chargé dans le cache API. Ce trajet
est absent de `state.trips.items` lors du scénario ; `selectTripById` retourne
donc `undefined`, et l'intervalle est 0 malgré le trajet API `upcoming`.
La lecture des réservations, elle, utilise le statut du trajet API et actualise
correctement l'annulation. Le callback `refreshBookingLists` ne relit pas le trajet.

**Correctif appliqué et rejoué le 7 décembre, après l'audit initial :**

- Le détail calcule désormais le polling sur le cache de l'endpoint courant,
  avec les contrôles d'accès et d'expiration, et non seulement sur le store
  secondaire. Le sélecteur supplémentaire n'ouvre aucun abonnement réseau.
- Un hook dédié `useTripDetailCapacityRefresh` relit le trajet quand les
  réservations occupant des places changent. Les modifications de GPS, de dates
  ou d'ordre des lignes ne déclenchent pas cette lecture. Les décisions locales
  relisent également le trajet avec les réservations.
- Les fréquences de 15 s / 60 s et la suspension hors écran actif sont conservées ;
  aucune capacité n'est calculée arbitrairement côté client, aucune règle métier
  ni aucun style n'est modifié.
- **37 tests ciblés réussis**, dont cinq nouvelles régressions ; TypeScript,
  ESLint ciblé et contrôle du diff réussis.
- **Rejeu réel sur Vivo et TECNO réussi à 10 h 49 UTC :** formulaire de
  réservation gratuite, acceptation via l'invitation du conducteur, annulation
  confirmée sur le passager. Le conducteur reste sur son écran, sans actualisation
  manuelle : cache **4 → 3 → 4**, puis affichage vérifié « 4 places »,
  « Passagers · 0 » et « Annulée », malgré l'absence du trajet dans
  `state.trips.items`. Le relevé observe le retour à 4 après 3,739 s ; ce délai
  commence au lancement de l'observation, pas à l'envoi précis de l'annulation,
  et ne constitue pas un engagement de latence.
- Le serveur confirme les réservations fictives annulées, aucun embarquement,
  aucune dépose, aucun paiement. APK dev inchangé, nouveau JavaScript rechargé
  après redémarrage de Metro ; ni artefact release ni production validés ici.

Voir aussi `../zwanga/docs/CHANGEMENTS_TECHNIQUES.md`, entrée du 7 décembre sur
les places disponibles après annulation depuis un autre téléphone.

## Extension de la recette : écrans, interactions, disponibilité et accessibilité

### Périmètre et méthode

- [Matrice des écrans et limites](audit-2026-12-07-couverture-ecrans.csv) : inventaire
  des 69 fichiers mobiles hors layouts, dont 17 dynamiques, et des 34 pages admin
  parcourues. Un fichier de routage, un alias et un écran métier ne constituent
  pas nécessairement trois écrans différents. **Ce n'est pas un taux de couverture
  de toutes les fonctionnalités.** Les lignes non rejouées sont explicites.
- [Mesures des lectures API admin](audit-2026-12-07-mesures-api.csv) : nombre
  d'échantillons, médiane, p95 et maximum par chemin, en millisecondes. Les
  identifiants de ressources sont remplacés par `:id` ; aucune donnée métier.
- 36 routes ouvertes sur le Vivo avec compte de test authentifié, contrôle du
  chemin, du cache RTK, du PID et des hiérarchies Android. Pas de changement de
  PID ni de frontière d'erreur affichée sur ce parcours. Cela ne prouve pas
  l'absence de toute erreur JS ou d'ANR dans les autres états de l'application.
- 34 pages admin parcourues par les liens existants, sans rechargement intégral,
  en conservant les gardes réseau : lectures locales autorisées, mutations métier
  et appels externes bloqués. L'écran Paramètres contient un champ de mot de
  passe : sa présence seule ne signifie pas une déconnexion. Le harnais a été
  corrigé pour reconnaître la vraie route `/login`, puis Paramètres/Profil rejoués.
- Deux premières passes mobiles étaient recouvertes d'une ancienne confirmation
  d'annulation ; elles sont exclues des résultats. La confirmation a été fermée
  et les 36 routes rejouées. Le guide Paramètres a ensuite été fermé séparément
  pour examiner le véritable menu.
- Le TECNO, initialement à 1 % / 43,5 °C, atteint 45,2 °C au contrôle suivant.
  Aucun parcours intensif n'y est poursuivi. Le Vivo reste autour de 34,8 °C.
  Les nouveaux essais ne certifient donc pas un nouveau trajet complet à deux
  appareils ni le fonctionnement en veille.

### Interactions réellement effectuées dans cette extension

| Surface | Action et constat | Non couvert |
| --- | --- | --- |
| Mobile Paramètres | Guide « Compris » fermé ; menu de compte visible | Suppression, changement de PIN, photo, préférences et réglages système |
| Mobile Publication | Destination manquante : progression désactivée ; références départ/arrivée affichées ; sélecteur de répétition ouvert et fermé par Retour Android | Publication, récurrence enregistrée et nouvelles réservations |
| Mobile Demande | Formulaire initial et sélection des motos 2 puis 3 roues sans crash ; destination toujours requise | Prix recalculé, attribution, conducteur remplacé, nouvelle demande soumise |
| Mobile Réservations | Passage de la liste active vide à l'historique rempli | Notation, embarquement et dépose |
| Mobile Support | Recherche saisie ; lectures config/FAQ/tickets en 200 ; FAQ vide constatée | Nouveau ticket, email, appel et contact d'urgence ; le filtrage final hors écran n'est pas certifié |
| Mobile QR conducteur | Fiche reçue et associée au compte courant ; indisponibilité du QR expliquée par sa configuration locale | Partage et consultation depuis un autre téléphone |
| Admin Utilisateurs et Candidatures | Recherche d'une chaîne fictive inexistante, état vide, effacement et retour de la liste | Export complet, édition, suspension, suppression |
| Admin Candidatures | Tabulation sur six contrôles avec indicateur de focus ; détail ouvert par clic, tests du focus et d'Échap ; fermeture explicite réussie | Suppression d'une candidature |
| Admin États financiers | Cinq onglets consultés et panneaux distincts affichés, sans erreur JS | Exactitude comptable de chaque écriture et exports |

Les sélections mobiles sans destination restent un test d'interaction, pas une
validation du devis. Aucun nouveau trajet ni message métier n'est envoyé pendant
cette extension. Les tests d'authentification, KYC, paiements, crédit et rappels
automatisés ne deviennent pas des tests physiques par le seul fait que leurs
écrans s'affichent.

### Mesures locales observées

| Mesure | Échantillons | Médiane | p95 | Maximum |
| --- | ---: | ---: | ---: | ---: |
| `GET /health/live` depuis le PC | 20/20 réussis | 6 ms | 9 ms | 41 ms |
| `GET /health` avec base, Redis et prérequis du schéma | 20/20 réussis | 20 ms | 26 ms | 30 ms |
| Lectures GET API effectuées par les pages admin | 68/68 réussies | 58 ms | 306 ms | 350 ms |
| Navigation admin observée par le harnais | 34 | 1 057 ms | 1 205 ms | 1 608 ms |
| Navigation mobile observée, hors alias `/messages` | 35 | 1 253 ms | 2 169 ms | 2 603 ms |

La santé a été échantillonnée toutes les cinq secondes sur environ 95 secondes :
**40/40 est un constat sur cette fenêtre, pas un SLA de disponibilité.** Le p95
est le rang supérieur de l'échantillon trié, pas une estimation de capacité.
Les navigations incluent des attentes instrumentales minimales de 900–1 000 ms,
des caches chauds et parfois un guide : elles ne mesurent ni le premier affichage
ni un temps d'interactivité exact. Sur mobile, seulement quatre requêtes RTK
nouvellement démarrées ont été relevées : trop peu pour conclure par service.
La mesure des sondes exécutées via le débogueur n'est pas une latence réseau pure.

Le rendu Android montre des frames lentes dans de courtes fenêtres : par exemple
accueil 8 frames signalées lentes sur 29, p95 101 ms ; Mes trajets 6/39, p95 150 ms.
Les écrans avec seulement cinq ou six frames ne permettent pas un classement
robuste. Metro, le build debug et l'instrumentation influencent ces valeurs.
Une mesure de référence doit être répétée sur une release non débogable :
[documentation Android sur le rendu](https://developer.android.com/topic/performance/issues/render).
Aucun test de charge ni verdict de capacité à 1 000 trajets n'est produit ici.

### Défauts et limites confirmés pendant cette extension

**10. Accessibilité admin : lien et boutons sans nom accessible.** À 1 036 px
de largeur, le lien de barre supérieure « Gérer les trajets » n'a aucun nom dans
l'arbre d'accessibilité. `app/components/admin/Topbar.module.css` masque son
`span` sous 1 320 px ; le SVG est `aria-hidden` et le lien n'a pas de libellé
alternatif. Dans `app/(admin)/candidatures/page.tsx`, les deux boutons poubelle
visibles sont également sans nom. Ajouter des noms explicites, sans changer le
style ni exposer des données inutiles dans ces libellés.

**11. Accessibilité admin : modal Candidatures non géré au clavier.** Après
ouverture réelle par clic, le focus n'entre pas dans le dialogue. Les trois
premières tabulations atteignent encore des boutons derrière lui. Échap ne ferme
pas la fenêtre ; le bouton Fermer fonctionne. La présence de `aria-modal=true`
ne suffit pas. Prévoir focus initial, confinement du focus, fermeture Échap et
restitution du focus au déclencheur, puis rejouer ce scénario exact.

**12. Dashboard admin : débordement horizontal reproductible.** Fenêtre de
1 036 px, document de 1 221 px ; un panneau et son graphique dépassent à droite.
Les autres pages ne débordent pas du document dans cette passe, même si certaines
tables disposent d'un défilement interne. Vérifier la grille et les largeurs
minimales du panneau avant toute correction ; aucun redesign effectué.

**13. Mobile : contrôles iconiques non nommés et petites cibles.** Les hiérarchies
repèrent des candidats sur Profil, Demandes, Réservations, Paiements, Parrainage,
Récurrences, Favoris, Édition profil, Support et Signalement. Vérification concrète :
le retour de Paramètres n'a qu'une icône et une surface observée de 24 × 25 dp,
sans agrandissement déclaré dans le style ; les boutons retour/ajout de Support
n'ont pas de libellé explicite et leurs limites observées font 40 × 40 dp. Les
références de publication ajoutent aussi des fermetures iconiques non nommées.
La règle de contrôle est une cible d'au moins 48 × 48 dp avec un nom pertinent :
[recommandations Android](https://developer.android.com/guide/topics/ui/accessibility/apps).
Les autres petits rectangles peuvent être tronqués ou avoir une zone tactile
supplémentaire : ils restent des candidats, pas autant de défauts confirmés.
TalkBack, contraste et agrandissement du texte n'ont pas été certifiés.

**14. Support mobile : une FAQ vide est présentée comme une panne.** Les trois
lectures `/support/config`, `/support/faq` et `/support/tickets` renvoient 200 ;
la FAQ contient zéro entrée. Dans `hooks/support/useSupportData.ts`,
`isFaqError || !faqResponse?.data?.length` déclenche pourtant le message
« Le centre d'aide en ligne est indisponible ». La FAQ locale reste disponible.
Séparer l'absence de contenu et l'erreur réseau dans le message utilisateur.

**15. QR conducteur : configuration dev manquante, pas une panne de lecture.**
Le cache `getPublicDriverCard` est réussi et l'identifiant de la fiche correspond
au compte. `PUBLIC_WEB_URL` est vide dans ce runtime dev ; `driverQrLink` refuse
donc de construire un lien et l'écran reste « indisponible ». Configurer une
adresse web locale réellement accessible pour ce scénario et présenter un
diagnostic approprié. Aucun domaine de production n'est substitué et aucune
variable de production n'est modifiée.

**16. Worker connecté à l'API locale : recette bloquée à ce niveau.** Le contrôle
de la configuration locale dédiée échoue à la connexion Redis sur 6381 ; le
point de santé worker 5201 n'est pas joignable. Cela ne concerne pas Redis de
l'API sur 6379 et n'indique rien sur AWS. Ne pas démarrer aveuglément ce worker :
les données existantes et l'activation du marketing pourraient déclencher des
envois. Une liaison de recette isolée doit être préparée avant de valider le
parcours réel téléphone → API 5200 → BullMQ → effets visibles.

En parallèle, **les huit tests Redis et les neuf scénarios métier isolés ont été
rejoués et réussissent**. Le dernier lot métier prend 31 s ; vrais PostgreSQL,
Redis, worker compilé et composants admin, fournisseurs simulés. L'avertissement
`allkeys-lru` du test Redis est volontaire : le dernier test vérifie précisément
le refus de consommer avec une politique d'éviction. Ce n'est pas la configuration
acceptée du worker. Les comptes et services métier n'ont pas été utilisés pour
ces envois simulés.

Les constats 10 à 16 sont documentés, **pas corrigés dans cette extension de
tests**. Le correctif des places est déjà traité séparément au constat 9.
Les cas restant sans preuve comprennent notamment : cycle complet de commande
à deux téléphones, GPS/veille/reconnexion, nouveau prix après destination modifiée,
flux financiers de bout en bout, SDK Didit, OTP réel, notifications système,
parcours passager natif avec compte strictement passager, rôles interdits et
autres branches des 17 routes mobiles dynamiques. Le vert des suites ne les
remplace pas.

## Correctifs locaux après la recette étendue

Cette passe répond à la demande de correction qui suit l'extension ci-dessus.
Les constats précédents décrivent l'état observé avant correction et sont
conservés pour la traçabilité. Aucun déploiement ni activation des envois réels.

| Constat | Correction appliquée | Vérification / limite |
| --- | --- | --- |
| 4 — limiteur recrutement | Compteurs expirés nettoyés, nombre de clés borné à 10 000, adresses IP validées, aucune éviction de compteur actif pour contourner le quota. Nettoyage au plus une fois par seconde. | Tests de quota, expiration exacte et saturation ; limite toujours locale au processus. La normalisation des en-têtes par le proxy et une limitation distribuée restent à vérifier. |
| 5 — import circulaire notifications | Transformations du cache séparées du module RTK ; application uniquement après confirmation serveur. | Régressions sur plusieurs pages, refus sans mutation, absence du cycle ; notifications système à rejouer sur appareils. |
| 10 — noms accessibles admin | Libellés explicites du lien de gestion des trajets et des boutons de suppression de candidature. | Après redémarrage admin par l'utilisateur, noms présents et aucun contrôle sans nom dans l'arbre d'accessibilité des deux pages inspectées. |
| 11 — dialogue Candidatures | Hook/utilitaire de focus réutilisable, titre associé, entrée et confinement du focus, Échap et restitution au déclencheur. | Vraie page montée avec données synthétiques dans Chrome : Tab/Maj+Tab, Échap et retour au déclencheur réussis. Rejeu sur l'admin local authentifié : entrée, quatre tabulations et fermeture Échap réussies, sans suppression. |
| 12 — dashboard débordant | Largeur minimale des panneaux corrigée et colonnes de grille compressibles, sans masquer globalement le débordement ni modifier le style visuel. | Admin local après redémarrage : pas de débordement du document à 390, 768, 1 036 et 1 440 px. À 1 036 px, document 1 026 px, contre 1 221 px avant correction. |
| 13 — actions iconiques mobiles | Noms, rôles et cibles minimales 48 × 48 dp sur les actions ciblées ; suppression du bouton de photo imbriqué. | Tests de contrats et composants ; TalkBack, grandes polices et cibles finales sur téléphones restent à rejouer. |
| 14 — FAQ vide | Messages distincts pour chargement, erreur, absence de contenu distant et contenu reçu. | Tests du vrai hook ; réponse 200 vide ne devient plus une panne, réponses intégrées conservées. |
| 15 — QR sans configuration | Diagnostic explicite et retrait des tentatives de rafraîchissement inutiles sans URL valide. | Tests configuration vide/invalide ; domaine public de recette non fourni, aucun remplacement par une URL de production. |

Fichiers admin principaux : `app/components/admin/Topbar.tsx`,
`app/(admin)/candidatures/page.tsx`, `app/(admin)/dashboard/dashboard.module.css`,
`lib/hooks/useDialogFocus.ts`, `lib/utils/dialogFocus.ts`,
`lib/server/recruitmentRateLimit.ts` et `app/api/recrutement-terrain/route.ts`.
Les protections d'authentification, CSRF et les quotas existants sont conservés.
Le guide de sécurité a servi à borner le limiteur sans permettre la remise à
zéro de compteurs actifs par saturation.
Le détail mobile est consigné dans `../zwanga/docs/CHANGEMENTS_TECHNIQUES.md`.

### Résultats de validation de cette passe corrective

- Admin : **305 tests sur 41 fichiers réussis**, aucun échec ni test ignoré.
- Mobile : **126 tests ciblés réussis** (80 puis 46 complémentaires) ; ce n'est
  pas une relance complète des 4 621 tests de la passe initiale.
- TypeScript mobile et admin : vérifications sans émission réussies.
- BullMQ métier : **9 scénarios isolés réussis**, environ 38 s, avec PostgreSQL,
  Redis, le worker compilé et les composants admin. Fournisseurs simulés,
  aucune utilisation des files et données métier existantes.
- Rejeu Chrome de la vraie page Candidatures avec données synthétiques : focus
  et restitution au bouton d'origine réussis, zéro mutation métier.
- Rejeu admin local authentifié après redémarrage : noms accessibles, dialogue
  au clavier et dimensions du dashboard validés ; aucune suppression déclenchée.

Les premiers contrôles juste après rechargement étaient encore sur l'attente
d'authentification, fenêtre masquée. Le contrôle définitif attend le contenu et
met la fenêtre de recette au premier plan. Un premier harnais attendait également
un `h1` sur Candidatures, qui possède un `h2` : cette attente de test a été corrigée,
sans modifier le produit pour satisfaire le harnais.

### Points non résolus par ces correctifs

État à la fin de cette première passe ; les évolutions de la reprise figurent
dans la section suivante.

- Le worker connecté à l'API habituelle (constats 1 et 16) n'est pas réactivé :
  l'activation sur des données existantes pourrait déclencher des envois réels.
  Les neuf scénarios isolés ne prouvent pas ce parcours avec les téléphones.
- La fixture SQL réservations obsolète (constat 2) reste à remettre en phase.
- La migration des jetons admin vers une session serveur/HttpOnly (constat 3)
  reste à concevoir et tester avec CSRF, rotation et déconnexion ; aucun simple
  changement de cookie ne prétend résoudre ce point.
- Le QR reste dépendant d'une page web de recette réellement disponible.
- Aucun rejeu physique de ces derniers correctifs, certification complète
  d'accessibilité, nouvelle mesure release ou validation de production.

## Reprise des traitements en attente — 7 décembre

### Fixtures SQL remises en phase

- La recette réservations utilise désormais l'injection Nest réelle de
  `BookingsService`, des commandes/lectures et de leurs repositories TypeORM
  (`tests/helpers/bookingBackendFixture.cjs` et `bookingDomainProviders.cjs`
  dans le dépôt mobile). Le constructeur positionnel périmé est supprimé.
  Les dépendances hors scénario refusent toute invocation métier inattendue ;
  elles n'activent pas de cycle de vie de fournisseur ou de cron.
- La recette OTP exécute aussi la migration réelle
  `AccountDeletionPhonePolicy1780000150000` dans son schéma jetable. La politique
  produit n'est pas modifiée pour satisfaire le test.
- La doublure du dialogue admin de la recette commerce était un objet de module
  à la place d'un composant. Son import par défaut est corrigé, avec une assertion
  de forme du composant, sans masquer les avertissements React.
- Le contrôle `scripts/check-integration.cjs` est exécuté séquentiellement sous
  Node 24.22.1 : réservations **10**, crédits **8**, commerce **9**, OTP **6**.
  PostgreSQL/PostGIS et Redis sont jetables ; le cache de la fixture réservations
  reste en mémoire. Les sorties réseau métier sont bloquées ou doublées.
  Aucun envoi SMS réel, aucune migration de la base habituelle.

### Rejeu physique et compléments de validation

- Vivo, JavaScript de développement rechargé depuis Metro : diagnostic QR
  remplacé par le QR avec une fiche de recette sur `http://127.0.0.1:3002`.
  Le bouton d'aperçu ouvre réellement Chrome sur la fiche publique, réponse
  HTTP 200, `no-store` et `noindex`. Copier/partager le lien local restent
  désactivés. Configuration limitée au processus de recette et redirection USB ;
  aucun `.env` ni domaine de production modifié. Ce n'est pas un scan entre deux
  téléphones ni une publication HTTPS de la fiche.
- La fiche web passe **8 tests**, dont un serveur Next construit et une API
  HTTP synthétique : données privées exclues, erreurs distinctes, données
  actualisées et en-têtes protecteurs. Le build web utilisé est celui déjà présent
  localement ; aucun nouveau build web ou mobile n'est revendiqué.
- Le rejeu Support a trouvé deux cibles supplémentaires trop petites. Champ de
  recherche et action « Nouveau ticket » sont maintenant nommés et mesurent
  **96 pixels / 48 dp** sur le Vivo (densité 320). La zone visible inspectée ne
  contient plus de cible sous 48 dp ni de contrôle sans nom. Cela ne certifie
  pas l'intégralité de l'écran, TalkBack ou les grandes polices.
- Le formulaire ouvert par « Nouveau ticket » présentait ensuite une fermeture
  sans nom et sept catégories trop petites. `SupportTicketModal.tsx` et ses styles
  ajoutent noms/rôles, état sélectionné/occupé, labels persistants des champs et
  cibles 48 dp. Le Vivo confirme la fermeture et les sept catégories à 96 pixels,
  puis le bouton d'envoi entièrement visible à 96 pixels après défilement.
  Ouverture, choix d'une catégorie et fermeture réussis sans envoyer de ticket.
  Zéro contrôle actif sans nom ni cible trop petite dans les deux captures du
  formulaire ; le bouton d'envoi reste désactivé avec les champs vides.
- **28 tests mobiles ciblés** et TypeScript sans émission passent. ESLint ciblé
  passe également sur les fichiers corrigés. **17 tests
  admin d'accès et de renouvellement de session** passent également ; ces tests
  protègent les comportements existants, pas encore une session HttpOnly.
- TECNO à faible charge : pas de nouvel essai prolongé ni de rejeu de course
  à deux appareils. Aucun test de charge, paiement réel, redéploiement ou
  réactivation du worker des files habituelles.
- Des avertissements WebSocket apparaissent pendant le rechargement Metro.
  Le contrôle ultérieur confirme le transport `websocket` connecté sur le Vivo,
  le handshake HTTP local en 200 et l'upgrade WebSocket local réussi. Cela ne
  valide pas l'échange de messages ni les événements métier de course.

### Session admin sur Vercel : préparation, non implémentée

L'utilisateur confirme Vercel pour l'admin de production. Les jetons sont encore
dans les cookies lisibles par JavaScript de `lib/utils/cookies.ts` : le constat
reste **ouvert**. Il ne suffit pas de changer un attribut côté navigateur.

Préparation du lot suivant :

1. Cookie de session opaque, HttpOnly, Secure en production, durée bornée et
   révocation serveur ; aucun JWT retourné au navigateur. Stockage partagé entre
   instances, jamais uniquement dans une Map. Le connecteur MongoDB de l'admin
   existe ; son utilisation effective en production reste à confirmer avant
   d'en faire le stockage des sessions chiffrées.
2. Relais serveur de même origine, destination amont fixe et routes autorisées,
   protection CSRF/Origin, absence de cache et de journalisation des secrets.
   Préserver les contrôles de rôle backend et admin.
3. Rotation concurrente avec compare-and-swap/verrou distribué et reçu idempotent,
   déconnexion qui ne peut pas être annulée par une réponse tardive, séparation
   des comptes/onglets et conservation de session sur panne transitoire.
4. Traiter séparément les fichiers KYC. Le formulaire courant autorise quatre
   images de 5 Mio dans une requête multipart et télécharge les documents en
   Blob. La limite Vercel par défaut de 4,5 Mo rend dangereux un relais global
   sans changement du transport. L'option bêta 20 Mio exige une configuration
   spécifique et ne suffit pas à garantir ce multipart avec son enveloppe ni
   les téléchargements. Prévoir un transfert privé direct à autorisation courte,
   avec contrôle d'identité, taille, MIME et rattachement au dossier ; aucun
   contournement consistant à rendre le JWT de nouveau lisible dans le navigateur.
5. Avant bascule : tests inter-instances, CSRF, origine interdite, expiration,
   double renouvellement, réponse perdue, révocation, nouveaux comptes, panne
   du stockage, fichiers proches de 5 Mio, quatre pièces et téléchargement.
   Validation Vercel Preview distincte de la recette locale.

Références consultées : [limite de charge utile Vercel](https://vercel.com/docs/errors/function_payload_too_large)
et [option 20 Mio en bêta](https://vercel.com/changelog/vercel-functions-now-support-request-bodies-up-to-20mib).
Aucune nouvelle ressource, variable secrète de production ou session serveur
n'est créée par cette préparation.

Traces privées de reprise : `integration-gate.log`,
`booking-integration-normal.log`, `public-card.log`, `qr-replay.json` et dernières
hiérarchies dans `extended/`. Ne pas publier les journaux Metro, pages HTML ou
captures contenant des identités, URL signées ou autres données de recette.

## Reprise ciblée : condition KYC du conducteur

Les tests supplémentaires du 7 décembre portent sur la condition KYC, sans
déploiement, sans modification de la base habituelle des téléphones et sans
lancement d'un fournisseur de vérification, SMS ou paiement réel.

- Le test HTTP avec contrôleur, DTO, projection et PostgreSQL réels vérifie une
  offre conditionnelle au budget exact du passager. Un booléen transmis comme
  chaîne est refusé ; la condition apparaît dans la lecture passager ; une
  acceptation sans approbation est refusée ; refuser l'offre laisse la demande
  ouverte, sans conducteur attribué ni trajet créé. L'identité HTTP est simulée
  dans cette fixture, pas le mécanisme de production JWT.
- La cause `driver_requirement` manquait dans le précontrôle de
  `TripRequestsService`, contrairement à la relecture transactionnelle ; le
  contrat est maintenant uniforme. Aucun changement de règle d'approbation.
- Dans le mobile, un refus KYC sur trajet partagé après une approbation locale
  périmée ouvrait seulement un message générique. Le dialogue volontaire de
  vérification est désormais proposé, sans empêcher le refus de l'offre et sans
  réagir à une réponse d'une demande déjà quittée.
- Les contrôles SQL appliquent les précautions PostgreSQL d'isolation des essais :
  aucune requête de recette n'est dirigée vers une base de production. Les
  fixtures possèdent leur cluster et leurs données synthétiques ; aucun worker
  habituel ni fournisseur externe n'est activé.

Résultats de cette passe : **245 contrôles réussis**, soit 124 tests backend,
25 scénarios offres/négociation PostGIS (156 scénarios filtrés, non exécutés),
27 scénarios SQL de trajets partagés, 33 intégrations réservations/crédits/
commerce/authentification et 36 tests mobiles. TypeScript mobile et compilation
applicative backend sans émission réussis. Les tests auth utilisent Redis isolé
et un fournisseur SMS simulé ; cela ne valide pas les files BullMQ habituelles.

Sur Vivo et TECNO, ouverture de l'information KYC passager puis retour au
formulaire par « Faire plus tard » confirmés. Pas de lancement Didit. Le choix
différé est agrandi et les contrastes améliorés. **Écart natif encore ouvert sur
TECNO :** mesure Fabric de 48 dp mais bornes d'accessibilité de 34,5 dp, même
après relance à froid. Sur Vivo, les bornes exposées sont bien de 48 dp. Le
contrôle TalkBack et la notification système restent à réaliser. L'écran noir
initial du TECNO a disparu après relance de Zwanga Dev, sans cause racine établie.

L'échange KYC complet entre deux utilisateurs reste couvert ici par les tests
isolés, pas par un rejeu intégral entre les deux téléphones. Aucun nouvel APK
release ni verdict de disponibilité/performance en production dans cette passe.
Les détails mobiles sont consignés dans le journal technique de `zwanga` ; les
captures et journaux de la recette restent privés dans `tmp/operations/`.

## Extension : reprise réseau, files et recherche admin des réservations

Passe locale du 7 décembre, terminée vers 15 h 34 (Kinshasa). Aucun déploiement,
aucun test de charge et aucun envoi fournisseur réel. Les clusters des tests
PostgreSQL/Redis sont jetables ; la base habituelle n'a pas reçu leurs données.

### Correctif autorisé : recherche et export des réservations

Le navigateur a reproduit le plantage de `/bookings` pendant une recherche :
une réservation avait un passager dont `phone` était nul, mais le filtre client
appelait `phone.includes()`. La recherche ne portait en outre que sur les 50
lignes affichées, et l'export ignorait son texte.

- Suppression du filtre client. Nom/prénom et téléphone sont recherchés côté
  serveur, avant pagination, avec un total filtré. Les champs de profil absents
  ne font plus planter l'écran ; les résultats serveur ne sont pas refiltrés.
- Liste et export utilisent le même constructeur SQL et les mêmes filtres
  admin (`status`, `search`). L'export conserve toutes les correspondances,
  indépendamment de la page et de sa taille.
- Recherche paramétrée, limitée à 160 caractères ; `%`, `_` et `\` restent des
  caractères littéraux. Tableaux, objets, texte trop long et octet nul sont
  refusés. Les gardes administrateur et les limites de débit restent en place.
- La saisie attend 300 ms, annule le temporisateur précédent, revient à la
  première page et efface la sélection groupée. Le cache distingue les recherches
  et n'affiche pas les lignes d'un ancien filtre pendant le chargement.
- Aucun fichier CSS ni style de la rubrique n'a été modifié dans ce lot.

Validation du lot : **69 tests backend** (SQL réel, contrats et HTTP) et **311
tests admin** réussis, dont **6 nouvelles régressions** de recherche/export.
Les 69 comprennent la précédente exécution de 45 tests : ne pas les additionner.
La fixture SQL contient 55 correspondances en attente : pages de 50 puis 5,
export de 55 lignes, exclusion d'une réservation acceptée et des autres profils.
Le cas du téléphone nul, les recherches littérales et les refus 401/403 sont
couverts. TypeScript admin et backend applicatif sans émission réussis.

Rejeu Chrome réel : saisie sans résultat, effacement et retour à la liste ;
ouverture d'un lien contenant recherche, statut et page 2 ; export HTTP 200 avec
les mêmes filtres et sans `page`/`limit`. Le XLS vide filtré comporte uniquement
son en-tête. Son téléchargement sur disque a été neutralisé par le harnais.
Le rejeu exigeait de remettre la fenêtre de test au premier plan : deux essais
en arrière-plan restaient sur la vérification d'authentification, sans plantage
de la rubrique. Cela ne certifie pas la reprise de tous les onglets en veille.

### Autres validations réalisées pendant cette passe

| Périmètre | Résultat mesuré | Portée |
| --- | --- | --- |
| BullMQ de bout en bout | 9 tests réussis | HTTP, PostgreSQL, Redis, navigateur de campagne isolé et worker compilé ; fournisseurs simulés |
| Garde-fous SQL métier | 160 tests réussis, 8 suites | Concurrence places/transactions, annulation, arrivée, destination, changement de conducteur, expiration |
| Attribution et négociation | 181 tests réussis | Suite PostgreSQL dispatch complète, sans filtrage des scénarios |
| Résilience BullMQ/Redis | 8 tests réussis | Reconnexion, ordonnanceurs, arrêt avec drainage, validation des messages et refus d'une politique d'éviction incompatible |
| Suite JavaScript mobile | 4 655 réussis, 1 échec, 1 ignoré | 4 657 tests, 542 fichiers ; ce n'est pas une validation native exhaustive |
| Sondes locales de santé | 40/40 réponses HTTP 200, maximum 86 ms | Environ 95 secondes, sans charge ; ne mesure pas un SLA |

Les quatre premières lignes représentent **358 tests backend distincts** ;
avec les 69 du lot admin, cette passe compte 427 tests backend réussis. Les
exécutions historiques du rapport ne doivent pas être ajoutées comme des
scénarios distincts.

Sur Vivo : injection ciblée d'une erreur 503 puis d'une erreur réseau sur la
lecture des réservations, affichage de l'erreur et reprise par le bouton de
réessai sans perte de session. Observations instrumentées d'environ 3,4 et
3,2 secondes, incluant l'automatisation Android. Ce n'est pas un essai radio en
mode avion. Liens vers un trajet ou une réservation inexistants : HTTP 404 et
écran indisponible avec retour. Trois coupures contrôlées du transport WebSocket
se reconnectent en 1 132, 1 305 et 1 268 ms sans multiplier les écouteurs.

### Limites et défauts restant ouverts

- La suite mobile complète reste **rouge** : le snapshot d'extraction de styles
  du support diffère après les ajustements locaux de cibles tactiles. Les
  différences observées concernent notamment les dimensions minimales de 48 dp.
  La référence n'a pas été remplacée automatiquement pour faire passer le test.
- Un lien vers une demande de trajet inexistante reçoit bien 404, mais affiche
  encore une erreur générique avec réessai, pas une explication spécifique.
- Le worker habituel n'a pas pu être inspecté : connexion au Redis dédié local
  indisponible. Les tests BullMQ isolés ne prouvent pas sa disponibilité.
- Le catalogue BullMQ observé comprend cinq traitements : SMS marketing,
  archives KYC, revue des noms, mises à jour d'application et expiration des
  trajets en cours. Cela ne signifie pas que tous les cron jobs/webhooks du
  projet ont déjà été migrés.
- Le test complet de trajet réel à deux téléphones, GPS/veille, prestataires,
  encaissement réel, TalkBack et l'écart de cible KYC sur TECNO restent distincts
  de ces validations. Pas de certification iOS, release, production ou de
  capacité à 1 000 trajets simultanés.
- La recherche textuelle globale n'a pas fait l'objet d'une mesure de capacité
  sur un volume de production ; les tests fonctionnels ne démontrent pas les
  performances à cette échelle. Aucune migration d'index n'a été ajoutée ici.

Preuves privées supplémentaires : `boundaries-{sql,dispatch,redis,admin-search}`,
`physical-boundaries.json`, `admin-booking-failure.json`,
`admin-bookings-fixed.json`, `extended/admin-interactions.jsonl` et
`extended/health.json`, dans le répertoire temporaire de recette. Ne pas publier
les profils Chrome, captures, sessions ni journaux bruts.

## Suite de la recette

1. Poursuivre sur les deux builds désormais identiques, avec le TECNO suffisamment
   chargé et les autorisations de localisation appropriées aux essais en veille.
   Le rafraîchissement des places décrit au constat 9 et son rejeu exact à deux
   appareils sont désormais validés localement ; poursuivre les autres parcours.
2. Compléter les actions admin au-delà de l'affichage des 34 pages. La session
   locale est ouverte ; le contrôle réseau bloque les mutations métier et les
   appels externes. Définir chaque scénario et ses données fictives avant
   d'autoriser sa mutation dans le harnais.
3. Reprendre conducteur/passager : demande, première offre, acceptation,
   localisation, embarquement, destination modifiée avec double accord, arrivée,
   annulation autorisée/interdite, notifications et reconnexion.
4. Étendre la recette isolée validée aux autres traitements métier et préparer
   une connexion contrôlée de l'API locale à son worker, sans démarrer une
   diffusion réelle à partir des données déjà présentes.
5. Les fixtures SQL ciblées sont réparées et relancées ; effectuer encore les
   validations release et CI séparément des essais debug. Poursuivre le lot de
   session serveur admin décrit ci-dessus sans casser les transferts KYC.

## Traces locales

Les preuves temporaires sont dans `tmp/operations/audit-20261207/` (non destinées
à Git) : `android-build.log`, `android-install.json`, `mobile-tests.log/json`,
`admin-tests.log/json`, `admin-pages-settled.json`,
`backend-security-tests.log/json`, `tecno-tabs.json`, `worker-inspect.json`,
`bullmq-e2e.log/json`, `physical-journey-status.json`, `capacity-replay-cache.json`,
`tecno-capacity-fixed.png` et autres captures
d'écran. Ne pas publier les captures brutes ou journaux privés susceptibles de
contenir des données des comptes de test.

L'extension ajoute `extended/mobile-passenger-0-clean.json`, les hiérarchies
Android privées, `admin-0/12/24/32.json`, les journaux d'interactions,
`mobile-read-probes.json`, `health.json` et `summary.json`. Les fichiers CSV
publiables liés plus haut ne contiennent que des chemins, métriques et limites.

La passe corrective ajoute `admin-fixes-replay.json`, les régressions ciblées et
le harnais privé `dialog-browser.cjs` ; `admin-tests.log/json` et
`bullmq-e2e.log/json` contiennent les dernières exécutions. Ces traces ne doivent
pas être publiées en bloc avec les captures et données de recette privées.

Pour les correctifs de dépendances et leurs limites, voir
[le compte rendu dédié](node-dependencies-security-2026-10-27.md).

## Reprise de recette : arbitrage Didit et sixième traitement BullMQ

Actualisation du 7 décembre 2026, contrôles terminés vers 19 h à Kinshasa.
Cette section actualise notamment les constats précédents sur le worker local
et le catalogue de cinq traitements. Elle ne constitue ni un déploiement, ni
une validation exhaustive de toutes les fonctionnalités.

### Contrôles exécutés pendant cette reprise

| Périmètre | Résultat courant | Portée |
| --- | --- | --- |
| Admin, suite JavaScript complète | 316/316 réussis, 43 fichiers | Tests locaux ; composants et contrats, pas 316 manipulations réelles du navigateur |
| Mobile, suite JavaScript complète | 4 655 réussis, 1 échec, 1 ignoré ; 4 657 tests | Échec de référence des styles Support ; test iOS/Ruby ignoré |
| Backend KYC, notifications et worker | 130/130 réussis, 6 suites | Tests ciblés de service, contrôleur et câblage |
| Arbitrage KYC PostgreSQL | 6/6 réussis | Base temporaire isolée, verrous/concurrence/reprises/migration |
| Parcours BullMQ interclients | 10/10 réussis | HTTP, PostgreSQL/PostGIS et Redis réels isolés ; prestataires simulés |
| Arbitrage admin dans Chrome isolé | Réussi | Composant et client RTK réels, API synthétique |
| Compilation/vérification TypeScript | Réussie backend production, admin et mobile | Pas une compilation native Android/iOS ; pas une exécution complète de Jest backend |
| Architecture et infrastructure ciblées | 27 tests réussis | Contrats locaux ; aucun plan/apply Terraform |
| Documentation infrastructure | Contrôle réussi | `check-infra-documentation.sh HEAD WORKTREE` |
| Sources natives et frontières réseau mobile | Contrôles réussis | Contrôles statiques, pas un binaire release |
| Taille des sources mobile | Échec | `app/favorite-locations.tsx` : 406 lignes comptées par le contrôle, maximum 400 |

Ces résultats ne s'additionnent pas aux anciennes exécutions des mêmes suites.
Une première compilation backend avec un plafond de heap de 768 Mio a échoué
par manque de mémoire ; la compilation de production a ensuite réussi avec
1 536 Mio. Aucune limite métier n'a été désactivée pour obtenir ce résultat.

### Nouveau scénario de non-régression BullMQ

`src/background-jobs/jobs.e2e.spec.ts` couvre désormais l'arbitrage admin avec
les véritables routes admin, la lecture du statut par le client mobile et le
sixième traitement `kyc-review-sync-v1` :

1. Accès anonyme refusé en 401 et accès passager refusé en 403.
2. Permission d'écriture Didit refusée : opération bloquée, KYC toujours en
   attente, aucune notification de validation.
3. Didit simulé accepte la décision mais sa réponse est perdue : Zwanga reste
   en attente ; une décision opposée avec le même identifiant est refusée.
4. BullMQ relit l'état du prestataire, confirme l'opération et expose le statut
   approuvé à la lecture mobile ; une seule notification est inscrite en base.
5. Rejeu HTTP puis réveil BullMQ supplémentaire : aucun deuxième envoi de
   décision au prestataire et aucune deuxième notification en base.
6. Le worker autonome compilé démarre, expose sa santé et ses métriques,
   exécute les six files puis se ferme proprement.

Le test vérifie la notification persistée, **pas sa réception push sur un
téléphone**. Le refus et la perte de réponse Didit sont simulés ; aucune
décision réelle n'a été envoyée à Didit. La fixture ajoute la migration et les
dépendances requises par les vrais contrôleurs. Le service OTP financier hors
scénario refuse tout appel ; les gardes d'authentification et de rôle ne sont
pas remplacés par un accès libre. La stratégie JWT de la fixture ne démontre
pas à elle seule le contrôle des sessions serveur en production.

### Admin réel, dossier KYC autorisé

La session admin locale a été ouverte par l'utilisateur. Les mutations métier
et les appels externes directs du navigateur restent bloqués par le harnais.
La lecture authentifiée du dossier de test a confirmé :

- statut local en attente, statut Didit `In Review`, lecture fraîche ;
- une pièce d'identité, quatre catégories de contrôle et archive disponible ;
- deux images consultables, effectivement chargées dans l'interface via les
  routes protégées, affichées sous forme d'URL `blob:` locale ;
- boutons de validation/refus désactivés avec une justification vide ;
- aucun contrôle sans nom dans l'arbre d'accessibilité de la page inspectée,
  aucune exception JavaScript observée ;
- aucune validation, aucun refus ni reprise de décision réelle effectués.

Le signalement métier affiché dans le dossier n'est pas une erreur technique
de chargement. Un chargement apparemment figé après changement de dossier a
été levé en réactivant le focus du navigateur de recette ; ce constat n'est
donc pas retenu comme un défaut applicatif reproduit. La liste KYC a répondu
environ en 53 à 88 ms et la lecture fraîche du dossier sélectionné en environ
2,2 s. Ces mesures locales incluent le contexte de développement et ne sont
pas des engagements de performance en production.

### Téléphones physiques et disponibilité locale

Le Vivo et le TECNO sont à nouveau autorisés en USB et reliés à Metro 8082 et
à l'API 5200 par des tunnels locaux. Les deux sessions sont authentifiées,
sur deux comptes de test distincts. Le rôle de compte remonté par les deux
sessions est `driver` ; cela ne démontre pas un nouveau trajet complet
conducteur/passager. Le précédent trajet fictif est maintenant terminé, ses
deux réservations d'essai sont annulées et les quatre places sont disponibles.
Aucune réservation supplémentaire n'a été créée pendant cette reprise.

- TECNO : les quatre onglets principaux ont été parcourus. Le cache comportait
  encore des erreurs réseau issues de l'absence de tunnel USB ; les lectures
  authentifiées des profils et des demandes ont ensuite répondu 200 sur les
  deux appareils. Sa température autour de 42,7 °C et sa batterie à 13 %
  limitent les essais prolongés ; les parcours supplémentaires ont utilisé le
  Vivo (55 %, environ 33 à 34 °C).
- Vivo : Paramètres, Support, Sécurité, Signalement, Vérification et Mise à
  jour ouverts sans crash ni contrôle sans nom détecté. Aucun SOS, signalement
  ou nouveau parcours Didit envoyé. Plusieurs cibles tactiles restent petites
  dans d'autres écrans ; la vérification automatique utilise une approximation
  de densité et ne remplace pas TalkBack ou une mesure native exhaustive.
- Lectures Demandes, Réservations, Notifications et Portefeuille exercées.
  La navigation Messages n'a pas été concluante : le chemin observé était
  Notifications. Une interruption du harnais a également empêché de conclure
  le premier parcours Historique des paiements. Ce dernier a été rejoué avec
  succès après reprise : deux lectures HTTP, environ 219 et 221 ms, écran prêt
  en environ 1,55 s en incluant l'automatisation.
- Une série de santé de 40 réponses sur 40 était verte, maximum 119 ms.
  D'autres sondes ont observé des indisponibilités transitoires, dont vers
  17 h 55 UTC. Le PID de l'API a changé et son parent est un processus en mode
  watch ; le déclencheur exact de ce redémarrage n'est pas établi. La dernière
  vérification retrouve API et worker en HTTP 200. Ne pas transformer la série
  verte en garantie de disponibilité continue ni en mesure de SLA.

### Worker habituel : différence avec le worker isolé validé

Le Redis de jobs local est maintenant accessible, avec `noeviction`. Les cinq
files habituelles possèdent chacune un ordonnanceur et aucun job en échec,
en attente ou actif au dernier relevé. Leurs réveils terminés ne prouvent pas
que les envois SMS ou les archives sont activés : le processus habituel utilise
un préchargement de sécurité qui désactive ces effets réels.

La file `kyc-review-sync-v1` et son ordonnanceur sont absents du Redis habituel.
La nouvelle version du worker les crée et les traite correctement **dans le
test isolé**, mais cette nouvelle version n'a pas été substituée au worker
habituel pendant la recette. Les deux tables d'arbitrage KYC sont présentes
dans la base locale et aucune migration enregistrée dans le code ne manque
dans cette base. Ce contrôle en lecture seule ne décrit pas la base AWS.

### Décision de préparation au déploiement

**Pas de feu vert global à ce stade.** Le parcours technique KYC/BullMQ est
validé localement dans les limites ci-dessus. Restent à traiter ou à valider :

1. Revoir précisément les changements de styles Support et leur référence de
   test, puis réduire le fichier Favoris sans contourner le garde-fou de taille.
2. Relancer de façon contrôlée la nouvelle version du worker local, avec ses
   protections contre les envois réels, puis vérifier la sixième file.
3. Confirmer le droit d'écriture de la clé Didit et effectuer, avec autorisation
   explicite sur un dossier prévu à cet effet, une décision réellement
   répercutée chez Didit. Les tests simulés ne valident pas cette permission.
4. Terminer le durcissement des sessions admin : `lib/utils/cookies.ts` lit et
   écrit encore les jetons avec `js-cookie`. Cette reprise ne le remplace pas
   par une session serveur HttpOnly.
5. Terminer le parcours de course à deux appareils, GPS/veille et notification
   push réelle, les contrôles d'accessibilité manuels et les validations CI et
   des artefacts release. Aucun essai de capacité à 1 000 trajets ni contrôle
   AWS de production n'a été effectué ici.

Preuves privées de cette reprise : `tmp/operations/readiness-20261207/`
(`kyc-unit`, `kyc-sql`, `kyc-browser`, `admin-kyc-read`, `preflight`) et les
dernières exécutions `admin-tests`, `mobile-tests`, `bullmq-e2e` du répertoire
de recette existant. Ne pas publier les données de session, les captures KYC
ni les journaux bruts. Les modifications de cette reprise concernent les
tests/fixtures et le présent rapport ; aucun déploiement, SMS réel ou paiement
n'a été déclenché.

## Reprise du 7 décembre — worker relancé et correctifs mobiles autorisés

Cette reprise actualise les points 1 et 2 de la décision précédente : ils sont
maintenant levés localement. Elle ne vaut ni déploiement ni validation complète
de la production.

### Correctifs appliqués

- **Lancement BullMQ local :** `scripts/local-jobs.cjs` importait l'entrée
  protégée par `require.main === module` sans appeler son démarrage. Le worker
  expose maintenant `bootstrap`, appelé et attendu par le lanceur. Les erreurs
  asynchrones remontent en échec ; catalogue, handlers et module du worker sont
  aussi contrôlés pour refuser un build périmé. Dix tests du lanceur passent.
- **Test backend obsolète :** `waiting-wiring.spec.ts` exigeait que sa migration
  soit toujours la dernière. Il vérifie désormais sa présence unique, en
  conservant les assertions sur le module, les entités et l'ordre des effets.
  Les doublures asynchrones et assertions inutiles ont été nettoyées pour le
  lint, sans modifier les traitements métier.
- **Support mobile :** après revue du diff d'accessibilité (cibles 48 dp,
  centrage des catégories, espace de fermeture), mise à jour de la seule
  référence de styles concernée. Les 81 clés et tous les autres contrats de
  styles/API restent contrôlés.
- **Favoris mobile :** extraction de `FavoriteLocationCard`, sans changement
  d'apparence. Tests des textes, badges, bordures, accessibilité, édition et
  suppression sans propagation vers l'édition.
- **Défaut métier supplémentaire reproduit sur Vivo :** édition d'un favori,
  fermeture puis ajout conservait l'ancien favori comme cible de modification.
  `useFavoriteLocationEditor` efface maintenant cette cible lors d'un ajout et
  rend les deux modes exclusifs. Deux régressions ont d'abord échoué puis passé :
  nouvelle création sans mise à jour du favori précédent, et édition conservée
  pour le lieu sélectionné. Le nettoyage du minuteur suit sa référence React.

### Worker habituel, données et protections

Avant remplacement, vérification **en lecture seule** : aucune décision KYC,
capture/purge d'archive, campagne ou destinataire SMS en attente ; aucun job
Redis actif/en attente ; aucune migration locale manquante. Seul l'ancien
processus de worker identifié sur le port 5201 a été arrêté. L'arrêt Windows
n'est pas présenté comme un drainage gracieux : les files étaient au repos.

Le build applicatif actuel a été compilé dans un répertoire séparé, puis lancé
sur les mêmes PostgreSQL et Redis de recette. Il reste actif après ces tests.
Les **six files** possèdent chacune un ordonnanceur, dont `kyc-review-sync-v1`.
La sixième file a effectué plusieurs réveils réussis ; aucun échec constaté.
Redis conserve `noeviction`.

Le processus utilise un environnement explicite de recette, ignore les fichiers
`.env` au démarrage Nest et ne reçoit pas les clés des fournisseurs. SMS réels,
écritures Didit et S3 sont désactivés. Le garde réseau refuse les connexions
hors des ports PostgreSQL/Redis locaux ; ce refus a été testé avant démarrage.
Aucune tentative externe supplémentaire observée pendant la surveillance.
Un réveil réussi avec aucun dossier à traiter n'est **pas** la preuve d'une
décision Didit réellement synchronisée ni d'un SMS/archive réellement produit.

### Résultats de cette reprise

| Contrôle | Résultat et périmètre |
| --- | --- |
| Backend Jest complet | 5 267 réussis, 0 échec ; 1 615 non exécutés, dont les intégrations nécessitant une activation spécifique |
| PostgreSQL/PostGIS isolé | 160 réussis dans 8 suites : finances, droits, arrivée, destination, expiration, changement de conducteur, résilience |
| BullMQ bout en bout isolé | 10 réussis, vrais PostgreSQL/Redis jetables, clients et fournisseurs de recette ; inclut le démarrage du worker actuel |
| Admin complet | 316 réussis, 43 fichiers, aucun échec |
| Mobile JavaScript étendu | 4 660 réussis, aucun échec, 1 non exécuté (Ruby/iOS indisponible sous Windows) |
| Favoris/formulaires/carte ciblés | 74 réussis ; deux nouvelles régressions de transition ajoutées après le lancement de la suite étendue ; 26 retestés après le nettoyage React |
| Lanceur et architecture | 28 réussis ; cycles, frontières API/worker et absence de schedulers HTTP dans le worker contrôlés |
| Dernières fixtures backend | 14 réussis après nettoyage lint (attentes et points d'entrée) |
| Compilation / analyse | Compilation backend de production, TypeScript mobile sans émission et ESLint ciblé réussis ; pas une exécution du lint global |
| Taille mobile | 1 524 sources contrôlées, aucun dépassement de 400 lignes |
| Sondes finales locales | 20/20 résultats attendus sur API/worker, maximum observé 35 ms, routes métier du worker refusées en 404 |

Ces nombres ne doivent pas être additionnés comme des scénarios indépendants :
certains contrôles ciblés recouvrent les suites complètes. Les tests SQL isolés
n'activent pas toutes les intégrations ignorées par la suite Jest générale.
Les sondes de santé sont un échantillon court, sans charge ; elles ne mesurent
ni SLA, ni latence des parcours métier, ni capacité de production.

### Rejeux d'interface

- **Vivo :** ouvrir/fermer l'édition, ouvrir/fermer l'ajout, demander puis annuler
  une suppression. Trois favoris conservés, pas de sauvegarde/suppression
  confirmée, pas de crash ni contrôle actif sans nom ou sous 48 dp détecté dans
  la liste inspectée. Support et son formulaire ouverts puis fermés sans ticket
  envoyé. Cela ne remplace pas un audit TalkBack complet.
- **Metro de recette :** `CI=true` désactivait explicitement le suivi des
  sources dans Expo et expliquait le vieux code malgré un rechargement.
  Le lanceur de recette a été corrigé et son seul serveur identifié relancé ;
  le scénario Favoris a ensuite réussi sur le code courant. Aucun changement
  du projet Firebase, des permissions Android ou de l'APK natif.
- **Admin navigateur :** SMS marketing, mises à jour, boutiques, opérations
  mobiles, paramètres et profil relus dans la session locale protégée. Réponses
  API 200, pas d'erreur runtime, pas de contrôle sans nom dans l'arbre accessible
  ni de débordement horizontal détecté. Mutations et envois réels non testés.
- **TECNO :** conservé hors des essais prolongés en raison de sa température
  autour de 43 °C. La recette complète de course à deux appareils reste ouverte.

### Conclusion actualisée

**Les deux blocages locaux autorisés sont corrigés et le worker actuel est
opérationnel en mode protégé. Pas de feu vert global à la production.**
Restent la décision Didit réelle autorisée sur un dossier prévu pour cela,
le durcissement des sessions admin HttpOnly, le parcours complet à deux
téléphones (GPS, veille, notifications), l'accessibilité manuelle, iOS et les
artefacts release/CI. Aucun test de charge ni changement AWS n'a été effectué.

Preuves locales privées : `tmp/operations/readiness-20261207/` (suite backend,
retest final, état du worker, sondes et rejeu Favoris) et les dernières sorties
`mobile-tests`, `admin-tests`, `bullmq-e2e`, `boundaries-sql`, `extended/admin-22`
et `extended/admin-29` dans `tmp/operations/audit-20261207/`. Les logs et
captures bruts ne doivent pas être publiés.

## 2026-12-07 — Course publiée sur les appareils et transition embarquement/arrivée

### Périmètre de cette nouvelle passe

Recette locale autorisée sur les comptes de test, avec une course publiée gratuite.
Départ et arrivée fictifs sélectionnés au moyen des callbacks du formulaire de
développement ; publication, réservation, acceptation, démarrage et confirmations
actionnés sur les interfaces Android. Ce choix ne constitue pas une validation
de la recherche Google de ces adresses. Aucun paiement, SMS, appel Didit ou S3
réel n'a été sollicité. Aucune modification AWS, aucun test de charge.

### Constats et corrections

- La sélection initiale d'un point d'embarquement éloigné de plus de 100 m est
  refusée. Après choix du point de recette, une seule réservation est créée ;
  le conducteur reçoit la notification et l'accepte. La capacité passe de
  quatre à trois places. Le passager peut ouvrir le suivi avant le départ.
- Une seconde réservation du même trajet est refusée en 400, le démarrage par
  le passager est refusé en 404 et une arrivée avant embarquement en 409.
  Ces vérifications utilisent l'API locale depuis les sessions des appareils ;
  elles ne représentent pas trois parcours de boutons complets. Le harnais
  attendait initialement 403 pour le démarrage interdit : le 404 de la garde
  de propriété est également un refus valide, pas une autorisation indue.
- **Défaut reproduit :** après confirmation d'embarquement du conducteur,
  deux appuis successifs du passager sur le même emplacement ont confirmé
  l'embarquement puis l'arrivée 1,783 seconde plus tard. Les déclarations
  serveur identifient ces actions comme manuelles. Aucun déplacement GPS
  simulé n'avait eu lieu. La réservation gratuite est terminée, sans paiement ;
  le trajet parent est resté en cours. Il n'a pas été réécrit pour masquer le cas.
- **Correctif mobile :** `useRideStageHandover` interdit pendant trois secondes
  qu'une action d'arrivée nouvellement apparue hérite du second appui
  d'embarquement. Protection du bouton, du panneau détaillé et du gestionnaire
  d'envoi ; périmètre compte/rôle/trajet/réservation. Le délai commence lors
  de l'apparition de l'arrivée, pas au premier appel réseau. Les confirmations
  GPS, le désaccord, la file hors ligne et les droits serveur ne changent pas.
- **Libellé du reçu :** la course gratuite annonçait un paiement confirmé.
  Le reçu indique désormais qu'il n'y a rien à payer ; la comptabilité ne change
  pas. Le règlement en jetons avec un reste cash nul n'est pas qualifié de gratuit.

### Vérifications effectivement réalisées dans cette passe

| Contrôle | Résultat |
| --- | --- |
| Mobile ciblé, transitions et paiements | 258 réussis, aucun échec ; inclut 50 contrôles UI/transition |
| SQL isolé, arrivée/finances/destination/expiration/changement de conducteur/résilience | 160 réussis, 8 suites |
| Attribution et négociation sur PostgreSQL isolé | 181 réussis ; durée totale de suite 266,79 s, pas une latence de requête |
| TypeScript, lint et taille après le garde-fou de transition | Réussis ; 1 525 sources, aucune au-dessus de 400 lignes |
| Sondes locales API/worker | 20/20 réponses attendues, maximum observé 100 ms ; sondes courtes sans charge |
| Worker au début de passe | Six files présentes, aucune tâche en échec, politique `noeviction` ; pas un envoi fournisseur réel |

Les deux régressions de double appui et celle du libellé gratuit ont été observées
en échec avant correction. Les 50 contrôles de transition sont inclus dans les
258 tests, pas additionnels. La suite backend complète de la section précédente
n'a pas été relancée dans cette passe. Les temporisations du harnais CDP ajoutent
une attente de lecture : ses durées ne doivent pas être présentées comme des
mesures de latence API.

### Limites et reprise

Le parcours complet après correction reste à rejouer. L'injection GPS initiale
du harnais a échoué avant une séquence complète : aucun trajet simulé de bout en
bout n'est déclaré validé. Les demandes avec/sans négociation, changement de
destination en mouvement, perte réseau, arrière-plan et reprise sont couverts
partiellement par les suites isolées, pas encore par cette recette à deux écrans.

TECNO : pause à 45,6 °C, puis application mise en arrière-plan à 46,3 °C (9 % de
batterie). Le seuil utilisateur de 5 % n'a pas été atteint ; la chauffe a motivé
l'arrêt anticipé. Vivo reconnecté après `offline`, correctif chargé dans le
runtime dev. À la demande de l'utilisateur, préparation du remplacement du
TECNO par un émulateur Small Phone ; son image impose 2,5 Gio malgré une demande
de 1 Gio. Android Studio et l'admin sont arrêtés par l'utilisateur ; seule la
fenêtre Chrome dédiée à la recette admin a été fermée par l'agent, profil conservé.
L'APK existant des téléphones est ARM 32 bits : un APK de développement x86-64
distinct a été compilé hors ligne puis installé sur l'émulateur. L'APK des
téléphones a été restauré avec un hash identique à celui de la sauvegarde.
L'écran de connexion de l'émulateur utilise bien l'API locale ; la connexion du
compte conducteur n'est pas encore validée. Les tunnels ADB de cet émulateur ont
dû être rétablis pendant l'essai, sans changement de permission Android.

Après accord explicite, le serveur Metro inutilisé sur 8081 et ses six workers
ont été arrêtés ; Metro 8082, Redis et le worker BullMQ sont restés actifs.
Malgré cela, la mémoire libre est descendue à 660 Mio avec l'émulateur chargé :
celui-ci a été arrêté, sans création d'une nouvelle course. Le backend sous
supervision `nest --watch` a changé de processus et son port était temporairement
indisponible ; ce constat ne suffit pas à attribuer le redémarrage à la mémoire.
Après retour de l'API, 20/20 sondes API/worker sont conformes (maximum 41 ms,
hors charge). Les six files examinées n'ont ni tâche en attente, ni tâche active,
ni échec. Les interfaces admin/web restent arrêtées volontairement.

TypeScript a également été relancé après la correction du libellé du trajet
gratuit : succès ; le lint ciblé incluant ce fichier est conforme. La suite
BullMQ de bout en bout a été relancée : 10 tests réussis, PostgreSQL/Redis
jetables et fournisseurs simulés, sans envoi réel ni intervention AWS.

Après un second accord explicite, arrêt du seul compilateur `nest --watch` :
le processus API compilé est resté actif et son `/health/live` répond 200.
La configuration de l'API et le worker protégé ne sont pas remplacés. Les
changements backend ne seront plus rechargés automatiquement tant que le mode
watch n'aura pas été relancé. L'émulateur est ensuite relancé avec surveillance
de la mémoire. Aucun feu vert global au déploiement sur la base de cette passe.

Preuves privées : `tmp/operations/journeys-20261207/` et sorties actualisées
`boundaries-sql`, `boundaries-dispatch` dans `tmp/operations/audit-20261207/`.
Ne pas publier les captures, identifiants de sessions ou journaux bruts.

### 2026-12-08 — Reprise après changement de Wi-Fi et vérification du reçu gratuit

Au nouveau contrôle, l'API compilée répond 200, mais Metro et le worker de recette
ne sont plus à l'écoute. Leur arrêt est constaté, sans en attribuer la cause au
Wi-Fi. Metro 8082 et le worker protégé sont relancés ; les redirections USB vers
5200 et 8082 sont rétablies. L'API locale et les sessions de recette sont vérifiées
sur Vivo et émulateur. Aucun `.env` ni service de production n'est modifié.

Le précontrôle ne trouve ni migration à appliquer, ni travail KYC/SMS en attente,
ni tâche active/en attente/en échec dans les six files examinées ; Redis indique
`noeviction`. Le worker conserve les SMS, écritures Didit et accès S3 désactivés,
et son garde réseau ne constate aucune tentative externe à 00:07:52 UTC. Cette
preuve concerne ce processus worker, pas tous les fournisseurs de l'API.

La connexion du conducteur sur l'émulateur a bien été validée depuis le dernier
point de ce rapport. L'ancienne course gratuite a été terminée par la route API
normale du conducteur après contrôle de sa seule réservation déjà terminée,
embarquée, déposée et sans montant dû. Il s'agit d'une clôture API, et non d'un
rejeu physique de la fin de course. Le nouveau formulaire de publication est
préparé avec des coordonnées fictives, mais n'est pas soumis : la RAM libre
descend à environ 550 Mio. Seul l'émulateur de recette est arrêté ; le Vivo,
Metro, l'API compilée et BullMQ restent disponibles. Aucun nouveau trajet de
cette recette n'est créé. Un autre trajet apparu depuis la référence initiale,
hors du marqueur de recette, est laissé intact.

La recette sur Vivo vérifie le reçu « Trajet gratuit » et « Vous n'avez rien à
payer pour ce trajet », sa fermeture par « Pas maintenant » et l'écran de
réservations sans réservation active. Aucun paiement ni pourboire n'est envoyé.
Le défaut de dialogue Google de précision GPS répétitif a aussi reçu une
régression conducteur/passager : le suivi de secours automatique désactive
uniquement ce dialogue, conserve les options de précision/cadence et le délai
de reprise, puis rend la main au suivi natif. Les deux nouveaux tests échouent
avant correction et passent ensuite. Le bref contrôle émulateur ne remplace pas
un test natif prolongé ou en arrière-plan.

Validation actualisée : 260 tests mobiles ciblés réussis, aucun échec/ignoré,
TypeScript sans émission et lint ciblé incluant le correctif GPS conformes.
20/20 sondes API/worker sont conformes (maximum 53 ms hors charge). Le double
appui embarquement/arrivée corrigé, le déplacement GPS complet et les échanges
demande/négociation restent à rejouer de bout en bout sur deux appareils ; aucun
feu vert global production ou validation exhaustive n'est déduit de ces tests.

Preuves privées actualisées : `tmp/operations/journeys-20261207/mobile-*.json`,
`vivo-free-receipt.json`, `tmp/operations/readiness-20261207/monitor-local.json`
et `worker-protected.json`. Ne pas publier les journaux ou captures bruts.

### 2026-12-08 — Limites métier rejouées et diagnostic natif du TECNO

Les fixtures PostgreSQL/PostGIS isolées passent : 160 tests dans huit suites
(concurrence de réservation, cohérence financière, aide à l'arrivée, paiement à
l'arrivée, changement de destination, expiration à 24 h, résilience, changement
de conducteur), puis 181 tests de demandes/offres. Ce ne sont pas des courses
réalisées sur les téléphones ni des mesures de latence HTTP. Les résultats privés
sont `tmp/operations/audit-20261207/boundaries-sql.json` et
`boundaries-dispatch.json`.

Depuis la session authentifiée du Vivo, quatre requêtes HTTP interdites sont
rejetées : consulter toutes les réservations du conducteur et démarrer son trajet
(404, masquage volontaire de ressource), confirmer l'embarquement à sa place
(403), annuler une réservation terminée (400). L'état du trajet et de la
réservation gratuite de recette est comparé avant/après et reste inchangé.
Il s'agit d'appels depuis le runtime réel du téléphone, pas de quatre parcours
par gestes dans l'interface. Preuve : `vivo-boundaries.json` dans le dossier
privé de recette. Une nouvelle série de 20 sondes API/worker passe, maximum
37 ms hors charge ; cela ne mesure pas la disponibilité en production.

Le TECNO disparaît du runtime Metro après deux événements Android distincts :
arrêt par manque de mémoire, puis exception native au passage en arrière-plan.
La pile pointe `ReactActivityDelegate.onUserLeaveHint` / `Objects.requireNonNull`.
Le délégué inerte du lanceur Expo dev ne possède pas de moteur React et ne
neutralisait pas ce rappel ; son délégué de redirection en hérite. Le correctif
mobile ne touche que ce délégué temporaire, est rejoué par `postinstall`, contrôlé
par le gate release et refuse une source fournisseur inconnue. Six régressions
de patch et trois tests du gate passent, ainsi que le lint ciblé. La compilation
native et le rejeu sur appareil sont des validations séparées encore à obtenir
à ce point du rapport ; Metro seul ne met pas à jour cette partie de l'APK.

Aucun nouveau trajet de cette passe n'a été soumis. Le TECNO oscille autour de
45 °C ; son statut thermique Android nul ne suffit pas à autoriser une recette
prolongée, car aucune température HAL n'est fournie par ce contrôle. Le seuil de
pause de la recette n'est pas relevé à 55 °C. Le worker protégé ne constate aucune
tentative externe au contrôle de 00:23:12 UTC. Aucun paiement, SMS, arbitrage Didit,
accès S3 réel ou changement AWS n'est effectué. Le double appui puis déplacement
GPS, l'arrivée et les échanges avec/sans négociation restent à rejouer sur une
paire d'appareils stable ; pas de validation exhaustive ni de feu vert production.

Complément natif : `assembleDebug` ARM hors ligne réussit en 3 min 13 s (un seul
worker Gradle). Le rappel corrigé est présent dans la classe Kotlin compilée,
contrôlée avec `javap`. Le nouvel APK privé est
`tmp/operations/journeys-20261207/app-phones-lifecycle.apk` ; l'original est
conservé et la somme de contrôle est dans `android-phones-lifecycle-build.json`.
La mise à jour du Vivo attend encore l'accord Android : écran
`PackageInterceptActivity`, horodatage du paquet inchangé et délai client ADB
atteint. Ne pas déduire son installation de la seule compilation réussie.
ADB a été rétabli dans une session persistante après blocage de son serveur ;
aucune application personnelle n'a été fermée. Le TECNO reste à 45,5 °C au
dernier contrôle et n'est pas sollicité pour une nouvelle course. Aucun réglage
thermique, permission système ou donnée d'application n'a été effacé.

L'utilisateur ne voyant pas la confirmation, l'APK est ensuite copié dans
Téléchargements sur le Vivo, sous un nom propre à ce correctif sans écraser un
autre fichier. L'installation manuelle est demandée à l'utilisateur ; aucune
autorisation Android n'est accordée à sa place. La reprise des parcours physiques
attend la confirmation de mise à jour, puis la vérification de sa version réelle.

### 2026-12-08 — Nouveau build installé sur Vivo et reprise réseau contrôlée

Après confirmation de l'utilisateur, la somme SHA-256 de l'APK effectivement
installé sur Vivo correspond au build corrigé. Metro avait cessé de répondre ;
il est relancé avec un seul worker et des URL locales. API et worker répondent.
Trois cycles physiques de démarrage, passage à l'accueil Android et retour
conservent le même processus sans nouvelle exception fatale dans son journal
crash. La session de test se restaure après l'hydratation initiale. Cela ne
prouve pas une disparition générale des crashs, ni la correction rejouée sur le
TECNO où le problème initial a été trouvé. Preuve privée :
`tmp/operations/journeys-20261207/vivo-native-lifecycle.json`.

Les quatre refus métier sont rejoués depuis le Vivo mis à jour, toujours conformes
et sans modification de l'ancienne course gratuite. L'écran des réservations
actives est parcouru. La première simulation réseau par suppression du tunnel USB
ne produit pas l'erreur attendue ; faute de preuve que la requête échoue, ce résultat
reste non concluant et ne doit pas être présenté comme un défaut applicatif.
Le tunnel est rétabli. Un second test injecte un échec fetch limité à la lecture
des réservations de l'API locale et en compte l'interception : un appel bloqué,
message d'erreur visible, pas de faux état vide, session et processus conservés.
Après retrait de la simulation, l'actualisation récupère normalement. La fonction
fetch originale est rétablie, avec garde de restauration automatique.
Preuves distinctes : `vivo-network-recovery.json` (non concluant) et
`vivo-fetch-recovery.json` (injection locale contrôlée, réussie).

La nouvelle série de 20 sondes API/worker passe, maximum 42 ms hors charge ; ce
n'est pas un test de charge. Le worker protégé indique zéro tentative externe
au contrôle de 00:48:34 UTC. Aucune nouvelle course ni action fournisseur réelle
n'est déclenchée. Le TECNO reste en pause thermique ; publication, réservation,
demande avec/sans négociation, déplacement GPS et arrivée sur deux appareils
restent une recette distincte non terminée. L'admin, arrêté, n'est pas retesté ici.

### 2026-12-08 — Publication gratuite, défaut d'accessibilité et reprogrammation

Après refroidissement, le TECNO reçoit le même APK dev corrigé que le Vivo. La
somme du binaire installé est vérifiée ; un cycle court démarrage / accueil
Android / retour conserve son processus sans nouvelle exception fatale. Preuve
privée : `tmp/operations/journeys-20261207/tecno-native-lifecycle.json`. Ce résultat
complète les trois cycles Vivo, sans certifier une absence générale de crash.

Une nouvelle publication fictive gratuite de quatre places est effectuée depuis
le TECNO et ouverte sur le Vivo. La tentative de réservation sans repère de départ
est correctement refusée, sans réservation créée ni place consommée. En revanche,
le nom accessible du bouton reste « opération en cours » alors que son état est
disponible. Le correctif mobile fixe explicitement ce nom et le rôle bouton ;
validation et garde contre les doubles envois sont inchangées. La hiérarchie native
retrouve le nom attendu. Les 29 tests ciblés de réservation, ESLint ciblé et le
contrôle TypeScript mobile passent. La fin complète de ce parcours physique de
réservation reste à rejouer : son départ a expiré pendant le diagnostic.

La reprogrammation propose explicitement une nouvelle publication, pas la
réouverture de l'ancienne. Après accord de l'utilisateur, une tentative de reprise
est arrêtée par le garde thermique ; la recherche de nouvelle publication reste
vide. Le TECNO est à 45,3 °C puis mis en arrière-plan. Aucun doublon n'est créé,
l'ancienne publication sans réservation demeure dans l'historique.

La revue du contrat mobile/backend révèle un second défaut, confirmé par deux
régressions rouges avant correction : renvoyer des repères inchangés, notamment
vides, écartait les coordonnées déjà enregistrées et relançait inutilement le
géocodage. `TripsService.reprogram` ne les écarte désormais qu'en cas de changement
effectif d'adresse ou de repère. Les coordonnées explicitement envoyées restent
prioritaires ; les règles d'éligibilité, la gratuité et l'historique sont préservés.
Les 22 tests backend de reprogrammation passent, ainsi que les 24 tests mobile
repères/reprogrammation. Il s'agit d'une correction locale : l'API compilée encore
en cours d'exécution ne l'a pas chargée, et aucun déploiement n'a été effectué.

Le worker protégé indique zéro tentative externe au contrôle de 01:13:45 UTC.
Pas de paiement, SMS réel, écriture Didit/S3 ou modification de production. Les
parcours avec négociation, déplacements GPS et arrivée sur la nouvelle course
restent non terminés ; l'admin reste hors de cette passe.

**Reprise de cette même passe après refroidissement :** la compilation isolée du
backend réussit. Le nouveau processus est d'abord vérifié sur 5202, puis remplace
la seule API locale de recette sur 5200. Configuration minimale `NODE_ENV=test`,
clés de session locales conservées, aucune synchronisation de schéma, connexions
sortantes autorisées uniquement vers PostgreSQL/Redis locaux ; les identifiants
fournisseurs sont absents et les paramètres OAuth de constructeur sont fictifs.
Les essais Google OAuth, cartes serveur et prestataires réels ne sont donc pas
certifiés par cette instance protégée. `.env` et la production restent inchangés.

À 44,7 °C, le TECNO publie une seule nouvelle course gratuite via le formulaire,
à l'horaire choisi de 03:00. La réponse serveur et la lecture de l'ancien trajet
confirment les points conservés et l'historique intact, sans ancienne réservation.
La première sonde privée comparait des champs géométriques internes absents de la
réponse publique ; la sonde corrigée compare `departureCoordinates` et
`arrivalCoordinates`. Son premier échec n'est pas un échec produit.

Le Vivo rejoue le refus pour repère manquant : bouton accessible toujours nommé
correctement. Le départ réel, hors itinéraire, est également refusé sans réserver
de place. Sélection du départ fictif via le rappel du sélecteur de développement,
sans modification GPS système, puis deux appuis physiques de confirmation : une
seule réservation en attente. Le TECNO reçoit la demande dans l'application et
l'accepte. État serveur : course à venir, une réservation acceptée non embarquée,
trois places disponibles, montant nul et `paymentStatus=not_required`. Le Vivo
affiche « Réservation confirmée » et « Aucun paiement demandé ». La réception dans
l'application ne valide pas les push externes Expo, bloqués par la recette.

Deux refus HTTP supplémentaires sont conformes sur cette nouvelle course :
démarrage par le passager 404, dépose avant embarquement 409. Au démarrage depuis
le TECNO, le garde thermique arrête l'action ; dernier relevé 45,2 °C, batterie
41 %. L'application conducteur est remise en arrière-plan, sans modifier les
réglages. La course et la réservation acceptée sont conservées, pas recréées.
Embarquement, double appui entre étapes, déplacement GPS et arrivée restent à
rejouer. Les preuves privées sont les phases horodatées dans
`tmp/operations/journeys-20261207/events.jsonl` et les hiérarchies d'écran.

Contrôles de code : 22 tests backend, 29 tests mobile réservation et 24 tests mobile
reprogrammation/repères passent. TypeScript mobile et compilation backend passent.
Le test backend ne présente plus d'erreur ni d'avertissement lint ; aucune erreur
dans la méthode modifiée. Le lint du reste de `trips.service.ts` conserve 173 erreurs
préexistantes (188 dans la base Git), donc aucun lint global vert n'est annoncé.

Après remplacement de l'API, 20/20 nouvelles sondes API/worker réussissent,
maximum 43 ms hors charge. À 01:32:16 UTC, les protections API et worker indiquent
zéro tentative de connexion externe. Ce contrôle ne mesure pas la capacité sous
charge et ne certifie pas les intégrations fournisseurs ni la disponibilité AWS.

### 2026-12-08 — Démarrage sur Vivo et passage du TECNO en passager

À la demande de l'utilisateur, le compte conducteur propriétaire de la course
gratuite existante est connecté normalement sur le Vivo, après déconnexion du
compte qui avait réservé. Aucun rôle serveur n'est modifié. Deux appuis physiques
sur « Démarrer le trajet », puis la confirmation « Démarrer », aboutissent à une
seule requête de démarrage observée : HTTP 200, 126 ms. L'écran conducteur ouvre
la navigation « Trajet en cours » ; la relecture API confirme `ongoing`.

Après Accueil Android puis retour dans l'application, la navigation et l'état
serveur sont conservés. Le processus reste identique et aucun crash fatal n'est
détecté dans son journal de crash. Mesure Android de retour à chaud : 66 ms ; ce
n'est ni une mesure de démarrage à froid, ni une preuve de stabilité prolongée.
Vivo à 32,2 °C et 58 % lors de ce contrôle.

Le TECNO, refroidi à 41,9 °C, est ensuite ouvert et connecté normalement au compte
passager de la réservation, conformément au choix de l'utilisateur. Une fenêtre
« Arrivée confirmée » apparaissait à la reconnexion : inspection du composant et
comparaison des identifiants confirment qu'elle concerne l'ancienne réservation
gratuite déjà terminée, pas la course actuelle. L'invitation à noter est fermée
par « Pas maintenant », sans paiement. Le TECNO affiche ensuite « Trajet en cours »
et « Trajet gratuit » pour la même course que le Vivo. À 02:09:54 UTC : réservation
`accepted`, `pickedUp=false`, `droppedOff=false`, `paymentStatus=not_required` ;
TECNO à 42,7 °C et 41 %. Aucune course ou réservation supplémentaire créée.

Les prochains essais utilisent explicitement le ciblage privé
`tmp/operations/journeys-20261207/two-phones-current-target.cjs` : Vivo conducteur,
TECNO passager, avec les mêmes contrôles d'identité et de destination locale.
L'observateur temporaire de la requête de démarrage a été retiré. La protection
réseau API comptabilise désormais trois tentatives sortantes bloquées, contre
zéro pour le worker ; ne pas reprendre le constat antérieur « zéro tentative API ».
Aucun accès fournisseur réel n'est validé par cette recette protégée.

Cette passe valide le démarrage et la reprise à chaud, pas l'embarquement, les
déplacements simulés ni l'arrivée. Aucun changement de production, de permission
Android, de `.env` ou de logique métier n'a été effectué pendant cette passe.

Contrôle final à 02:22 UTC : l'appui physique sur « Voir l'arrivée » ouvre bien
`/booking/navigate/...` sur le TECNO. La carte contient les repères conducteur,
passager, prise en charge et destination. Le premier essai avait ouvert la fiche
véhicule ; après fermeture et contrôle visuel, le second appui atteint le suivi.
Ce premier appui non concluant ne permet pas d'affirmer un défaut reproductible.
L'estimation d'arrivée indique explicitement « Estimation indisponible » : la
précision de l'ETA n'est donc pas validée. Dernier relevé TECNO : 40 %, 43,6 °C.
La réservation reste acceptée, sans embarquement ni dépose. La protection API
compte à ce stade 12 tentatives réseau sortantes bloquées ; le worker reste à zéro.
