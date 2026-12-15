# kaggle-mcp

Serveur MCP complet pour **kaggle.com** : authentification **OAuth2 (Authorization Code + PKCE,
connexion Google)**, datasets, compétitions, notebooks, modèles, soumissions, discussions, recherche
et IAM — plus le contrôle des **sessions interactives** que l'API publique n'expose pas.

Il n'utilise pas l'API « REST legacy » : il parle à la surface réelle du SDK officiel
`POST https://api.kaggle.com/v1/{Service}/{Method}` (corps JSON camelCase). Le catalogue couvre
**143 méthodes RPC**, dont **133 exposées comme actions nommées**, pour **161 tools MCP** en mode
plat et **10 tools groupés** par défaut.

---

## Le point important : la limite ne vient pas du client

Un token `KGAT_…` copié depuis `kaggle.com/settings/api` s'introspecte correctement
(`{"active":true,"username":"…","scope":"resources.admin:*"}`, le scope maximal) et pourtant :

| Capacité | Token `KGAT_` (page settings) | Session OAuth2 (`auth login`), mesurée après un vrai login |
|---|---|---|
| Lister/chercher datasets, compétitions, notebooks, modèles | oui | oui |
| Données + leaderboard + fichiers + limites d'une compétition | oui | oui |
| Créer un dataset, uploader des blobs, pousser un notebook | oui | oui |
| Contenu des datasets (`datasets.get`) | non, 403 | non, 403 également |
| Source des notebooks (`kernels.get`) | non, 403 | non, 403 également |
| Renouvellement automatique (fin des tokens morts toutes les 3 h) | impossible | oui, refresh token stocké |

Ce n'est pas un bug client : la CLI officielle `kaggle` 2.2.4, sur le même compte, échoue à
l'identique (`403 Forbidden for url: .../datasets.DatasetApiService/ListDatasetFiles`).
**Kaggle autorise par permission, pas par scope.**

Le login OAuth2 apporte malgré tout une chose réelle : la session devient **renouvelable**.
Vérifié en rendant le token stocké volontairement périmé — l'appel suivant a minté un nouveau token
seul (`expiresAt` 19:06 devenu 21:21, `refresh_token` conservé, introspection `active: true`), donc
plus de token mort au bout de 3 h. `IntrospectToken` renvoie `clientId: "kaggle-mcp"`, preuve que le token
vient bien de ce client enregistré.

Mais cela ne débloque pas `datasets.get`. Deux explications ont été testées et **falsifiées** : le
type de token (non — login OAuth complet, `clientId` vérifié, refresh stocké) et la licence du
dataset (non — 10 datasets, 5 licences différentes, même 403). Détail complet dans
`docs/permissions.md` section 4.

