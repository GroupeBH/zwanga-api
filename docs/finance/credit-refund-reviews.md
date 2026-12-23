# Zwanga Pro — revue financière des retours et refus

## Périmètre livré localement

Le module `src/financing/refunds` transforme le booléen `financialReviewRequired`
en dossier durable. Une transition de livraison vers `returned` ou `rejected`
crée le dossier dans la **même transaction** que le retour/refus. Si l'écriture
de revue ou d'outbox échoue, la transition échoue aussi. `processing` ne crée
pas de dossier. Une contrainte unique sur le crédit évite les doublons.

Ce lot ne réalise **aucun remboursement, effacement de dette, virement externe
ou reprise automatique du recouvrement**, même après double validation.
L'exécution financière compensatoire doit être développée séparément. Il serait
incorrect de considérer N39 et tous les retours financiers comme entièrement clos.

## Circuit et garanties

1. Le fournisseur/opérateur habilité déclare le retour ou le refus. Le dossier
   `open` et les notifications de revue sont enregistrés avec la transition.
2. Un responsable global `manager` ou `accountant` (ou super-admin) propose
   `refundMinor` et `debtReliefMinor`, en **centimes CDF**, avec une justification
   utile de 10 à 1000 caractères et la révision qu'il a consultée. Zéro est
   explicite ; un montant n'est jamais déduit de l'absence d'un champ.
3. Un second responsable approuve ou rejette cette proposition précise.
   Il doit être distinct du proposant, de l'auteur du retour/ouverture et du
   bénéficiaire. Le bénéficiaire ne peut pas proposer pour son propre crédit.
   Un rejet remet le dossier à `open` ; une approbation le place à
   `approved_pending_execution`. Aucun de ces états ne libère la suspension.
4. Une nouvelle proposition peut remplacer uniquement une proposition non
   approuvée (`open` ou `proposed`). Elle exige la dernière révision et nécessite
   une nouvelle approbation. Une décision `approved_pending_execution` est figée :
   le backend refuse toute nouvelle proposition, y compris après changement des
   soldes. Sa réouverture nécessitera un parcours explicite et audité, non livré
   ici. Les anciennes propositions et décisions restent immuables et consultables.

Les habilitations sont relues en base avant les mutations, y compris leurs
rejeux idempotents, puis après l'attente des verrous. Le proposant doit encore
être habilité lors de l'approbation. Un rôle déclaré par le client ne suffit
pas ; les droits fournisseur/financeur d'une organisation ne donnent pas accès
à cette file globale. L'auditeur peut lire, pas décider.

Le montant proposé à restituer est borné par les versements provenant du
conducteur dans le journal (`wallet_clearing` / `driver_payable`), nets des
contre-écritures. Les subventions de commission et remises commerciales ne
gonflent pas ce plafond. **Ce plafond n'est pas une autorisation de convertir
des jetons promotionnels en argent retirable** : le moyen de restitution et la
provenance détaillée des fonds doivent être contrôlés au futur stade d'exécution.
La réduction de dette est bornée par le restant dû. Toute modification du solde,
de l'échéancier, du statut ou du nombre d'écritures après la proposition impose
une nouvelle proposition ; une correction revenant au même solde est détectée.

Le dossier approuvé reste dans la file et expose `financialExecution: false`.
Si les données changent ensuite, le détail indique `proposalStale: true`.
Un futur exécuteur devra relire le dossier et les écritures sous verrou : ni une
ancienne réponse HTTP, ni un ancien résultat idempotent ne constituent un ordre.

## Routes backend

Préfixe `/api/v1/zwanga-pro`, authentification obligatoire, débit limité.
Pagination : `limit` de 1 à 100 (25 par défaut), `after` UUID renvoyé dans
`nextCursor`. Tri stable par identifiant, **pas par ancienneté**.

| Méthode et chemin | Usage |
| --- | --- |
| `GET admin/refund-reviews` | File des dossiers, approbations non exécutées incluses |
| `GET admin/refund-reviews/:id` | Dossier, proposition courante, décision et situation financière |
| `GET admin/refund-reviews/:id/proposals` | Historique paginé des propositions et décisions |
| `POST admin/refund-reviews/:id/proposals` | `mutationId`, `expectedRevision`, `reason`, `refundMinor`, `debtReliefMinor` |
| `POST admin/refund-reviews/:id/decisions` | `mutationId`, `expectedRevision`, `proposalId`, `decision: approve/reject`, `reason` |
| `GET admin/refund-review-backlog` | Contrats retournés/refusés sans dossier |
| `POST admin/contracts/:id/refund-review` | Ouverture contrôlée d'un ancien cas avec `mutationId` et `reason` |

La réponse de `PATCH admin/contracts/:id/execution` ajoute `financialReviewId`,
sans supprimer les champs existants. Un montant ou une révision invalide n'est
pas corrigé silencieusement. Une révision obsolète renvoie 409 : relire le dossier,
ne pas réessayer automatiquement une nouvelle décision.

## Interface admin (raccordement local du 15 décembre)

`zwanga-admin` expose **Gestion du crédit → Retours et revue financière**,
sur `/zwanga-pro/refund-reviews`. La cloche de notifications ouvre le dossier
correspondant quand `data.type` vaut `zwanga_pro_refund_review` et que `reviewId`
est un UUID. Un identifiant invalide mène à la file, jamais à une URL externe.
Ce raccordement vise la cloche de l'admin ; aucune nouvelle livraison Web Push
hors navigateur n'est revendiquée.

