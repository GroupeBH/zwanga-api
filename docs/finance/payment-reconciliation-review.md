# Revue des rapprochements de paiements — N5/N17

État au 15 décembre 2026 : backend, interface admin et alerte Terraform préparés
et testés **localement**. Aucun déploiement, migration de la base habituelle,
paiement réel ou envoi d'alerte effectué dans ce lot.

## Où intervenir

Dans `zwanga-admin`, ouvrir **Paiements → Paiements à revoir**, avec un compte
**super-admin actif**. L'autorisation est aussi contrôlée côté backend. Les
admins simples n'obtiennent pas ce privilège. Les dossiers sont paginés par 25,
sans total supposé ; une dernière page peut être vide après résolution.

Chaque ligne présente la référence marchande, le montant/devise, le prestataire,
l'objet, le statut financier, le motif et le nombre de tentatives. Aucun téléphone
ni payload brut du prestataire n'est nécessaire à cette liste. La saisie d'un
numéro de commande n'est ni un bouton « marquer payé » ni une preuve de paiement.

1. Actualiser puis **Examiner** le dossier ; rapprocher sa référence et son montant
   des éléments disponibles auprès du prestataire. Ne pas demander au client un
   nouveau paiement pour compenser une réponse d'initiation perdue.
2. Pour un **dépôt FlexPay sans commande**, saisir le numéro fourni par le
   prestataire, puis **Vérifier chez le prestataire**. Le backend exige une réponse
   authentifiée contenant référence marchande exacte, commande, montant et devise.
   Une preuve incomplète ou incompatible est refusée, sans crédit forcé.
3. Pour une commande déjà liée ou un autre prestataire, le même bouton vérifie
   seulement la transaction existante. Impossible de remplacer une commande ou
   de réémettre un retrait par cet écran. Utiliser le parcours de retrait dédié
   si une réémission a été expressément décidée et autorisée.
4. **Remettre en file de vérification** reprend les contrôles automatiques sur
   la révision consultée. Le serveur refuse une révision périmée ou un bail actif
   (`409`) et audite l'acteur. Cela ne signifie jamais « paiement réussi ».
5. Après timeout, conflit ou autre erreur : actualiser, examiner le nouvel état
   et décider explicitement d'une suite. Aucun rejeu automatique dans ce panneau.

Seul `completed=true` **et** `status=succeeded` est présenté comme un paiement
confirmé. Un résultat HTTP 200, un statut pending ou un résultat terminal échoué
ne l'est pas. Le plafond de 12 tentatives est par révision ; répéter des reprises
manuelles sans nouvel élément annulerait son bénéfice opérationnel.

## Alerte opérateur préparée

`infra-aws/payment-reconciliation-monitoring.tf` transforme le marqueur
`PAYMENT_REVIEW_REQUIRED` des **journaux API** en métrique `PaymentReviewRequired`,
dans le namespace `${project_name}/${environment}/Payments`. Le cron financier
reste actuellement dans l'API, pas dans le worker BullMQ.

- Un événement sur une minute suffit à mettre l'alarme
  `${name_prefix}-payment-review-required` en ALARM et notifier le topic SNS
  chiffré existant `${name_prefix}-alerts`. Pas d'action financière automatique.
- Pas de dimension par client/paiement, pas de téléphone, pas de nouvelle variable
  SSM, permission IAM ou service applicatif. Une métrique et une alarme CloudWatch
  seront facturables après application ; aucun coût n'a été engagé ici.
- **C'est un signal de nouveaux événements, pas une jauge du stock non résolu.**
  Pas d'email de retour à OK : l'absence de nouveau log n'implique aucune résolution.
  Pendant un état ALARM continu, SNS ne constitue pas une notification par dossier.
- Les filtres ne retraitent pas l'historique et peuvent produire des doublons.
  Sans logs, aucun point n'est émis ; `notBreaching` évite une alarme financière
  artificielle mais ne surveille pas la disponibilité du scheduler. Ces propriétés
  sont documentées par [AWS](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/MonitoringLogData.html).
- Un arrêt entre l'écriture SQL et le journal peut faire manquer le signal. La
  **liste admin et le journal SQL restent la référence durable**. Examiner la file
  à l'ouverture du service et régulièrement pendant l'exploitation, même sans email.

## Ordre de livraison, à faire après autorisation

1. Valider les autres réserves de la livraison, la sauvegarde et la procédure de
   migration ; appliquer `PaymentReconciliationReview1780000167000` **avant** la
   nouvelle API. Ne pas effacer son journal en cas de retour arrière.
2. Préparer un plan Terraform avec les paramètres opérateur habituels ; vérifier
   les changements attendus (filtre + alarme), les autres changements éventuels
   et le coût. Ne pas appliquer un ancien plan pour ce lot.
3. Après approbation, appliquer l'alerte avant de déployer la nouvelle API afin
   de capter ses premiers événements. Vérifier l'abonnement SNS confirmé et la
   chaîne CloudWatch → SNS → destinataire ; aucun de ces contrôles réels n'a été
   exécuté dans ce lot.
4. Déployer l'API puis l'admin compatibles. Vérifier la migration et les routes
   authentifiées, la présence de l'onglet pour le super-admin et le refus des
   autres rôles. Examiner **toutes** les pages de la file existante : pas de reprise
   en masse, pas de faux événement financier créé pour tester la supervision.
5. Confirmer le contrat FlexPay avec une preuve expurgée provenant d'une vraie
   vérification. Une réponse ne contenant que la commande dans `reference` ne
   suffit pas à récupérer une commande inconnue. Ne jamais assouplir le contrôle.

Retour arrière : retirer l'interface ou revenir à une image compatible en gardant
le schéma additif et l'audit. La suppression de l'alarme supprimerait la supervision,
pas les dossiers ; elle doit être approuvée via un nouveau plan. Aucun `down`
destructif ni réémission d'argent comme procédure de retour arrière.

## Validation locale du raccordement admin / alerte

- 108 tests admin ciblés réussis (dont 13 nouveaux) : API, pagination, rôles,
  confirmation annulée, double clic, révision périmée, perte d'accès, démontage,
  erreurs réseau et non-divulgation des réponses prestataire ; parcours financiers
  existants et OTP réexercés sans envoi réel.
- TypeScript admin sans émission réussi. Aucun fichier CSS modifié.
- 5 contrôles de politique infrastructure réussis, dont 3 nouveaux sur l'alerte.
- 66 tests backend unitaires/HTTP réexécutés sur les trois suites de revue,
  rapprochement et preuve FlexPay : réussis, prestataire simulé.
- `terraform validate -no-color` et `fmt -check` sur le nouveau fichier réussis
  dans WSL, sans plan ni apply. Contrôle documentaire `HEAD WORKTREE` réussi après
  retrait des CRLF du flux du script uniquement (pas de fichier modifié). Les
  `git diff --check` backend/admin passent également.
- Tests de handlers React et d'API simulées : **pas** une recette visuelle navigateur,
  pas un test de livraison SNS, pas une certification du format FlexPay réel.

Les preuves backend/SQL du lot précédent sont dans le
[suivi de l'audit](../operations/audit-2026-12-15-reserves-paiements-courses-credit.md).
