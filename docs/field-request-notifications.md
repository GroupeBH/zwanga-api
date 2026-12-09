# Demandes des agents et alertes admin

## Utilisation

- Menu admin **Demandes des agents** (`/demandes-agents`) : réclamations de filleuls et corrections de carte de toutes les équipes, filtres de statut/type, pagination et historique des décisions.
- L’acceptation rattache le compte via la politique de parrainage existante. Une attribution existante n’est jamais remplacée ; chaque refus ou acceptation conserve sa réponse, son auteur et sa date.
- La création enregistre, dans la même transaction, une notification pour chaque admin/super admin actif. La décision enregistre une notification pour l’agent. Un double envoi ou une décision répétée ne crée pas de doublon.
- La cloche ouvre la demande concernée, y compris après traitement. Les demandes déjà présentes en base sont visibles sans migration de données ni envoi rétroactif de push.
- Dans la cloche, **Activer les alertes navigateur** demande l’autorisation du navigateur. Après activation, le service worker peut afficher l’alerte avec l’onglet fermé. La déconnexion désabonne ce navigateur ; fermer l’onglet ne désabonne pas.

## Configuration et mise en service

1. Installer les dépendances du backend (`npm ci`) puis compiler.
2. Appliquer la migration `AdminWebPush1780000163000` via la procédure normale de migration. Elle crée les abonnements et livraisons durables, sans modifier les demandes existantes.
3. Configurer dans le backend, de manière stable sur toutes les répliques :
   - `ADMIN_WEB_PUSH_PUBLIC_KEY` : clé publique VAPID.
   - `ADMIN_WEB_PUSH_PRIVATE_KEY` : clé privée VAPID, uniquement côté serveur.
   - `ADMIN_WEB_PUSH_SUBJECT` : contact HTTPS ou `mailto:` du service.
   Générer la paire une seule fois avec `web-push.generateVAPIDKeys()` et conserver la clé privée dans le gestionnaire de secrets. Une rotation nécessite le réabonnement des navigateurs.
4. Redémarrer l’API et publier l’admin avec `public/admin-web-push-sw.js`, servi à la racine, sans cache persistant. HTTPS est requis hors localhost. Aucun contenu authentifié n’est mis en cache par ce worker.
5. Chaque admin doit activer les alertes sur son navigateur. Sur iOS, l’application web doit être ajoutée à l’écran d’accueil. Les réglages du système/navigateur peuvent suspendre les alertes.

La clé publique est obtenue par `GET /admin/web-push` ; abonnements via POST et désabonnement via DELETE. Ces routes sont réservées aux admins. La clé privée n’est jamais renvoyée au navigateur.

## Reprendre une migration dont les tables existent déjà

L'erreur PostgreSQL `42P07` sur `admin_web_push_subscriptions` peut apparaître si
les tables ont été créées sans que `AdminWebPush1780000163000` soit enregistrée
dans `typeorm_migrations`. Le nom de la dernière migration exécutée ne prouve pas
que toutes les migrations antérieures sont présentes.

La migration vérifie désormais les colonnes, valeurs par défaut, contraintes et
index existants avant de les reprendre. Elle crée seulement les tables et index
manquants et conserve les abonnements, clés et états de livraison. TypeORM
enregistre sa réussite dans sa transaction habituelle, après validation du schéma.
Une structure incompatible provoque `ADMIN_WEB_PUSH_SCHEMA_MISMATCH` sans
réparation automatique ni affichage des valeurs de configuration.

Après récupération du correctif, vérifier la cible de connexion et sauvegarder
la base selon la procédure habituelle, puis lancer :

```powershell
npm run migration:run
```

Ce script compile puis exécute **toutes** les migrations en attente. La connexion
vient de `ENV_FILE` (sinon `.env`), avec priorité à `MIGRATION_DATABASE_URL` sur
`DATABASE_URL`. Le suffixe `:prod` du sous-script désigne les fichiers compilés,
pas la cible de la base. Ne pas utiliser `--fake`, supprimer les tables ou modifier
manuellement l'historique pour contourner ce contrôle. Le `down` supprime toujours
les tables et leurs données : ce n'est pas une procédure de réparation.

Les attentes de verrou sont limitées à 5 secondes et chaque requête à 30 secondes.
En cas de délai dépassé, examiner la contention ou prévoir la création des index
dans une fenêtre adaptée avant de relancer ; ne pas désactiver le garde-fou.

## Livraison

L’API vérifie la file toutes les dix secondes. La livraison Web Push est indépendante du token FCM mobile et de son état. Réservation SQL avec bail, reprise après redémarrage, jusqu’à six tentatives avec attente croissante. Les endpoints expirés (404/410) sont retirés. Les demandes traitées/lues et les comptes ayant perdu leurs droits ne déclenchent plus de livraison en attente. Les alertes expirent après 24 heures ; le fournisseur conserve le push au maximum 15 minutes. La notification dans la plateforme reste consultable.

Une interruption entre l’acceptation par le fournisseur et l’écriture SQL peut entraîner une répétition ; un tag stable par demande remplace la notification déjà affichée par le navigateur. Les abonnements sont limités aux fournisseurs HTTPS de Chrome, Firefox, Edge et Safari et ne remplacent pas le token mobile du compte.

## Vérification locale

- `AUDIT_TEST_POSTGRES_BIN` puis Jest `src/database/admin-web-push-migration.postgres.spec.ts` : base vierge, reprise sans historique, préservation des données, index manquants, refus de schémas incompatibles, atomicité et appels concurrents, sur PostgreSQL jetable uniquement.
- `AUDIT_TEST_POSTGRES_BIN` puis Jest `src/partners/field-requests.postgres.spec.ts` : HTTP réel et PostgreSQL jetable ; fournisseur push simulé, aucun message externe envoyé.
- Admin : `node --test tests/adminPushWorker.test.cjs`, TypeScript et parcours Chromium avec API simulée.
- L’envoi au fournisseur et la réception sur un navigateur réel abonné doivent être vérifiés après activation. Les tests simulés ne certifient pas une livraison externe.

Références : [Web Push](https://github.com/web-push-libs/web-push), [autorisation et abonnement navigateur](https://developer.mozilla.org/en-US/docs/Web/API/PushManager/subscribe).
