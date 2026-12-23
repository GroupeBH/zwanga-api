# Protection des connexions par PIN et mot de passe

Correctifs locaux des 15 et 17 décembre 2026, constats A1, N51/N52/N60/N64.
Aucun déploiement implicite.

## Politique et contrat HTTP

`POST /auth/login` et `POST /auth/admin/login` partagent une seule identité :
le numéro canonique, validé comme chaîne avant toute conversion. Les variantes
nationales, internationales et avec espaces ne donnent pas de compteurs séparés.

Les quotas par IP et route, puis 20 tentatives par 15 minutes pour le même
numéro, toutes IP et routes de connexion confondues, restent actifs. Ce quota
court compte aussi les refus de la protection progressive, sans prolonger sa
fenêtre. Le quota brut de 60 requêtes par 24 heures est supprimé : un afflux
de requêtes bloquées ne doit pas verrouiller un compte pour une journée.
Un succès ne purge pas le quota court ; une récupération du PIN prouvée le fait.

La nouvelle couche compte les vérifications refusées avec un statut 401 : compte
inconnu, credential incorrect, compte non admissible sur cette route. Les quatre
premières conservent leur réponse 401. Les délais suivants sont :

| Échec consécutif | Délai avant un nouvel essai |
| --- | --- |
| 5 | 30 secondes |
| 6 | 60 secondes |
| 7 | 120 secondes |
| 8 | 240 secondes |
| 9 | 480 secondes |
| 10 et suivants | 900 secondes |

Le cinquième échec et les suivants concernés renvoient 429
`LOGIN_TEMPORARILY_LIMITED`, un message français, `retryAfterSeconds` dans le
JSON et `Retry-After` en secondes. Pendant un délai, aucune vérification SQL ou
bcrypt n'est lancée ; ces refus n'incrémentent pas le compteur d'échecs et ne
prolongent pas son expiration ni celle du délai.

Une seule vérification est admise à la fois par numéro, tous réplicas et deux
routes confondus. Une tentative concurrente reçoit 429 avec une seconde avant
réessai (ou moins d'une seconde arrondie). Le verrou Redis expire après deux
minutes si le processus disparaît. Il n'y a ni sommeil serveur, ni transaction
SQL gardée ouverte pendant l'attente, ni verrou commun à tous les comptes.

Une vérification réussie remet seulement le compteur progressif à zéro. Après
24 heures sans nouvel échec réellement vérifié, ce compteur expire également.
Une erreur SQL, une panne technique ou une erreur de validation ne comptent pas
comme un mauvais PIN. Aucun statut utilisateur n'est modifié pour le limiter.

## Changement du mot de passe administrateur (N64)

`POST /auth/admin/password/change` partage le compteur progressif et le bail
de vérification des deux routes de connexion. Le numéro vient du compte
authentifié relu en base, jamais du corps de la requête. Alterner connexion
et changement de mot de passe, ou changer de réplica/IP, ne donne donc pas un
nouveau budget d'essais. Le quota HTTP existant de 5 appels/minute reste actif.

Pour les anciens comptes back-office sans numéro, les trois clés utilisent
`auth:admin-password:v1:{sha256(id-compte)}:*`. L'identifiant provient également
de la base. Le mot de passe actuel n'est comparé qu'après acquisition du bail ;
un délai, une panne Redis ou un bail perdu interdit l'écriture. La lecture
du compte authentifié précède ce contrôle, contrairement aux routes publiques
de connexion. Aucun verrou SQL n'est maintenu pendant bcrypt/Redis.

Après vérification, l'écriture compare encore le hash, le rôle, le statut,
l'activité **et le numéro**, puis change le mot de passe et révoque les deux
jetons ensemble. Un reset, une démotion ou un changement de numéro concurrent
ne peut pas être écrasé. Le parcours « PIN oublié » n'est pas ouvert aux admins ;
leur récupération reste un parcours back-office distinct.

## Récupération et limites

Le parcours « PIN oublié » reste accessible avec **ses propres** budgets OTP et
quotas HTTP, même si la connexion est limitée. Après vérification de la preuve
OTP, de son non-rejeu et de l'éligibilité du compte sous verrou, la confirmation
efface les échecs progressifs, le délai et le bail de connexion de ce numéro,
ainsi que son quota court et l'ancien quota journalier (compatibilité durant
un déploiement progressif). Elle n'efface aucun quota IP, aucune autre identité,
aucune preuve OTP, ni aucun état financier. Une simple demande de code ou une
preuve invalide/rejouée ne débloque rien. Les comptes suspendus/back-office ne
peuvent pas contourner leur politique par ce parcours.

Le déblocage Redis est borné à 2 secondes sous le verrou utilisateur, après
l'écriture du PIN et avant COMMIT. En cas d'échec, le PIN et le marqueur SQL
de rejeu sont annulés ; la preuve non expirée permet de réessayer. La suppression
Redis n'est pas transactionnelle avec SQL : si certaines suppressions ont réussi
avant un rollback, seuls les compteurs du propriétaire déjà authentifié par OTP
ont pu être effacés. Aucun compte, statut ni session n'est accordé par cette
suppression. Une connexion antérieure perd son bail ; si elle avait déjà terminé
sa vérification, la condition SQL sur le hash du mot de passe empêche de publier
sa session après le reset. Aucun appel SMS/prestataire sous ce verrou.

