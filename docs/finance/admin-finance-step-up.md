# Opérations financières sensibles — correctifs locaux du 14 décembre 2026

Statut : préparation locale, aucun déploiement, aucun SMS ni paiement réel.

## Autorisation et contrat OTP

Les lectures admin restent accessibles comme auparavant. Les mutations ci-dessous
exigent un super-admin actif, sans changement de mot de passe en attente, et un
OTP à usage unique lié à l'identité de l'opérateur et aux paramètres exacts.

| Mutation POST (préfixe `/api/v1`) | `action` pour `/admin/finance/otp` | `targetId` |
| --- | --- | --- |
| `/admin/wallets/:userId/adjustments` | `wallet_adjustment` | utilisateur cible |
| `/partners/admin/field/performance/bonus` | `field_performance_bonus` | absent (utilisateur dans `payload.userId`) |
| `/admin/driver-payouts/:id/resolve-not-paid` | `driver_payout_resolve` | retrait |
| `/admin/driver-payouts/:id/close-late-success` | `driver_payout_close` | retrait |

1. Finaliser le formulaire, puis envoyer `action`, `targetId` si nécessaire et
   `payload` (le corps exact de la mutation, sans OTP) à `POST /admin/finance/otp`.
2. Demander le code au super-admin, puis appeler la mutation avec ce même corps
   augmenté de `otpCode`. Ne jamais stocker ni journaliser ce code.
3. Si une cible, un montant, une période, un motif ou une preuve change, demander
   un nouveau code. Un code utilisé, expiré ou destiné à une autre opération ne
   permet pas l'exécution. Les clés d'idempotence métier restent inchangées.

Le guard retire `otpCode` avant le service métier. Le calcul d'empreinte est
séparé dans `src/otp/finance-intent.ts`, et le catalogue des actions dans
`finance-actions.ts`. Les trois actions OTP historiques restent compatibles.

Les erreurs `FINANCE_OTP_REQUIRED` et `FINANCE_OTP_INVALID` restent des 403.
Une ancienne interface sans ce parcours ne pourra plus exécuter ces mutations :
adapter `zwanga-admin` avant leur remise en service, sans retirer les contrôles
backend. L'adaptation locale de `zwanga-admin` a été ajoutée le 15 décembre
2026 (voir ci-dessous) ; cela ne signifie pas que l'admin de production est à jour.

## Interface admin — complément local du 15 décembre 2026

- Parcours OTP ajouté aux deux entrées d'ajustement des jetons (fiche utilisateur
  et rubrique Jetons), au bonus mensuel terrain, à la libération des fonds d'un
  retrait conducteur et à la clôture d'un succès tardif.
- Le super-admin finalise les paramètres, demande explicitement son code SMS,
  puis confirme. Aucun envoi de code au montage du formulaire. Modifier la cible,
  l'action, le montant, la période, le motif ou la preuve invalide le code saisi.
- Le dossier de retrait distingue explicitement relance et libération : un code
  destiné à l'une ne permet pas l'autre. La relecture canonique avant mutation
  et les attestations de rapprochement restent obligatoires. Un admin simple
  peut encore demander la vérification du prestataire, sans libérer les fonds.
- Le bonus affiche le plafond de 5 000 jetons = 50 000 FC. Les contrôles serveur
  restent l'autorité ; aucune nouvelle variable d'environnement.
- Les ajustements dont la réponse réseau est perdue gardent la même clé
  d'idempotence dans le stockage de session des deux formulaires. Un refus OTP
  ne l'efface pas : il ne prouve pas l'échec de la précédente opération.
  Seul le contenu métier est conservé, jamais le code. Les actions Redux DevTools
  masquent aussi l'OTP et les métadonnées de transport.
- Aucun fichier CSS modifié ; composants et classes existants réutilisés.

Validation locale : **349 tests admin réussis**, dont **76 tests financiers
ciblés**, avec requêtes et prestataires simulés ; TypeScript admin réussi
(`tsc --noEmit --incremental false`, Node 24.22.1). Pas de parcours navigateur
authentifié, de build Next production, de SMS réel ni de déploiement validés ici.
Les tests backend/PostgreSQL du lot précédent ne sont pas comptés comme une
nouvelle exécution dans ce complément.

Avant remise en service, livrer la version compatible de l'admin et du backend,
en conservant les gardes même si un ancien écran répond 403. Pour le backend,
respecter d'abord l'injection de `TRUSTED_PROXY_CIDRS` décrite dans
`infra-aws/docs/CHANGELOG.md` (INFRA-2026-12-14-001). Faire ensuite une recette
contrôlée avec un super-admin autorisé et son propre numéro, puis vérifier
l'écriture d'audit et l'unicité du mouvement ; cette recette reste à effectuer.

## Bonus mensuel

Décision utilisateur : plafond de **50 000 FC**, pas 50 000 jetons.
La constante commune `TOKEN_VALUE_CDF = 10` donne **5 000 jetons** au maximum.
Le plafond est dérivé de cette constante, contrôlé dans le DTO, le service
d'attribution et l'entrée de crédit du grand livre. Aucun historique n'est
recalculé, et aucune nouvelle variable d'environnement n'est introduite.

L'unicité par mois, le contrôle du gagnant et la transaction crédit/journal sont
conservés. Le classement n'est pas encore figé automatiquement à la clôture du
mois : cette partie de N2 reste ouverte.

## Limites de ce lot

- N11 : droits super-admin et OTP ajoutés ; idempotence et bornes existantes conservées.
- N12 : droits et OTP ajoutés, opérateur relu en base avant et dans la transaction.
  La preuve de non-paiement hors ligne et le comportement de rapprochement
  existants ne sont pas remplacés par une attestation vérifiée du prestataire :
  ce volet reste ouvert, il ne faut pas déclarer N12 totalement résolu.
- Aucun second approbateur n'est ajouté par ce lot.
- N22 : mot de passe admin et révocation des deux jetons dans une écriture
  conditionnelle unique. Reconnexion nécessaire ; les sessions WebSocket sont
  réévaluées par leur contrôle existant, pas instantanément par ce correctif.
- A4/N10 : OAuth interdit pour les rôles back-office, avant liaison et émission.
  La preuve du numéro à l'inscription, le détachement OAuth après reset du PIN
  et la liaison par email restent des sujets distincts non clos ici.

Les suites et limites de validation sont consignées dans le suivi de
`docs/operations/audit-2026-12-14-securite-fiabilite-robustesse.md`.
