# États financiers de gestion

Référence : **FIN-2026-11-30** — implémentation locale du 30 novembre 2026.

## Périmètre

Le module backend `src/admin/financial-statements` alimente l'écran existant
**États financiers** de zwanga-admin. Auparavant, les deux routes attendues
étaient absentes. Les calculs utilisent maintenant les journaux et paiements
réellement enregistrés, sans jeu de données de démonstration dans l'application.

Il s'agit d'états **de gestion non certifiés**, pas de comptes annuels ni d'un
solde bancaire. Les frais externes non enregistrés et les marges commerciales
Pro non prises en charge sont explicitement signalés. Aucune opération ne
déplace de fonds, ne corrige un solde ou ne déclenche un paiement.

L'écran admin et ses styles ne sont pas modifiés. Les responsabilités sont
séparées : contrat/types, validation des périodes, catalogue des lignes, SQL,
lecture transactionnelle, assemblage, exports, contrôleur et module NestJS.

## API et accès

Routes, sous le préfixe global de l'API :

```text
GET /admin/finance/statements?from=2026-11-01&to=2026-11-30
GET /admin/finance/statements?from=2026-11-01&to=2026-11-30&compareFrom=2026-10-01&compareTo=2026-10-31
GET /admin/finance/statements/export?from=2026-11-01&to=2026-11-30&format=xls
GET /admin/finance/statements/export?from=2026-11-01&to=2026-11-30&format=pdf
```

- Session backend valide et rôle `admin` ou `super_admin` requis. Le rôle
  `marketer` n'a pas accès ; le changement de mot de passe obligatoire reste bloquant.
- Dates civiles valides `AAAA-MM-JJ`, depuis 1900 ; bornes ordonnées, sans date
  future, au maximum 366 jours inclus par période. La comparaison exige ses deux bornes.
- Dates inclusives de Kinshasa, UTC+1, converties en intervalle SQL à borne
  finale exclusive. La journée en cours est arrêtée à l'heure de génération.
- Limites déclarées via `SensitiveThrottle` : 10 lectures et 3 exports par minute,
  appliquées par le mécanisme global existant. Deux calculs simultanés maximum
  **par réplique**, en complément ; ce plafond n'est pas une limite distribuée.
- Réponses `Cache-Control: no-store`. Pas de noms, téléphones, jetons push ou
  payloads fournisseurs ; uniquement des agrégats. Journal d'export limité à
  l'acteur, la période et le format, sans montants ni contreparties.

Un refus de rôle renvoie 403, une requête invalide 400. Une saturation ou erreur
SQL renvoie 503 sans détail de requête, sans résultat partiel et sans modification
financière. Une période plus courte peut réduire le travail, mais les positions
de fin de période nécessitent toujours de lire l'historique concerné.

## États et sources

Le catalogue exact des libellés, définitions et regroupements est dans
`statement-catalogue.ts` ; les règles exécutées sont dans `statement.sql.ts`.

| Partie | Calcul / sources principales |
| --- | --- |
| Produits | Commissions des gains conducteurs non annulés ; commissions cash capturées ; pénalités cash constatées ; abonnements payés en argent ou jetons ; quote-part des frais de crédit effectivement remboursés |
| Charges | Subventions enregistrées sur les gains ; bonus de bienvenue, fidélité et abonnement ; parrainage net des reprises datées ; ajustements manuels créditeurs nets ; remises de remboursement anticipé |
| Résultat | Produits moins charges, hors coûts non enregistrés et sans transformer une réévaluation des jetons en produit |
| Encaissements | Paiements réussis à leur date `paidAt`, plus dépôts/remboursements déclarés Zwanga Services ; cash reçu directement par un conducteur exclu |
| Décaissements | Versements réussis conducteur/parrainage/portefeuille/admin ; remboursements PawaPay terminés ; financements déclarés Zwanga Services |
| Engagements | Journaux de jetons, gains conducteurs nets des retenues datées et versements réussis, parrainage, dépôts/avances Pro, fournisseurs |
| Créances | Crédits activés nets des écritures de remboursement, commissions cash restant dues, pénalités et avances Services ; retard de crédit présenté comme sous-ensemble, pas ajouté une seconde fois |
| Par activité | Huit segments stables : trajets, abonnements, jetons, parrainage, promotions, crédit matériel, Zwanga Pro, autres |

Les frais de crédit sont ventilés proportionnellement selon les montants du
contrat ; les écritures de reprise sont signées. Les retenues conducteur Pro
proviennent du journal Pro, celles du crédit matériel de ses écritures, pour ne
pas déduire deux fois la même retenue.

Pour une même réservation, plusieurs paiements `trip_booking` réussis sont
signalés ; seul le premier est retenu dans l'état. La déduplication porte sur
l'historique jusqu'à la borne finale, même si le premier paiement est antérieur
à la période sélectionnée. Ce traitement ne rembourse ni n'efface le doublon :
un rapprochement humain reste nécessaire.

Les comptes supprimés restent dans les historiques financiers. Leur exclusion
des statistiques d'utilisateurs actifs ne doit pas effacer les engagements ou
flux comptables.

## Unités et limites historiques

- Les états sont en **CDF**, arrondis au centime. Les crédits stockés en unités
  mineures sont divisés par 100. Les nombres de jetons restent affichés séparément.
- Les autres devises sont présentées séparément pour la période courante, sans
  taux de change implicite, remboursements compris.
- Pour les opérations de jetons concernées, une valeur figée disponible sur la
  réservation/récompense a priorité. À défaut, le barème historique 100, puis 25,
  puis 10 CDF est estimé à partir des premières observations dans les réservations
  et recharges. **Ces dates ne prouvent pas les dates effectives de bascule en
  production.** L'avertissement `TOKEN_VALUE_SCHEDULE_UNCONFIRMED` reste visible.