Un attaquant peut encore provoquer une indisponibilité temporaire ciblée ; les
limites ne suppriment pas ce risque, ni la faible entropie d'un PIN à quatre
chiffres. MFA et fin des anciens PIN administrateurs restent des sujets séparés.
Les protections OAuth, de réinitialisation et d'émission conditionnelle des
sessions sont conservées, sans assouplissement de contrôle de rôle ou de statut.

## Réponses de connexion et identités Google

Compte inconnu, sans mot de passe, suspendu, inactif et secret incorrect suivent
les mêmes deux lectures d'identité/credential et une comparaison bcrypt, puis
renvoient le même 401 sur chaque route. La route admin ne divulgue plus qu'un
numéro appartient à un simple client. Aucun compte inadmissible ne reçoit un
JWT, même avec le bon secret. En l'absence de hash, une valeur factice publique
est comparée (coût 10 mobile, 12 admin) ; son résultat ne peut jamais authentifier.

Cela ferme les messages révélateurs et le raccourci « compte inconnu = pas de
bcrypt », **pas une garantie de temps constant** : des hashes historiques de
coûts différents, la base, la charge et les quotas peuvent encore influer sur
les durées. N52 conserve cette réserve statistique ; aucun benchmark réseau de
production n'a été effectué. Unification des anciens hashes/MFA à traiter à part.

Google exige un identifiant fournisseur non vide avant toute recherche. Si ce
dernier n'est pas encore lié, une adresse email non vide est obligatoire avant
la recherche par email : aucun `where: { email: undefined }`. Les connexions
déjà liées au sujet Google restent possibles sans email ; aucune liaison
implicite par email n'est réintroduite (N60).

## Redis, concurrence et livraison

Les clés sont `auth:login:v1:{sha256(numero-canonique)}:failures`, `:cooldown` et
`:lease`. Aucun numéro en clair ni PIN n'est stocké dans ces clés. L'empreinte
n'est **pas** une anonymisation résistante à l'énumération des numéros : Redis
doit rester privé. Le hash tag regroupe les trois clés dans le même slot.

Les scripts atomiques utilisent les TTL Redis, sans dépendre de l'horloge des
API. Le détenteur doit fournir son identifiant aléatoire pour terminer ; un
traitement ancien ne peut ni effacer les échecs ni libérer le verrou du suivant.
Un résultat tardif/ambigu, une réponse Redis invalide ou une panne du contrôle
renvoie 503 `LOGIN_PROTECTION_UNAVAILABLE`, **avant** de signer ou stocker un JWT.
Les commandes ne sont pas réessayées automatiquement ; un résultat perdu peut
laisser le verrou jusqu'à son expiration. Le contrôle CAS de session en SQL
reste ensuite actif contre les réinitialisations concurrentes.

Aucune nouvelle variable d'environnement, migration SQL ou dépendance pour ce
complément. Toutes les API doivent être mises à jour pour couvrir la flotte ;
une ancienne réplique conserve le quota journalier. Ne pas vider Redis : les
suppressions sont ciblées uniquement par une récupération autorisée. Les autres
quotas, sessions et preuves OTP restent inchangés. Le retour à l'ancien code
réintroduit les défauts.

L'API transmet désormais le délai borné des exceptions 429 au JSON et à l'en-tête
HTTP ; cela rend aussi exploitables les délais des limites OTP déjà existantes.
Les clients doivent afficher le message, éviter les boucles automatiques de
connexion et respecter ce délai. Pas de test visuel mobile/admin dans ce lot.

## Vérification locale

- Tests `src/auth/login-attempt*.spec.ts` : contrat, intégration AuthService,
  concurrence réelle Redis à deux connexions, TTL, clés corrompues, bail périmé,
  récupération accessible, absence d'émission JWT si le contrôle échoue.
- Tests de récupération : déblocage des seules clés ciblées, ancien vérificateur
  neutralisé, concurrent conservé, échec/délai Redis, rollback SQL et anti-rejeu.
- Tests d'énumération : mêmes erreurs, mêmes étapes SQL/bcrypt, rôles/statuts
  refusés et absence d'émission de jeton ; bcrypt natif vérifie les valeurs factices.
- Changement admin : refus avant bcrypt pendant le délai, échec Redis/bail perdu,
  compte historique sans numéro, révocation/CAS conservés ; mélange des erreurs
  login/changement et concurrence entre les deux parcours sur un vrai Redis isolé.
- `node test/run-otp-redis.cjs` démarre uniquement un Redis temporaire protégé,
  sans `.env`, et l'arrête à la fin. Les 30 tests OTP antérieurs restent inclus.
- Tests SQL de sessions et d'identité téléphonique sur PostgreSQL jetable ; leur
  Redis est simulé, les scripts Redis étant testés séparément. Ce n'est pas une
  recette de l'application entière avec les deux services simultanément.

Référence de conception : [OWASP — Authentication, Login Throttling](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html#login-throttling).
Les seuils ci-dessus sont ceux de ce projet, pas des valeurs imposées par OWASP.