- Dossiers ouverts/proposés/approuvés non exécutés ; anciens retours/refus sans
  dossier ; détail et historique paginés indépendamment, 25 éléments par page.
- Montants saisis en FC, convertis exactement en centimes CDF sans arrondi flottant.
  Zéro doit être saisi explicitement, au pas minimal de 0,10 FC. Le backend
  conserve le contrôle final des plafonds et de la situation financière.
- `admin/access` ajoute `refundRead` / `refundWrite` (habilitations persistées).
  Le détail ajoute `permissions.canPropose/canReject/canApprove` ; une habilitation
  absente, un rôle retiré ou une réponse ancienne ne constitue pas une autorisation.
  Les mutations continuent de recontrôler sous verrou. Un proposant désactivé
  ou une situation modifiée bloque aussi le bouton d'approbation.
- Confirmation explicite, verrou local contre le double clic, révision et
  proposition figées ; pas de relance automatique après 409. Un résultat ambigu
  garde le même contenu et la même clé d'idempotence **en mémoire seulement**.
  « Vérifier le même envoi » rejoue cette opération ; actualiser permet de relire
  l'état serveur. Aucun motif ou dossier financier ajouté au stockage navigateur.
- Une erreur de lecture cache les données anciennes. Les formulaires sont
  désactivés pendant l'actualisation. Les nouveaux composants réutilisent les
  styles existants ; aucun fichier CSS modifié dans ce lot.

Recette locale à effectuer avec des comptes distincts habilités :

1. Ouvrir la file avec un auditeur : consultation seule, pas de proposition.
2. Proposer avec un gestionnaire/comptable ; vérifier les plafonds et le récapitulatif FC.
3. Essayer l'approbation avec le même compte : refus ; décider avec le second responsable.
4. Vérifier « Approuvé — non exécuté » et les soldes inchangés, puis l'historique.
5. Recharger une proposition devenue obsolète : nouvelle proposition requise.
6. Simuler une réponse perdue, un double clic et un retrait d'habilitation.
7. Paginer la file, l'historique et les anciens cas, puis ouvrir un ancien dossier.
8. Tester le lien de la cloche avec un destinataire autorisé.

Les tests de composants utilisent des réponses et interactions simulées ; les
contrôles HTTP/PostgreSQL backend utilisent un cluster jetable. Cette liste n'est
pas une preuve de recette visuelle avec une session administrateur réelle.

## Notifications et concurrence

Les alertes sont des lignes d'outbox dédupliquées destinées aux responsables
financiers globaux actifs ; ni un fournisseur ni le conducteur ne reçoit le
contenu de la revue via cette alerte. La notification habituelle du dossier au
conducteur reste présente. Aucun appel push, S3, Redis ou paiement n'est fait
sous les verrous. L'absence de destinataire actif ne supprime pas la revue.
La livraison réelle des alertes et leur navigation dans les clients ne sont pas
validées par les tests SQL.

Retour, revue et recouvrement respectent l'ordre conducteur → verrou de crédit
→ contrat → dossier. Le worker relit également l'état du contrat après son
verrouillage ; une sélection faite avant un retour ne permet plus un nouveau
prélèvement. Un prélèvement déjà validé avant le retour reste enregistré et doit
être pris en compte par l'arbitrage, sans annulation comptable automatique.

## Migration et mise en service à préparer

- Migration additive `1780000168000-CreditRefundReviews`, après les migrations
  existantes ; délais de verrou 5 s et de requête 30 s. Tables, contraintes,
  historique immuable, garde SQL du second approbateur et index du backlog.
- À appliquer **avant** le nouveau backend. Elle n'a été appliquée ici qu'à des
  bases PostgreSQL jetables. Aucun changement de production ni variable ajouté.
- Aucune reprise de masse pendant la migration : après déploiement, examiner
  le backlog paginé puis ouvrir chaque dossier autorisé. Les retours traités par
  une ancienne API pendant un déploiement progressif apparaîtront aussi ici.
- Déployer l'admin raccordé après le backend ; sans les nouveaux indicateurs
  d'accès, l'interface reste fermée. Vérifier visuellement le compte destinataire,
  la restitution des montants en FC et les refus 403/409.
- Développer ensuite l'exécution compensatoire idempotente avec revalidation,
  preuve, rapprochement et contrôles financiers renforcés. Les règlements
  fournisseurs externes restent dans le futur module `partner-settlements`.
  Ne pas simuler une exécution en modifiant manuellement les soldes ou les états.

## Vérification

Tests dédiés : `credit-refund-review.policy.spec.ts` et
`credit-refund-reviews.postgres.spec.ts`. La suite PostgreSQL utilise
`PRO_CREDIT_TEST_POSTGRES_BIN` avec un cluster local jetable, sans `.env` applicatif.
Les suites `pro-credit.postgres.spec.ts` et `credit-collections.postgres.spec.ts`
vérifient les parcours existants. Les compteurs exécutés et les réserves sont
consignés dans le [suivi d'audit](../operations/audit-2026-12-15-reserves-paiements-courses-credit.md).
