# Railway Switcher

Extension Chrome (Manifest V3) créée pour **Rafael Da Luz**. Elle permet de basculer en deux clics entre
plusieurs comptes Railway **déjà existants** (ses propres comptes), sur `railway.app` et `railway.com`,
sans retaper ses identifiants à chaque fois.

L'extension enregistre localement les cookies de session Railway de chaque compte dans un profil nommé,
ainsi que le stockage du site (localStorage, sessionStorage et IndexedDB), puis les réinstalle quand
vous changez de compte. Les onglets du tableau de bord Railway ouverts sont rechargés pour que la
session change réellement côté Railway.

## Ce que fait l'extension

- **Ajouter le compte actuel** : lit les cookies Railway du navigateur (domaines `railway.app`,
  `railway.com` et leurs sous-domaines, y compris les cookies `HttpOnly`) et le stockage de l'onglet
  `railway.com` (localStorage, sessionStorage, IndexedDB), puis les enregistre dans un profil avec le
  nom de votre choix et un email facultatif.
- **Basculer** : un clic sur un compte (ou sur « Basculer ») sauvegarde les cookies et le stockage du
  compte actif, supprime les cookies Railway actuels sur tous les domaines et chemins, réinstalle
  ceux du compte choisi (domaine, chemin, `secure`, `httpOnly`, `sameSite`, date d'expiration, cookie
  de session ou persistant, clé de partition), restaure son stockage de site puis recharge uniquement
  les onglets du tableau de bord Railway. Les applications hébergées sur `*.up.railway.app` (par
  exemple `tk-cdn-production.up.railway.app`) ne sont jamais rechargées. La bascule supprime aussi
  tout cookie Railway présent dans le navigateur mais absent du profil cible (par exemple
  `rw.email-login-known` resté du compte précédent). Le stockage de site est vidé sur toutes les
  origines Railway ouvertes puis rempli avec l'instantané du compte cible (localStorage,
  sessionStorage, IndexedDB) ; les bases IndexedDB absentes de l'instantané sont supprimées et les
  magasins non présents sont vidés. Une vérification relit localStorage et sessionStorage après
  écriture. Après l'installation, l'extension relit les cookies réellement posés et vérifie que
  `rw.session` et `rw.session.sig` (sur `backboard.railway.com`, chemin `/`) sont présents avec
  exactement la même valeur avant de restaurer le stockage et de recharger l'onglet. En cas d'échec
  (cookie refusé, absent ou modifié), elle ne recharge pas, ne marque pas le compte comme actif,
  remet la session précédente en place et vérifie que `rw.session` précédent est bien revenu. Si
  cette restauration échoue aussi, l'extension le signale et demande de se reconnecter à
  railway.com. Après le rechargement, l'extension contrôle l'état réel de la page (URL de
  connexion, champ de mot de passe, titre ou libellé « Sign in » / « Se connecter »). Si Railway a
  refusé la session restaurée (session révoquée ou expirée côté serveur, par exemple après une
  déconnexion), elle remet les cookies et le stockage du compte précédent, recharge à nouveau les
  onglets et explique qu'il faut se reconnecter avec le compte cible puis cliquer sur « Mettre à
  jour » sur ce profil.
- **Indicateur du compte actif** : l'extension compare les cookies de session réels présents dans le
  navigateur avec les profils enregistrés, puis, si le jeton a été renouvelé, avec l'identifiant
  stable contenu dans un cookie JWT (`sub`, `userId` ou `email`). Seul le couple signé
  `rw.session` + `rw.session.sig` (host-only sur `backboard.railway.com`, chemin `/`) compte comme
  une session. Le marqueur `rw.authenticated`, `rw.email-login-known` (même `HttpOnly`), les
  préférences, les cookies d'analyse et les cookies OAuth temporaires ne comptent jamais comme une
  session. Sans `rw.session`, l'interface affiche « Déconnecté de Railway » et aucun profil n'est
  marqué actif.
- **Alerte de session manquante** : un profil sans cookie de session valide (ou dont la session a
  expiré) est signalé « Reconnexion requise ». Il ne peut plus être basculé tel quel : reconnectez-vous
  à `railway.com` avec ce compte, puis cliquez sur « Mettre à jour » sur ce profil.
- **Détails techniques** : un panneau repliable affiche l'état de connexion, les noms des cookies de
  session présents (jamais leur valeur), deux lignes explicites « Cookie de session rw.session :
  présent / absent » et « Cookie rw.session.sig : présent / absent » avec leur domaine et leur
  chemin, le nombre total de cookies Railway et le nombre de cookies par domaine, l'état de chaque
  profil (session valide ou non, date de mise à jour, stockage capturé par origine et nombre de clés)
  et les avertissements.