Hypothèse restante, testable en une minute : la documentation OAuth de Kaggle distingue un *public
client* (PKCE, ce qu'est ce serveur) d'un *organization client* authentifié par clé API legacy en
HTTP Basic. Les deux sont supportés :

```bash
kaggle-mcp auth permissions                                                  # session OAuth actuelle
KAGGLE_USERNAME=ton_pseudo KAGGLE_KEY=cle_legacy kaggle-mcp auth permissions  # cle legacy (kaggle.json)
```

Diagnostic à tout moment :

```bash
kaggle-mcp auth whoami       # identite, type de token
kaggle-mcp auth permissions  # matrice live des grants reels du token
```

---

## Installation

```bash
cd kaggle-mcp
npm install
npm run build
npm link          # expose la commande `kaggle-mcp`
```

Node 20 ou plus est requis. Node 22 ou plus est requis pour les fonctions navigateur (WebSocket
global utilisé par le client DevTools).

## Configuration d'un client MCP

### stdio (Claude Desktop, OpenCode, Cursor, Claude Code)

```json
{
  "mcpServers": {
    "kaggle": {
      "command": "kaggle-mcp",
      "env": {
        "KAGGLE_MCP_DOWNLOAD_DIR": "/absolute/path/kaggle-downloads"
      }
    }
  }
}
```

Sans variable de token, le serveur réutilise la session de `kaggle-mcp auth login`
(`~/.kaggle/credentials.json`, **inter-opérable avec la CLI `kaggle`**).

### HTTP streamable (multi-client, serveur partagé)

```bash
KAGGLE_MCP_HTTP_TOKEN=$(openssl rand -hex 24) kaggle-mcp serve --transport http --port 7777
```

Endpoint : `http://127.0.0.1:7777/mcp` (bearer requis). `GET /health` pour la sonde.
Écoute sur `127.0.0.1` par défaut : ne l'expose pas sans token.

## Variables d'environnement

| Variable | Défaut | Rôle |
|---|---|---|
| `KAGGLE_API_TOKEN` | — | Token `KGAT_…` (prioritaire sur les fichiers) |
| `KAGGLE_USERNAME` / `KAGGLE_KEY` | — | Clé API legacy, HTTP Basic |
| `KAGGLE_CONFIG_DIR` | `~/.kaggle` | Dossier des credentials (compat CLI) |
| `KAGGLE_MCP_CLIENT_ID` | `kaggle-mcp` | Nom de client OAuth auto-enregistré |
| `KAGGLE_MCP_SCOPES` | `resources.admin:*` | Scopes demandés |
| `KAGGLE_MCP_TOOLSETS` | `all` | `all`, `core`, `competitions`, … (réduit le contexte) |
| `KAGGLE_MCP_TOOL_MODE` | `grouped` | `grouped` ou `full` (un tool par méthode) |
| `KAGGLE_MCP_DOWNLOAD_DIR` | `./kaggle-downloads` | Destination des fichiers |
| `KAGGLE_MCP_CONNECT_TIMEOUT_MS` | `30000` | Budget de connexion TLS |
| `KAGGLE_MCP_TIMEOUT_MS` | `120000` | Budget de transfert complet |
| `KAGGLE_MCP_HTTP_TOKEN` | — | Protège le transport HTTP |
| `KAGGLE_MCP_MAX_TEXT_BYTES` | `400000` | Au-delà : réponse tronquée + invitation à télécharger |

## Surface d'outils : 10 groupés par défaut, 161 en mode plat

Par défaut le serveur expose **10 tools** groupés par domaine. Un appel prend la forme
`{ "action": "<nom>", "params": { … } }`. La forme aplatie
(`{"action":"list","pageSize":20}`) fonctionne aussi, parce que les agents l'écrivent naturellement.

```json
{ "action": "list",          "params": { "group": "public", "sortBy": "votes", "pageSize": 20 } }
{ "action": "download_file", "params": { "competitionName": "titanic", "fileName": "test.csv" } }
```

| Tool | Actions | Contenu |
|---|---|---|
| `kaggle_datasets` | 13 | list, get, files, files_tree, files_summary, metadata_get/update, status, download, create, version_create, upload, delete |
| `kaggle_competitions` | 39 | list, get, files, files_tree, files_summary, download_file, download_all, leaderboard(+download), submissions, submit_file, submit_kernel, limits, pages, hosts, judges, topics, episodes, hackathon |
| `kaggle_kernels` | 24 | list, get, files, push, push_file, pull_source, status, session_create, session_cancel, session_output_list, logs, output_download(+zip), quota, cancel_run, list_active_sessions, gpu_quota, live_logs, browser_logs, run, output_files, download_output |
| `kaggle_models` | 21 | list, get, instances, versions, files, download, create/update/delete, consents, proxy, metrics, upload |
| `kaggle_discussions` | 8 | forums, topics (par dataset / notebook / modèle / benchmark), topic, comments |
| `kaggle_search` | 2 | entities (recherche cross-objets), ListEntities brut |
| `kaggle_auth` | 16 | login, login_complete, refresh, logout, status, whoami, capabilities, discover, accounts_list, account_use, web_session_import, RPC OAuth |
| `kaggle_platform` | 6 | IAM (partage), groupes et memberships, blob upload, opérations longues |
| `kaggle_agentarena` | 32 | agents, harnesses, benchmark tasks, runs, leaderboards |
| `kaggle_advanced` | 4 | rpc (les 133 méthodes), describe, list_rpc, list_enums |

**Rien n'est perdu** : 133 des 143 méthodes sont des actions nommées ; les 10 restantes sont les
méthodes dépréciées ou internes (`CreateInboxFile`, `CreateDatasetVersionById`, `DownloadDataset`
remplacé par l'action `download`, `DownloadDatasetRaw`, `UploadDatasetFile`,
`GetResolvedWriteUpLinks`, `TrackExerciseInteraction`, `CreateModelSigningToken`, `Keys`,
`WellKnowEndpoint`), toutes accessibles via `kaggle_advanced { action: "rpc" }`.
La couverture est vérifiée en continu par `test/unit/grouped.test.ts` (aucun doublon, aucune action
manquante).

Gain de contexte : environ 15 Ko de descriptions et 10 schémas, contre 24 Ko et 161 schémas.

```bash
KAGGLE_MCP_TOOL_MODE=full kaggle-mcp      # un tool par méthode, si le client route par nom
kaggle-mcp tools                          # surface du mode courant
kaggle-mcp tools --filter leaderboard     # cherche une action par mot-clé
```

### Découvrir sans schéma par tool

Un appel refusé dit exactement ce qui est accepté, et l'échappatoire est documentée dans le message :

```json
{ "error": "unknown parameter \"nope\" (accepted: group, sortBy, size, ...)",
  "hint":  "Parameters for ...: group:enum:DatasetSelectionGroup, .... Full contract:
            kaggle_advanced { \"action\": \"describe\", \"params\": { \"rpc\": \"...\" } }" }
```

`describe` accepte un nom de tool (retourne toutes ses actions, leurs paramètres, leurs valeurs
d'enum et leurs champs requis) ou un `"<Service>.<ApiService>/<Method>"`. Les enums acceptent les
formes courtes (`"public"` vaut `DATASET_SELECTION_GROUP_PUBLIC`) et une valeur réellement invalide
est rejetée localement avec la liste des valeurs.

## Sessions interactives et multi-comptes

Kaggle n'expose **pas** les sessions *Draft/Edit* (celles lancées depuis l'éditeur web) sur
`api.kaggle.com` : pas de `GetKernelSessionStatus`, pas de flux de logs, pas d'annulation. Elles
n'existent que dans le navigateur. Deux mécanismes couvrent ce trou.

### Profils de comptes

```
~/.kaggle/
  credentials.json              compte "default" (OAuth, compatible CLI)
  mcp-active-profile.json       { "active": "smamazazel" }
  profiles/<nom>/
    credentials.json            OAuth propre au profil
    access_token                token KGAT_ du profil
    kaggle.json                 cle legacy du profil
    web-session.json            cookies www.kaggle.com + XSRF-TOKEN
```

- `kaggle_auth { action: "accounts_list" }` : inventaire et profil actif.
- `kaggle_auth { action: "account_use", params: { account: "smamazazel" } }` : bascule à chaud,
  sans redémarrer le serveur, persistée dans `mcp-active-profile.json`.
- `kaggle_auth { action: "login" }` puis `login_complete { code, account: "<nom>" }` : session OAuth
  stockée dans le profil nommé.

### Import de la session navigateur

Ouvre Chrome avec un port de débogage et connecte-toi à Kaggle :

```powershell
chrome --remote-debugging-port=9225 --user-data-dir="$env:TEMP\kaggle-chrome-profile" `
       "https://www.kaggle.com/account/login"
```

Puis, une seule fois (ou quand les cookies expirent) :

```json
{ "action": "web_session_import", "params": { "cdpPort": 9225 } }
```

Le profil est nommé d'après le compte vérifié par `users.UsersService/GetCurrentUser` et devient
actif. Sans `cdpPort`, passe `cookieHeader` et éventuellement `xsrfToken` à la main.

Ce que cela débloque, mesuré en conditions réelles :

| Capacité | API publique | Avec session web |
|---|---|---|
| Sessions interactives (Draft/Edit) | invisibles | `list_active_sessions` |
| Limites de concurrence exactes | non exposées | `gpuInteractive: 1`, `gpuBatch: 2`, `cpu*: 5`, `tpu*: 1` |
| Annulation d'une session | par `kernelSessionId` seulement | `cancel_run` (`cancelVia: "web"`) |
| Logs live d'un Draft en cours | 401 Unauthenticated | `browser_logs`, `live_logs` (repli DOM) |
| Quota GPU/TPU | oui | oui |

`browser_logs` lit la sortie du notebook directement dans l'onglet ouvert via le protocole DevTools
(`.jp-OutputArea-output`, `<pre>`), ce qui fonctionne pendant l'exécution alors que l'API ne renvoie
rien.

Limite à connaître : un profil *web-only* n'a pas de bearer pour `api.kaggle.com`
(`kaggle_auth whoami` répond anonymous). Pour lui donner aussi l'API complète, fais un vrai login
OAuth dans ce profil.

## Contrôle des runs

Ces actions couvrent le pilotage d'un entraînement de bout en bout.

| Action | Effet |
|---|---|
| `run` | Lance ou relance un notebook : accélérateur explicite (`NvidiaTeslaT4`, `NvidiaTeslaT4x2`, `NvidiaTeslaP100`, `Tpu1VmV38`, `cpu` ou alias `t4`/`t4x2`/`p100`/`tpu`), `executionType` (`SAVE_AND_RUN_ALL`, `INTER_ACTIVE`, `QUICK_SAVE`), `forceCancelPrevious` pour éviter une `ConcurrencyViolation` |
| `cancel_run` | Annule un run `QUEUED`, `RUNNING` ou `CANCEL_REQUESTED` par slug ou `kernelSessionId`, en résolvant l'identifiant via la session web, le cache local ou les artefacts de sortie |
| `list_active_sessions` | Sessions actives (interactives et batch) et limites de concurrence |
| `gpu_quota` | Heures GPU/TPU utilisées, réservées, restantes, pourcentage et date de remise à zéro |
| `live_logs` | Logs pendant l'exécution via le flux SSE, repli sur le log persisté, puis repli navigateur ; renvoie aussi le statut et `failureMessage` |
| `browser_logs` | Sortie live d'un Draft lu dans l'onglet, avec le jeton de session Jupyter du proxy |
| `output_files` | Liste des fichiers de sortie avec tailles et filtres glob (`pattern`, `excludePattern`) |
| `download_output` | Téléchargement sélectif par glob, avec `excludePattern`, `maxFileSizeMb` (500 Mo par défaut) et `dryRun` |

## Ce que le serveur sait faire

- **Datasets** : list/search, get, files (plat et arbre), summary, metadata get/update, status,
  download (zip ou fichier), delete, et `upload` (dossier local, puis blobs, puis nouvelle version).
- **Compétitions** : list, get, files (arbre, summary), download file/all, leaderboard (+CSV),
  submissions (list/get/download/limits), `submit_file` (upload, PUT, create, suivi),
  `submit_kernel`, pages/hosts/judges/topics/episodes, settings pour l'hôte.
- **Notebooks** : list/search, get/pull, files, output list/download/zip, `push` et `push_file`
  depuis un `.ipynb` ou `.py` local avec run distant optionnel, sessions, quota GPU/TPU, et tout le
  contrôle de runs décrit ci-dessus.
- **Modèles** : list/get, instances, versions, files, download, create/update/delete, consents,
  proxy (token et quota), métriques, `upload`.
- **Discussions, recherche, partage** : forums, topics, comments, topics par ressource, recherche
  cross-objets, IAM `get`/`set`, groupes synchronisés.
- **Auth et diagnostic** : login OAuth2 (démarrage et parachèvement par code), refresh, logout,
  identité, quota, matrice de permissions live, RPC brute, discovery, profils multi-comptes.

Ressources exposées : `kaggle://catalog/rpc`, `kaggle://catalog/enums`, `kaggle://auth/status`,
`kaggle://docs/permissions`. Prompt : `kaggle-competition-starter`.

## Choix techniques non négociables

0. **10 tools groupés par défaut, pas 161.** Un agent dépasse rarement deux domaines par tâche, et
   161 schémas JSON coûtent environ 24 Ko de prompt pour rien. Le mode groupé conserve exactement le
   même code d'exécution : `{ action, params }` est résolu par le même dispatcher, et la validation
   vient du catalogue généré, donc un champ inventé, un mauvais type ou un enum invalide est rejeté
   **localement** avec les valeurs acceptées. Le mode plat, lui, transmettait le champ inconnu à
   Kaggle. `KAGGLE_MCP_TOOL_MODE=full` rétablit la surface plate si le client route par nom d'outil.
   La couverture est vérifiée en continu : une refonte du regroupement a déjà fait disparaître les
   133 RPC une fois, et seule l'assertion de couverture l'a détecté.

1. **Pas de `fetch()` global.** Le connecteur d'undici impose un timeout de connexion fixe de 10 s,
   non configurable. Sur les liens lents ou VPN (handshakes TLS mesurés entre 10 et 22 s), tous les
   appels mouraient en `UND_ERR_CONNECT_TIMEOUT` alors que les mêmes requêtes réussissaient ailleurs.
   Le transport (`src/api/transport.ts`) sépare budget de connexion et budget de transfert, et
   réessaie les pannes transitoires. Un test de garde empêche `fetch` de réapparaître.

2. **Les téléchargements sont streamés sur disque.** Une réponse RPC peut être le fichier lui-même
   (CSV, ZIP). Bufferiser un dataset de plusieurs gigaoctets en mémoire est interdit.

3. **Une 302 vers une URL signée ne rejoue jamais le POST ni le bearer.** Les téléchargements Kaggle
   répondent 302 vers Google Cloud, dont la signature couvre la méthode et le content-type : rejouer
   le corps produit `SignatureDoesNotMatch`. Le cross-origin supprime aussi l'en-tête
   `Authorization`, ce qui évite une fuite de token. Les trois comportements sont couverts par des
   tests.

4. **Quatre dialectes d'erreur décodés.** RPC `{error:{message}}`, REST `{code,message}`, OAuth
   `{error, error_description}`, et le HTML 404 de la SPA. Chacun produit un message réel plutôt
   qu'un « HTTP 400 », et, quand Kaggle nomme la permission refusée, une instruction exploitable.

5. **Une session expirée reste utilisable mais le dit.** Si le refresh échoue (panne réseau, token
   révoqué), le dernier token est quand même présenté, et `status().renewalError` explique pourquoi
   au lieu de laisser un silence indébogable.

6. **Les identifiants de session ne sont pas devinés.** L'API d'annulation exige un
   `kernelSessionId` numérique qui n'est exposé par aucune méthode publique. Il est résolu par
   ordre de confiance décroissant : cache local des runs lancés par ce serveur, liste des sessions
   web, URL de sortie signée (`/kf/<id>/`), jeton de pagination, puis sonde du flux de logs.

## Développement

```bash
npm test              # 89 tests unitaires, hors réseau
npm run test:protocol # build + protocole réel sur le binaire compilé (stdio)
npm run test:live     # contre api.kaggle.com (credentials requis)
npm run demo          # handshake MCP complet in-process
npm run codegen       # régénère le catalogue depuis kagglesdk
```

`npm run codegen` ré-extrait les 133 méthodes et les enums depuis le SDK Python officiel
(`pip install kagglesdk`, puis `python scripts/codegen-catalog.py`) : si Kaggle ajoute un champ ou
une méthode, le catalogue et les schémas suivent, sans réécriture manuelle.

## Sécurité

- Le refresh token est le secret longue durée : `~/.kaggle/credentials.json`, mode 600 (ACL sur
  Windows), écriture atomique, jamais loggé. Même traitement pour `web-session.json`.
- Aucun token n'est envoyé hors de l'origine Kaggle (voir point 3 des choix techniques).
- Le transport HTTP exige un bearer si le serveur est lié ailleurs que sur `127.0.0.1`.
- Les tools destructeurs sont annotés `destructiveHint: true` pour que le client demande
  confirmation.
- `kaggle_datasets { action: "upload" }`, `kaggle_competitions { action: "submit_file" }`,
  `kaggle_models { action: "upload" }` et `kaggle_kernels { action: "run" }` modifient réellement le
  compte. Kaggle applique ses propres quotas.
- L'import de session navigateur lit les cookies d'un Chrome lancé avec `--remote-debugging-port` :
  utilise un profil Chrome dédié et ferme-le après l'import.

## Dépannage

| Symptôme | Cause réelle | Solution |
|---|---|---|
| `403 Permission 'datasets.get' was denied` | token de la page settings | `auth login` (OAuth2) puis `auth permissions` |
| `invalid_grant: OAuth flow not completed` | code obtenu sans vraie connexion | recommencer `auth login`, se connecter avec Google |
| `401 Invalid refresh token` | session révoquée | `auth login` |
| `UND_ERR_CONNECT_TIMEOUT` | ne devrait plus apparaître | augmenter `KAGGLE_MCP_CONNECT_TIMEOUT_MS` |
| Réponse tronquée | payload supérieur à `KAGGLE_MCP_MAX_TEXT_BYTES` | baisser `pageSize` ou utiliser les actions de téléchargement |
| `You do not have a Team in this Competition` | compétition non rejointe | accepter les règles sur le site (ce n'est pas un échec d'auth) |
| `concurrency limits reached` | un Draft occupe déjà le GPU | `list_active_sessions` puis `cancel_run`, ou `run` avec `forceCancelPrevious` |
| `browser_logs` ne renvoie rien | onglet fermé ou notebook sans sortie | ouvrir le notebook dans le Chrome de débogage, exécuter au moins une cellule |
| `Chrome DevTools port 9225 is not reachable` | Chrome lancé sans port de débogage | relancer avec `--remote-debugging-port=9225` |

## Licence

MIT
