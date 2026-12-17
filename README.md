# Railway Switcher

Extension Chrome (Manifest V3) créée pour **Rafael Da Luz**. Elle permet de basculer en deux clics entre
plusieurs comptes Railway **déjà existants** (ses propres comptes), sur `railway.app` et `railway.com`,
sans retaper ses identifiants à chaque fois.

L'extension enregistre localement les cookies de session Railway de chaque compte dans un profil nommé,
puis les réinstalle quand vous changez de compte. Les onglets Railway ouverts sont rechargés pour que la
session change réellement côté Railway.

## Ce que fait l'extension

- **Ajouter le compte actuel** : lit les cookies Railway du navigateur (domaines `railway.app`,
  `railway.com` et leurs sous-domaines, y compris les cookies `HttpOnly`), et les enregistre dans un
  profil avec le nom de votre choix et un email facultatif.
- **Basculer** : un clic sur un compte (ou sur « Basculer ») sauvegarde les cookies du compte actif,
  supprime les cookies Railway actuels, réinstalle ceux du compte choisi (domaine, chemin, `secure`,
  `httpOnly`, `sameSite`, date d'expiration, cookie de session ou persistant, clé de partition) puis
  recharge les onglets Railway ouverts. Si Chrome refuse un cookie, l'interface l'indique clairement ;
  si aucun cookie du compte choisi n'a pu être réinstallé, la session précédente est remise en place.
- **Indicateur du compte actif** : l'extension compare les cookies présents dans le navigateur avec
  les profils enregistrés. Si vous êtes connecté à un compte non enregistré (ou déconnecté), elle
  l'indique clairement.
- **Gérer les comptes** : renommer, mettre à jour les cookies (du compte actif en un clic, ou de
  n'importe quel profil après confirmation), supprimer un profil.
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
sur cette machine uniquement. Toute personne qui accède à ce profil Chrome (ou aux fichiers du
navigateur) peut les lire.

- Ne partagez pas votre profil Chrome et ne copiez pas le dossier de l'extension sur une machine tierce.
- Supprimez un profil depuis l'extension (bouton « Supprimer ») dès que vous n'en avez plus besoin.
- Chaque profil est stocké sous la clé `railwaySwitcher.v1` dans `chrome.storage.local`.
- L'extension ne demande que les permissions `cookies` et `storage`, et l'accès aux domaines
  `railway.com` et `railway.app` (et sous-domaines). Elle n'a pas besoin de la permission `tabs` :
  le rechargement des onglets Railway et la lecture de leur URL utilisent les mêmes permissions de
  domaine.

## Installation sur Windows (Chrome ou Edge)

Vous pouvez partir du zip fourni : `dist/railway-switcher-1.1.0.zip` (dans ce dépôt) ou le télécharger
depuis la page GitHub du dépôt.

1. Téléchargez `railway-switcher-1.1.0.zip`.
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

Le compte est marqué comme actif. Répétez l'opération pour chaque compte : déconnectez-vous de Railway
dans l'onglet, connectez-vous avec le compte suivant, puis ajoutez-le avec un autre nom.

### 2. Basculer de compte

Cliquez sur la carte du compte voulu (ou sur « Basculer → »). L'extension sauvegarde l'état du compte
actif, remplace les cookies et recharge les onglets Railway ouverts. La session change réellement.

### 3. Gérer les comptes

- **Renommer** : change uniquement le nom affiché.
- **Mettre à jour** : enregistre la session actuelle du navigateur dans le profil.
  - Sur le compte actif (détecté automatiquement), la mise à jour est immédiate.
  - Sur un autre profil, une confirmation est demandée, car les cookies enregistrés sont remplacés par
    la session actuelle du navigateur. C'est utile si Railway a renouvelé le cookie de session et que
    le compte n'est plus reconnu automatiquement : reconnectez-vous, puis remplacez les cookies du bon
    profil. Si la session actuelle correspond à un autre compte déjà enregistré, l'extension refuse le
    remplacement et indique quel compte est connecté.
- **Supprimer** : efface le profil et les cookies enregistrés (après confirmation).

### 4. En cas de problème

- **« Aucun cookie Railway trouvé »** : connectez-vous d'abord à `railway.com` dans un onglet, puis
  réessayez.
- **« Les cookies de ce compte ont expiré »** : reconnectez-vous à Railway avec ce compte, puis
  remplacez les cookies du profil (« Mettre à jour »).
- **Le compte n'est plus reconnu comme actif** : Railway a peut-être renouvelé ou invalidé la session.
  Reconnectez-vous, puis « Mettre à jour » le profil correspondant (confirmation demandée) ou
  ajoutez-le sous un nouveau nom.
- **Déconnexion ou incident côté Railway** : Railway peut invalider les sessions (déconnexion,
  changement de mot de passe, incident de sécurité). Dans ce cas, il faut se reconnecter et mettre à
  jour le profil.

## Limites connues

- Les cookies de session ont une durée de vie définie par Railway. Un profil dont les cookies de
  session sont expirés est signalé « cookies expirés » et ne peut plus être basculé tel quel.
- Les cookies des applications déployées sur `*.up.railway.app` sont ignorés : ils n'appartiennent pas
  à la session du tableau de bord Railway.
- Les cookies `Partitioned` (CHIPS) sont lus, supprimés et réinstallés avec leur clé de partition
  lorsque leur site de premier niveau est `railway.com` ou `railway.app`. Chrome ne les renvoie que
  sur demande explicite : l'extension interroge aussi ces deux partitions. Un cookie partitionné sous
  un autre site de premier niveau n'est pas géré.
- La détection du compte actif repose sur les cookies de session (`HttpOnly` ou nom contenant
  `session`, `token`, `auth`, `jwt` ou `sid`). Si Railway change ces noms, l'extension se rabat sur
  l'ensemble des cookies Railway.
- L'extension ne remplit aucun formulaire et ne se connecte pas à votre place : elle déplace
  uniquement des cookies de sessions que vous avez ouvertes vous-même.

## Développement et tests

Prérequis : Node.js 20 ou plus (pour les tests et le build ; l'extension elle-même n'en a pas besoin).

```bash
npm test          # tests automatiques (node --test)
npm run icons     # régénère icons/icon16.png, icon48.png et icon128.png
npm run build     # reconstruit dist/railway-switcher/ et dist/railway-switcher-1.1.0.zip (zip reproductible)
npm run check     # build puis tests
```

Aucune dépendance npm n'est nécessaire.

### Tests automatiques

- `tests/cookies.test.mjs` : filtrage des domaines Railway, normalisation des cookies, attributs
  transmis à Chrome (dont `HttpOnly`, `sameSite`, `expirationDate`, cookies `__Host-`), empreinte de
  session.
- `tests/store.test.mjs` : validation des noms et emails, ajout, renommage, mise à jour, suppression,
  détection du compte actif, nettoyage d'un état corrompu.
- `tests/service.test.mjs` : flux complet avec de faux `chrome.cookies`, `chrome.tabs` et
  `chrome.storage.local` : capture, bascule (suppression, réinstallation, rechargement des onglets),
  compte expiré, mise à jour, renommage, suppression, cookies partitionnés, restauration de session.
- `tests/manifest.test.mjs` : structure du manifeste, permissions minimales, icônes PNG valides,
  popup sans script inline ni ressource distante, absence d'appel réseau, textes français.
- `tests/dist.test.mjs` : cohérence des versions entre `manifest.json`, `package.json` et le zip,
  contenu du zip identique octet pour octet aux sources du dépôt.

### Structure

```
manifest.json               Manifeste Chrome (MV3)
popup.html / popup.css      Interface (français, thème sombre)
popup.js                    Contrôleur de la popup
lib/cookies.js              Fonctions pures : filtrage, normalisation, empreinte, détails Chrome
lib/store.js                Fonctions pures : état, validation, opérations sur les profils
lib/service.js              Orchestration : capture, bascule, mise à jour, rechargement des onglets
icons/                      Icônes PNG 16, 48 et 128 px
scripts/generate-icons.mjs  Génération des icônes sans dépendance
scripts/build.mjs           Construction de dist/ et du zip
tests/                      Tests automatiques (node:test)
dist/                       Extension décompressée et zip prêt à installer
```

### Vérification manuelle après modification

1. Rechargez l'extension dans `chrome://extensions`.
2. Connectez-vous à Railway, ajoutez le compte, vérifiez qu'il apparaît comme actif.
3. Ajoutez un second compte, basculez de l'un à l'autre et vérifiez que le tableau de bord Railway
   affiche bien le bon compte après rechargement des onglets.
4. Testez renommer, mettre à jour et supprimer.

## Auteur

Rafael Da Luz. Dépôt GitHub : <https://github.com/Fifoudu388/railway-switcher>.