- **Gérer les comptes** : renommer, mettre à jour les cookies et le stockage (du compte actif en un
  clic, ou de n'importe quel profil après confirmation), supprimer un profil.
- **Stockage local uniquement** : tout est dans `chrome.storage.local`. Aucune donnée n'est envoyée
  sur Internet. Aucun serveur n'est utilisé.
- **Interface en français**, sombre, simple, avec un avertissement sur les cookies sensibles.

## Ce que l'extension ne fait pas

- Elle **ne crée aucun compte Railway** et ne s'inscrit nulle part.
- Elle **ne contourne aucune limite de Railway** (2FA, vérifications, quotas, limitations de débit…).
- Elle **ne collecte et n'envoie aucune donnée** : pas de statistiques, pas de serveur, pas de compte
  tiers.
- Elle ne fonctionne que sur le profil Chrome où elle est installée. Les profils ne sont pas
  synchronisés entre machines.

## ⚠️ Sécurité et données

Les cookies de session sont des **identifiants sensibles** : tant qu'ils sont valides, ils donnent accès
au compte Railway correspondant. Ils sont stockés **non chiffrés** dans le stockage local de Chrome,
sur cette machine uniquement, avec le stockage du site (localStorage, sessionStorage, IndexedDB) du
tableau de bord. Toute personne qui accède à ce profil Chrome (ou aux fichiers du navigateur) peut les
lire.

- Ne partagez pas votre profil Chrome et ne copiez pas le dossier de l'extension sur une machine tierce.
- Supprimez un profil depuis l'extension (bouton « Supprimer ») dès que vous n'en avez plus besoin.
- Chaque profil est stocké sous la clé `railwaySwitcher.v1` dans `chrome.storage.local`.
- L'extension demande les permissions `cookies`, `storage` et `scripting`, et l'accès aux domaines
  `railway.com` et `railway.app` (et sous-domaines). `scripting` sert uniquement à lire et écrire le
  stockage de site dans les onglets du tableau de bord Railway. Elle n'a pas besoin de la permission
  `tabs` : le rechargement des onglets et la lecture de leur URL utilisent les permissions de domaine.
  Aucune donnée n'est envoyée sur Internet.

## Installation sur Windows (Chrome ou Edge)

Vous pouvez partir du zip fourni : `dist/railway-switcher-1.3.2.zip` (dans ce dépôt) ou le télécharger
depuis la page GitHub du dépôt.

1. Téléchargez `railway-switcher-1.3.2.zip`.
2. Décompressez-le dans un dossier stable, par exemple `C:\Users\Rafael\Documents\railway-switcher`.
   Le dossier doit contenir directement `manifest.json`, `popup.html`, `popup.css`, `popup.js`, `lib/`
   et `icons/`.
3. Ouvrez Chrome et tapez `chrome://extensions` dans la barre d'adresse, puis appuyez sur Entrée.
   (Sur Edge : `edge://extensions`.)
4. Activez le **Mode développeur** (interrupteur en haut à droite).
5. Cliquez sur **Charger l'extension non empaquetée**.
6. Sélectionnez le dossier décompressé (celui qui contient `manifest.json`), puis cliquez sur
   « Sélectionner un dossier ».
7. Épinglez l'icône **Railway Switcher** dans la barre d'outils (icône puzzle → épingle).

Ne supprimez pas le dossier choisi à l'étape 6 : Chrome a besoin de ces fichiers pour faire tourner
l'extension. Pour installer une nouvelle version, remplacez les fichiers puis cliquez sur l'icône
« Recharger » de la carte de l'extension dans `chrome://extensions`.

## Utilisation

### 1. Enregistrer un compte

1. Connectez-vous normalement à [railway.com](https://railway.com) dans un onglet, avec le compte à
   enregistrer (mot de passe, GitHub, email, 2FA… comme d'habitude).
2. Cliquez sur l'icône **Railway Switcher**.
3. Cliquez sur **+ Ajouter le compte actuel**.
4. Donnez un nom (ex. « Compte 1 »), un email facultatif, puis cliquez sur **Enregistrer**.

Le compte est marqué comme actif. Pour ajouter un autre compte, **ne cliquez pas sur « Se déconnecter »
dans Railway** : la déconnexion révoque la session côté Railway et les cookies enregistrés ne
fonctionnent plus. Ouvrez plutôt `railway.com/login` dans un onglet (sans vous déconnecter),
connectez-vous avec le compte suivant, puis ajoutez-le avec un autre nom. Si un compte a déjà été
déconnecté via Railway, reconnectez-vous avec ce compte puis utilisez « Mettre à jour » sur son profil.

### 2. Basculer de compte

Cliquez sur la carte du compte voulu (ou sur « Basculer → »). L'extension sauvegarde l'état du compte
actif, remplace les cookies et le stockage du site, puis recharge uniquement les onglets du tableau de
bord Railway ouverts. La session change réellement ; les applications déployées sur
`*.up.railway.app` restent ouvertes sans être rechargées.

### 3. Gérer les comptes

- **Renommer** : change uniquement le nom affiché.
- **Mettre à jour** : enregistre les cookies et le stockage de site de la session actuelle du
  navigateur dans le profil. La mise à jour est refusée si le navigateur est déconnecté (aucun
  cookie de session Railway actif) ou si la page Railway est sur « Sign in » : le profil enregistré
  reste alors strictement intact, avec un message demandant de se connecter d'abord.
  - Sur le compte actif (détecté automatiquement), la mise à jour est immédiate.
  - Sur un autre profil (y compris un profil « Reconnexion requise »), une confirmation est demandée,
    car les cookies enregistrés sont remplacés par la session actuelle du navigateur. C'est utile si
    Railway a renouvelé le cookie de session ou si un ancien profil a été corrompu par des cookies
    déconnectés : reconnectez-vous normalement à `railway.com`, puis remplacez les données du bon
    profil. Si la session actuelle correspond à un autre compte déjà enregistré, l'extension refuse le
    remplacement et indique quel compte est connecté.
- **Supprimer** : efface le profil et les cookies enregistrés (après confirmation).

### 4. En cas de problème

- **« Aucun cookie Railway trouvé »** : connectez-vous d'abord à `railway.com` dans un onglet, puis
  réessayez.
- **« Vous êtes déconnecté de Railway »** : la page Railway affiche « Sign in » ou aucun cookie de
  session n'est présent. Connectez-vous normalement à `railway.com` (sans « Se déconnecter »), puis
  mettez à jour le profil. L'ancien profil n'a pas été écrasé.
- **« Reconnexion requise (session absente) »** : le profil ne contient que des cookies non-session
  (marqueur, préférences). Reconnectez-vous à `railway.com` avec ce compte, puis cliquez sur
  « Mettre à jour » sur ce profil : il sera réparé sans créer de doublon.
- **« Les cookies de ce compte ont expiré »** : reconnectez-vous à Railway avec ce compte, puis
  remplacez les cookies du profil (« Mettre à jour »).
- **« La session du compte … n'a pas pu être vérifiée après installation »** : Chrome n'a pas conservé
  le cookie de session (ou sa valeur a changé). L'onglet n'a pas été rechargé et la session précédente
  a été remise en place. Réessayez ; si le problème persiste, reconnectez-vous et mettez à jour le
  profil.
- **« Railway n'a pas accepté la session du compte … après rechargement »** : les cookies du profil
  sont bien présents, mais Railway les a refusés (session révoquée ou expirée côté serveur, le plus
  souvent après « Se déconnecter » dans Railway ou une connexion avec l'autre compte). L'extension a
  remis le compte précédent en place. Reconnectez-vous normalement à `railway.com` avec ce compte,
  puis cliquez sur « Mettre à jour » sur son profil. Ne cliquez pas sur « Se déconnecter » pour
  changer de compte : ouvrez plutôt `railway.com/login` dans un onglet.
- **Le compte n'est plus reconnu comme actif** : Railway a peut-être renouvelé ou invalidé la session.
  Reconnectez-vous, puis « Mettre à jour » le profil correspondant (confirmation demandée) ou
  ajoutez-le sous un nouveau nom.
- **Déconnexion ou incident côté Railway** : Railway gère des sessions côté serveur et peut les
  révoquer (bouton « Se déconnecter », changement de mot de passe, révocation depuis la page
  sécurité, incident). Une session révoquée ne peut pas être restaurée par l'extension : reconnectez-vous
  et mettez à jour le profil.
- **Avertissement sur le stockage du site** : gardez un onglet `railway.com` ouvert pendant l'ajout,
  la bascule ou la mise à jour pour que localStorage, sessionStorage et IndexedDB soient
  sauvegardés/restaurés. Sans onglet ouvert, les cookies sont quand même gérés.

## Limites connues

- Les cookies de session ont une durée de vie définie par Railway. Un profil dont les cookies de
  session sont expirés est signalé « cookies expirés » et ne peut plus être basculé tel quel.
- Les cookies des applications déployées sur `*.up.railway.app` sont ignorés : ils n'appartiennent pas
  à la session du tableau de bord Railway, et leurs onglets ne sont jamais rechargés.
- Seuls les onglets `https://railway.com/...`, `https://railway.app/...` et leurs sous-domaines
  (hors `*.up.railway.app`) sont rechargés ou reçoivent un instantané de stockage.
- Le stockage de site (localStorage, sessionStorage, IndexedDB) est limité par profil (clés, taille,
  nombre d'enregistrements) pour rester dans le quota de `chrome.storage.local`. Les valeurs IndexedDB
  qui ne peuvent pas être sérialisées sans risque (Blob, File, fonctions…) sont ignorées.
- La session de site est restaurée uniquement dans les onglets du tableau de bord Railway ouverts au
  moment de la bascule.
- Les cookies `Partitioned` (CHIPS) sont lus, supprimés et réinstallés avec leur clé de partition
  lorsque leur site de premier niveau est `railway.com` ou `railway.app`. Chrome ne les renvoie que
  sur demande explicite : l'extension interroge aussi ces deux partitions. Un cookie partitionné sous
  un autre site de premier niveau n'est pas géré.
  - La session Railway est vérifiée côté navigateur : la seule session reconnue est le couple
    `rw.session` + `rw.session.sig`, host-only sur `backboard.railway.com` (ou
    `backboard.railway.app`), chemin `/`, non vide et non expiré. Tout le reste est exclu, même les
    cookies `HttpOnly` : `rw.authenticated` et `rw.authenticated.sig`, `rw.email-login-known` et
    `rw.email-login-known.sig` (posés sur `/login/email`, conservés après déconnexion),
    `rw.code_verifier` / `rw.code_verifier.sig`, les préférences (`railway_locale`, thèmes,
    `railway_attribution`), les cookies d'analyse (`_gcl_au`, `__stripe_*`, `osano*`, PostHog,
    `_dd_s`) et les anciens cookies JS `token`. Une session réelle a été observée dans un vrai Chrome
    le 18/12/2026 : 14 cookies connecté (dont `rw.session` et `rw.session.sig`), 12 cookies restants
    après déconnexion. L'extension relit aussi explicitement les URL `https://railway.com/`,
    `https://backboard.railway.com/` et `https://backboard.railway.com/login/email` pour capturer et
    restaurer les cookies host-only de `backboard` au bon chemin. Elle ne se rabat jamais sur
    l'ensemble des cookies. Elle ne contacte pas les serveurs Railway : un cookie présent mais
    révoqué côté serveur ne peut pas être détecté comme invalide avant le rechargement. Après le
    rechargement, l'extension contrôle la page (URL, champ de mot de passe, titre, libellé de
    connexion) ; si la page est déconnectée, elle remet le compte précédent et demande de se
    reconnecter. Un cookie révoqué ne peut pas être restauré : reconnectez-vous et mettez à jour le
    profil.
- L'extension ne remplit aucun formulaire et ne se connecte pas à votre place : elle déplace
  uniquement des cookies de sessions que vous avez ouvertes vous-même.

## Développement et tests

Prérequis : Node.js 20 ou plus (pour les tests et le build ; l'extension elle-même n'en a pas besoin).

```bash
npm test          # tests automatiques (node --test)
npm run icons     # régénère icons/icon16.png, icon48.png et icon128.png
npm run build     # reconstruit dist/railway-switcher/ et dist/railway-switcher-1.3.2.zip (zip reproductible)
npm run check     # build puis tests
```

Aucune dépendance npm n'est nécessaire.

### Tests automatiques

- `tests/cookies.test.mjs` : filtrage des domaines Railway, normalisation des cookies, attributs
  transmis à Chrome (dont `HttpOnly`, `sameSite`, `expirationDate`, cookies host-only), empreinte de
  session, distinction connecté/déconnecté (seul `rw.session` + `rw.session.sig` sur
  `backboard.railway.com` chemin `/` compte ; marqueur `rw.authenticated`, `rw.email-login-known`,
  préférences et cookies d'analyse ignorés), filtrage des URL du tableau de bord (`up.railway.app`
  exclu), cookies OAuth temporaires, identité JWT.
- `tests/diagnostics.test.mjs` : contenu du panneau « Détails techniques » (état de connexion, noms
  des cookies de session, compteurs par domaine, stockage par origine) et absence de toute valeur
  secrète.
- `tests/storage.test.mjs` : validation des instantanés de stockage (origines autorisées, limites,
  IndexedDB) et aller-retour du codec des valeurs IndexedDB.
- `tests/page-storage.test.mjs` : l'adaptateur `chrome.scripting` ne lit et n'écrit que dans les
  onglets du tableau de bord Railway, jamais dans `*.up.railway.app`.
- `tests/store.test.mjs` : validation des noms et emails, ajout, renommage, mise à jour, suppression,
  détection du compte actif, nettoyage d'un état corrompu.
- `tests/service.test.mjs`, `tests/service-regression.test.mjs` et
  `tests/session-regression.test.mjs` : flux complet avec de faux `chrome.cookies`, `chrome.tabs`,
  `chrome.storage.local` et stockage de site : capture des cookies et du stockage, bascule
  (suppression, réinstallation, relecture des cookies, restauration du stockage, rechargement filtré
  des onglets), compte expiré, mise à jour refusée si déconnecté (profil intact), profil sans cookie
  de session signalé puis réparé après reconnexion, échec de relecture du cookie de session sans
  rechargement ni écrasement, bascule vers le compte déjà actif, renommage, suppression, cookies
  partitionnés, restauration de session et garde-fou contre l'écrasement d'un compte.
- `tests/real-cookies.test.mjs` : non-régression v1.3.2 sur le jeu réel observé dans Chrome le
  18/12/2026 (14 cookies connecté et 12 cookies après déconnexion) : seul le couple `rw.session` +
  `rw.session.sig` est une session, `rw.email-login-known` est ignoré, mise à jour refusée profil
  intact, bascule acceptée uniquement après relecture exacte de `rw.session` et `rw.session.sig`,
  retour arrière vérifié et alerte si la session précédente ne revient pas. Cas réel 10 cookies
  (Michel38, sans `rw.email-login-known`, 29 clés localStorage + 3 sessionStorage) basculé depuis un
  profil 12 cookies (gahilod363, 4 cookies backboard dont `rw.email-login-known`, 29 clés
  localStorage + 4 sessionStorage), puis retour : tous les anciens cookies sont supprimés (y compris
  `rw.email-login-known` sur `/login/email`), le stockage cible est restauré, les onglets sont
  rechargés. Cas où Railway refuse la session après rechargement : retour automatique au compte
  précédent (cookies, stockage, onglets) et message demandant de se reconnecter.
- `tests/manifest.test.mjs` : structure du manifeste, permissions minimales, icônes PNG valides,
  popup sans script inline ni ressource distante, absence d'appel réseau, textes français.
- `tests/dist.test.mjs` : cohérence des versions entre `manifest.json`, `package.json` et le zip,
  contenu du zip identique octet pour octet aux sources du dépôt.

### Structure

```
manifest.json               Manifeste Chrome (MV3)
popup.html / popup.css      Interface (français, thème sombre)
popup.js                    Contrôleur de la popup
lib/cookies.js              Fonctions pures : filtrage, normalisation, session réelle, empreinte, identité, détails Chrome
lib/store.js                Fonctions pures : état, validation, opérations sur les profils, état de session
lib/diagnostics.js          Fonctions pures : résumé du diagnostic sans valeurs secrètes
lib/storage-snapshot.js     Fonctions pures : validation et codec du stockage de site
lib/page-storage.js         Lecture/écriture localStorage, sessionStorage et IndexedDB via scripting
lib/service.js              Orchestration : capture, bascule, mise à jour, rechargement filtré des onglets
icons/                      Icônes PNG 16, 48 et 128 px
scripts/generate-icons.mjs  Génération des icônes sans dépendance
scripts/build.mjs           Construction de dist/ et du zip
tests/                      Tests automatiques (node:test)
dist/                       Extension décompressée et zip prêt à installer
```

### Vérification manuelle après modification

1. Rechargez l'extension dans `chrome://extensions` (version 1.3.2 ; la permission `scripting` ajoutée
   en 1.2.0 doit rester acceptée).
2. Connectez-vous à Railway, ajoutez le compte, vérifiez qu'il apparaît comme actif.
3. Ajoutez un second compte sans utiliser « Se déconnecter » dans Railway (ouvrez
   `railway.com/login` dans un onglet), puis basculez de l'un à l'autre et vérifiez que le tableau de
   bord Railway affiche bien le bon compte après rechargement des onglets.
4. Ouvrez un onglet `https://tk-cdn-production.up.railway.app/...` (ou toute application
   `*.up.railway.app`) et vérifiez qu'il n'est pas rechargé lors d'une bascule.
5. Testez renommer, mettre à jour et supprimer.

## Auteur

Rafael Da Luz. Dépôt GitHub : <https://github.com/Fifoudu388/railway-switcher>.