- Les soldes de jetons sont valorisés au tarif estimé de fin de période ; le
  parrainage utilise son unité comptable de 10 CDF. Aucune quantité n'est réécrite.
- Les dettes cash et retards de crédit non reconstituables historiquement sont
  disponibles seulement à la date courante. Une annulation sans historique daté
  suffisant peut aussi rendre une position historique indisponible.
- Une valeur indisponible vaut `null`, **jamais zéro**. Un total dépendant d'une
  telle valeur reste indisponible. Les sous-ensembles « dont » ne sont pas additionnés.
- Les gains annulés sont exclus du résultat selon leur état connu aujourd'hui,
  avec avertissement. Ce n'est donc pas un journal historique immuable des résultats.
- Un ajustement manuel net débiteur n'est pas présenté comme un produit ; il
  déclenche un contrôle. Les autres soldes nets négatifs ne sont pas masqués.

Autres contrôles : paiements en attente/anciens, versements en cours, recharge
réussie sans crédit de jetons, absence de date de paiement, origine de jetons
ancienne inconnue, écart journal/solde matérialisé, écritures Services déclaratives,
fournisseurs à rapprocher et coûts externes absents.

Avant d'utiliser ces états pour une décision financière, confirmer les dates
historiques de conversion et rapprocher une période connue avec les journaux et
preuves externes. Les avertissements font partie du résultat, pas d'une anomalie
d'affichage à cacher.

## Fiabilité et exports

Les deux périodes sont calculées dans **un instantané PostgreSQL REPEATABLE READ,
READ ONLY**, sans accès à un prestataire. Le fuseau SQL est UTC. Attente de verrou
limitée à 1 seconde, inactivité transactionnelle à 5 secondes et budget cumulé
des requêtes à 15 secondes après acquisition de la connexion. Ce dernier budget
ne borne pas à lui seul l'attente du pool ni la durée de génération de l'export.

Le calcul est abandonné intégralement en cas d'erreur. Le fichier ne contient
pas un état partiel. Aucune migration, nouvelle variable d'environnement,
dépendance, configuration Terraform ou tâche BullMQ n'est nécessaire.

Les exports reprennent le même service de calcul et ses contrôles :

- XLS : classeur XML SpreadsheetML à sept feuilles, cellules numériques pour
  les montants, texte échappé sans formule. Ce format n'est pas un fichier XLSX.
- PDF : sept rubriques réparties sur plusieurs pages, périodes, unités, méthode
  et pagination. Le nombre de pages dépend des contrôles présents.

Un export est un nouvel instantané à sa propre heure de génération : il peut
différer de l'écran si de nouvelles écritures sont intervenues entre les deux.

## Validation locale et reproduction

Le 30 novembre : **41 tests réussis, aucun ignoré**, sur deux suites. Ils couvrent
les calculs de chaque ligne, les unités, les bornes de dates, les doublons hors
période, les devises, les annulations historiques, la confidentialité, les rôles,
la reprise après un vrai verrou SQL et la stabilité face à un commit concurrent.

L'intégration utilise PostgreSQL jetable et Nest HTTP, ainsi que les véritables
composants et client API admin dans Chromium isolé : cinq onglets, changement de
comparaison et deux téléchargements, aucune exception JavaScript détectée. Le
contrôle des types du module/tests et la compilation de production ont également
été vérifiés. ESLint passe sur les 13 fichiers TypeScript concernés, sans erreur
ni avertissement. Le PDF de la fixture a été rendu et inspecté visuellement.

L'identité HTTP est injectée uniquement dans le banc isolé ; le garde de rôles
réel est testé. Ce test ne remplace pas une connexion complète au serveur Next.js
ni un rapprochement avec la production. Les tables des autres domaines sont une
fixture minimale ; les migrations Pro utilisées par la fixture sont réelles.

```powershell
# Depuis zwanga-backend, avec les dépendances installées et un Node compatible.
node test/financial-statements-browser/build.cjs
$env:FINANCIAL_TEST_BROWSER = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
try {
    node test/run-financial-statements.cjs 'C:\Program Files\PostgreSQL\17\bin'
} finally {
    Remove-Item Env:FINANCIAL_TEST_BROWSER -ErrorAction SilentlyContinue
}
node node_modules/typescript/bin/tsc -p tsconfig.build.json --noEmit --incremental false
```

Adapter les chemins aux exécutables installés. Sans `FINANCIAL_TEST_BROWSER`, le
cas navigateur est ignoré ; ne pas annoncer alors une validation d'interface.
Le runner n'hérite pas de `.env` et bloque les connexions distantes. Il ne doit
pas être remplacé par une connexion à la base applicative.

## Déploiement et retour arrière

1. Déployer le backend par la procédure habituelle, avec ses migrations existantes
   déjà appliquées ; ce module n'en ajoute aucune. Aucun déploiement effectué ici.
2. Vérifier les deux routes avec un administrateur, puis leur refus avec un rôle
   non autorisé. Vérifier `no-store`, les dates et les deux formats de fichier.
3. Rapprocher une période connue et examiner les contrôles avant toute utilisation
   comptable. Confirmer les dates historiques de conversion des jetons.
4. Surveiller temps de réponse et erreurs 503 avant d'élargir les périodes. Ce
   test fonctionnel n'est pas un dimensionnement pour 1 000 trajets simultanés.

Un retour à la version backend précédente retire les routes mais ne nécessite
pas de rollback de données : le module est entièrement en lecture seule.
