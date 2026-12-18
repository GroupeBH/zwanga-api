# Souscriptions Pro : concurrence et reprise des paiements

Correctif local du 15 décembre 2026, constat N13 de l'audit sécurité.
Pas de migration, nouvelle variable ni modification des tarifs ou des routes.

## Contrat

Une seule acquisition Pro peut être préparée à la fois pour un conducteur.
La transaction verrouille sa ligne `users`, comme le paiement en jetons et
l'activation. Elle recherche l'abonnement actif ou en attente, puis crée et lie
`subscriptions` et `payment_transactions` dans le même commit. Aucun appel
FlexPay/PawaPay n'a lieu sous ce verrou. Seul le demandeur ayant créé cette paire
appelle le prestataire ; les autres réutilisent les identifiants persistés,
même si le téléphone, le moyen de paiement ou le réplica change.

Un paiement incertain reste en attente. L'ancien délai
`SUBSCRIPTION_PENDING_PAYMENT_REUSE_MS` n'autorise plus à annuler l'achat et
relancer un débit : cette variable n'est plus lue et peut être retirée lors du
nettoyage ultérieur de la configuration. Le parcours générique de paiement
refuse désormais le motif `subscription_pro` pour éviter de contourner le claim.

Le retour d'initiation utilise le règlement existant, avec relecture sous verrou,
et ne sauvegarde plus une ancienne copie de l'abonnement. Un succès concurrent
n'est donc pas remplacé par `pending` ou `payment_failed`, ni prolongé sur rejeu.
Un refus définitif clôt l'achat via ce règlement avant qu'une nouvelle tentative
soit permise. Un refus de configuration FlexPay susceptible d'être suivi par
PawaPay n'est pas publié prématurément comme échec terminal de l'achat.

Les achats en jetons utilisent le même verrou utilisateur. Ils refusent aussi
un abonnement électronique en attente lorsque le paiement vient de réussir mais
que son activation n'est pas encore terminée, ou lorsque sa liaison manque.
Le prix, les récompenses et le traitement des essais gratuits restent inchangés.

## Dossiers anciens et interruption du processus

- Plusieurs abonnements en attente, liaison absente ou paiement électronique
  orphelin non terminal : pas d'annulation automatique et pas de nouveau débit.
  Une vérification support/financière est nécessaire.
- Interruption après commit mais avant l'appel au prestataire : la paire reste
  en attente. Un rejeu ne la renvoie pas automatiquement. Sans preuve externe,
  ce cas ne se distingue pas d'un appel envoyé dont la réponse a été perdue.
- FlexPay sans numéro de commande : **N5 reste ouvert**. Le présent correctif
  empêche de repayer sans preuve, mais n'ajoute pas de récupération du numéro.
- Les paiements déjà effectués en double ne sont pas remboursés ou réécrits
  automatiquement. Le correctif ne certifie pas leur rapprochement.

## Validation et livraison

`subscription-payment-claim.spec.ts` couvre les décisions sans base externe.
`subscription-purchase.postgres.spec.ts` crée un PostgreSQL jetable en boucle
locale, avec les colonnes/enums des entités réelles et les deux clés étrangères
de souscription. Aucun accès à `.env`, aucune base applicative, aucun paiement
réel : prestataires et effets portefeuille/parrainage sont simulés. Ces tests
ne valident pas les déclencheurs de toutes les migrations ni la livraison réelle
des callbacks.

Les scénarios SQL couvrent doubles clics/réplicas, concurrence jetons/électronique,
libération des verrous pendant HTTP, réponse perdue, ancien paiement, retour tardif,
refus définitif, basculement FlexPay/PawaPay, rollback et arrêt avant HTTP.
Ils utilisent `AUDIT_TEST_POSTGRES_BIN`, déjà exporté en CI. Exemple PowerShell :

```powershell
$env:AUDIT_TEST_POSTGRES_BIN = 'C:\Program Files\PostgreSQL\17\bin'
npm test -- --runInBand --runTestsByPath src/subscriptions/subscription-purchase.postgres.spec.ts
```

La garantie entre réplicas suppose que toutes les API exécutent ce correctif.
Les anciens binaires savent encore annuler un abonnement en préparation ; une
coexistence ancienne/nouvelle version n'est donc pas une validation de N13.
Planifier le remplacement des producteurs et du worker de rapprochement avant
de considérer la correction acquise en production, puis faire une recette
contrôlée. Aucune activation AWS n'a été réalisée dans ce lot.
