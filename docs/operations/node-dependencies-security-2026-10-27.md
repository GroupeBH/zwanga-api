# Node et dependances : securite - 27 octobre 2026

Perimetre : backend NestJS, execution Node, construction Docker et CI. Aucun deploiement ni migration.

## Mise a jour du 6 decembre 2026

Le rapport CI transmis signalait 44 vulnerabilites (20 moderees, 22 elevees,
2 critiques). Plusieurs substitutions historiques figeaient des versions devenues
vulnerables. Correctifs cibles dans `package.json` et `package-lock.json` :

- `engine.io` 6.6.13, `ws` 8.23.0 et `websocket-driver` 0.8.3 ;
- `glob` 14.0.6, `minimatch` 11.0.10, `cross-spawn` 7.1.1 et `terser` 5.51.3 ;
- `test-exclude` 8.0.0 pour retirer le dernier `glob` 7, sans lui imposer une
  API incompatible. Le plugin Istanbul conserve son API de selection des fichiers ;
- `websocket-extensions` 0.3.0, requis par le nouveau pilote WebSocket.

Firebase, Firebase Admin, NestJS, Socket.IO et le client Socket.IO gardent leurs
versions. Aucun `npm audit fix --force`, aucune exception d'audit et aucun
affaiblissement du seuil CI. Aucune variable d'environnement supplementaire.

Le premier nouvel audit a aussi revele GHSA-3924-r96c-gp9w : `minimatch` 11.0.8
restait affecte par un empoisonnement de cache. La version finale est 11.0.10 ;
un test reproduit le probleme et verifie l'isolation des appels.

Validation locale du verrouillage final :

- `npm audit --omit=dev --audit-level=high` : 0 vulnerabilite connue, code 0 ;
- `npm audit --include=dev --audit-level=high` : 0 vulnerabilite connue, code 0 ;
- 17 tests de dependances reussis sous Node 24.11.0 puis Node 24.22.1 : versions verrouillees,
  decouverte TypeORM, couverture Istanbul, sous-processus, source maps Terser,
  Socket.IO polling/WebSocket/upgrade avec accuses de reception et donnees
  binaires, transport WebSocket Firebase, HTTP Multer, gRPC, ADOT, Sharp,
  bcrypt et YAML Swagger ;
- Node 24.22.1 officiel telecharge dans `tmp/toolchains` et archive verifiee
  par SHA-256 ; Node global inchange ;
- 65 tests applicatifs reussis dans 6 suites ciblees : autorisations WebSocket,
  chat, tracking, prechauffage Firebase, credentials Firebase et envois bornes ;
- les 17 tests de dependances repassent le 7 decembre sous Node 24.22.1,
  avec instrumentation Babel/Istanbul effective, execution du code instrumente
  et exclusion des fichiers de test ;
- verification TypeScript de production reussie le 7 decembre :
  `tsc -p tsconfig.build.json --noEmit --incremental false` sous Node 24.22.1.

Les transports distants sont remplaces par des echanges locaux ou simules :
aucun SMS, push reel, paiement, migration ni appel AWS. L'installation locale
utilise `--ignore-scripts --include=dev --legacy-peer-deps` ; une installation
neuve `npm ci --legacy-peer-deps` et la suite complete restent a verifier en CI.
Les audits mesurent les avis connus a cette date, pas une absence absolue de faille.

Avis de reference :

- https://github.com/advisories/GHSA-c8pq-854x-25q2
- https://github.com/advisories/GHSA-37g9-w4hg-h9qr
- https://github.com/advisories/GHSA-pgmr-8h6h-x8vv
- https://github.com/advisories/GHSA-c6wh-w8c3-cv3g
- https://github.com/advisories/GHSA-3924-r96c-gp9w
- https://github.com/advisories/GHSA-w3gc-668g-rf8f
- https://github.com/advisories/GHSA-6jpm-p5cq-9q44

## Corrections appliquees

- Node 24.22.1 LTS fixe dans `.nvmrc`, `engines.node`, le Dockerfile et les workflows deploy/deploy-staging. Compose transmet maintenant `NODE_VERSION`, effectivement lu par le Dockerfile.
- Audit initial npm : 30 paquets affectes (16 eleves, 14 moderes), y compris dependances indirectes et outils de developpement.
- Multer 2.5.0, PM2 7.1.1 et mises a jour compatibles du lockfile, dont body-parser, follow-redirects, Zod, brace-expansion et fast-uri.
- Substitutions explicites : gRPC 1.14.6, js-yaml 5.4.1 pour Swagger, huit instrumentations OpenTelemetry aux premieres versions corrigees. Les autres substitutions historiques sont conservees.
- `npm run check:security` permet de relancer l audit npm, avec echec a partir du niveau eleve. Le controle n est pas impose au demarrage de l API.

## Comportements conserves

NestJS 11, TypeORM et les schemas de donnees sont conserves. Le registre ADOT utilise par ECS reste disponible. Les dependances Firebase ne sont pas retrogradees. Aucun secret ou fichier .env n est lu par ces controles.

## Verifications et limites

- Audit final npm, dependances de developpement comprises : **0 vulnerabilite connue signalee** le 27 octobre 2026 (contre 30 initialement).
- Compilation NestJS reussie sous Node 24.22.1.
- Cinq nouveaux tests d integration des dependances reussis : upload HTTP Multer et rejet des fichiers trop volumineux, aller-retour gRPC local, construction des instrumentations ADOT, traitement d image Sharp et mots de passe bcrypt, serialisation YAML de Swagger. Aucun fournisseur distant contacte.
- Ces tests sont exposes par `npm run test:dependencies` et integres aux deux workflows existants avant compilation/deploiement. Aucun workflow n a ete declenche.
- Suite Jest complete : 239 suites reussies, deux en echec et 29 ignorees ; 2849 tests reussis, quatre en echec et 494 ignores. Les suites d integration optionnelles n ont pas ete activees avec une base dediee.
- Trois echecs concernaient les tests HTTP OAuth (depassements de cinq secondes et assertion suivante). Le quatrieme executait une ancienne simulation de dispatch. Des tests de notifications/dispatch ont ete modifies parallelement, hors de ce correctif Node/dependances, et conserves.
- Apres reduction des taches simultanees, nouvelle execution isolee des quatre suites OAuth/dispatch/notifications/claims concernees ou modifiees : **71 tests reussis, aucun echec**, sans augmenter les delais. La suite complete n a pas ete executee une seconde fois.
Une premiere installation npm ci a rencontre un verrou Windows sur la DLL Sharp utilisee par un processus existant. Ce processus utilisateur n a pas ete arrete ; installation terminee avec `npm install --ignore-scripts --include=dev`, sans suppression globale des modules. Une installation entierement neuve reste a verifier en CI/Linux.
Le binaire de test Node 24.22.1 est temporaire et verifie par SHA-256. Le Node global et les serveurs deja demarres ne sont pas remplaces. Les alertes npm ne constituent ni un test d intrusion ni un audit des images systeme et bibliotheques natives.

## Sources

- https://nodejs.org/en/blog/release/v24.22.1
- https://github.com/open-telemetry/opentelemetry-js-contrib/security/advisories/GHSA-qqmp-wf37-98f9
