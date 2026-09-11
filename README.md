# kaggle-mcp

Serveur MCP complet pour **kaggle.com** : authentification **OAuth2 (Authorization Code + PKCE, connexion Google)**, gestion des datasets, compétitions, notebooks, modèles, soumissions, discussions, recherche et IAM.

Il ne parle pas à l'API « REST legacy » documentée ici et là : il utilise la surface réelle du SDK officiel
`POST https://api.kaggle.com/v1/{Service}/{Method}` (corps JSON camelCase), soit **143 méthodes RPC → 150 tools MCP**.

---

## ⚠️ À lire en premier : la limite ne vient pas de toi

Ta question initiale — « je ne pense pas que le token donne accès à la gestion complète » — est **correcte**, et mesuré :

avec un token `KGAT_…` copié depuis `kaggle.com/settings/api`, l'introspection renvoie bien
`{"active":true,"username":"…","scope":"resources.admin:*"}` (le scope maximal), **pourtant** :

| Capability | Token `KGAT_` (page settings) | Session OAuth2 (`auth login`) — **mesuré après un vrai login** |
|---|---|---|
| Lister/chercher datasets, compétitions, notebooks, modèles | ✅ | ✅ |
| Données + leaderboard + fichiers + limites d'une **compétition** | ✅ | ✅ |
| Créer un dataset, uploader des blobs, pousser un notebook | ✅ | ✅ |
| **Contenu des datasets** (`datasets.get`) | ❌ 403 | ❌ **403 aussi** |
| **Source des notebooks** (`kernels.get`) | ❌ 403 | ❌ **403 aussi** |
| Renouvellement automatique (fin des tokens morts toutes les 3 h) | ❌ impossible | ✅ **refresh token stocké** |

Ce n'est **pas** un bug client : la CLI officielle `kaggle` 2.2.4, avec ce même compte, échoue à l'identique
(`403 Client Error: Forbidden for url: https://api.kaggle.com/v1/datasets.DatasetApiService/ListDatasetFiles`).
Kaggle autorise **par permission**, pas par scope.

Le login OAuth2 que tu as fait apporte une chose réelle et immédiatement visible :
la session est **renouvelable**. Vérifié : en rendant le token stocké volontairement périmé,
l'appel suivant a minté un nouveau token tout seul (`expiresAt` 19:06 → 21:21, `refresh_token`
conservé, introspection `active: true`) — donc plus jamais de token mort au bout de 3 h.
`IntrospectToken` confirme `clientId: "kaggle-mcp"`, preuve que le token vient bien de notre
client enregistré.

Mais il **ne débloque pas** `datasets.get`. J'ai testé deux explications et les **deux se sont
révélées fausses** : le type de token (non — login OAuth complet, `clientId` vérifié, refresh
stocké) et la licence du dataset (non — 10 datasets, 5 licences différentes → même 403).
Détail complet : `docs/permissions.md` §4.

Hypothèse restante, testable en 1 minute chez toi : la doc OAuth de Kaggle distingue un
*public client* (PKCE — ce qu'est `kaggle-mcp`) d'un *organization client* authentifié par **clé API
legacy** en HTTP Basic. Ce serveur supporte déjà les deux :

```bash
kaggle-mcp auth permissions                                                     # session OAuth actuelle
KAGGLE_USERNAME=ton_pseudo KAGGLE_KEY=cle_legacy kaggle-mcp auth permissions     # clé legacy (kaggle.json)
```

Si la clé legacy passe `datasets.get` de 403 à 200, dis-le-moi : je la mettrai en priorité par
défaut pour les lectures de datasets.

Vérifie à tout moment :

```bash
kaggle-mcp auth whoami       # qui es-tu, quel type de token
kaggle-mcp auth permissions  # matrice live des grants réels de TON token
```

---

## Installation

```bash
cd kaggle-mcp
npm install
npm run build
npm link          # expose la commande `kaggle-mcp`
```

Node ≥ 20 requis.

## Configuration d'un client MCP

<details>
<summary><b>Claude Desktop / OpenCode / Cursor / Claude Code — stdio</b></summary>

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
(fichier `~/.kaggle/credentials.json`, **inter-opérable avec la CLI `kaggle`**).

</details>

<details>
<summary><b>HTTP (streamable) — multi-client, serveur partagé</b></summary>

```bash
KAGGLE_MCP_HTTP_TOKEN=$(openssl rand -hex 24) kaggle-mcp serve --transport http --port 7777
```

Endpoint : `http://127.0.0.1:7777/mcp` (bearer requis). `GET /health` pour la sonde.
Par défaut il écoute sur `127.0.0.1` : ne l'expose pas sans token.

</details>

## Variables d'environnement

| Variable | Défaut | Rôle |
|---|---|---|
| `KAGGLE_API_TOKEN` | — | Token `KGAT_…` (prioritaire sur les fichiers) |
| `KAGGLE_USERNAME` / `KAGGLE_KEY` | — | Clé API legacy → HTTP Basic |
| `KAGGLE_CONFIG_DIR` | `~/.kaggle` | Dossier des credentials (compat CLI) |
| `KAGGLE_MCP_CLIENT_ID` | `kaggle-mcp` | Nom de client OAuth auto-enregistré |
| `KAGGLE_MCP_SCOPES` | `resources.admin:*` | Scopes demandés |
| `KAGGLE_MCP_TOOLSETS` | `all` | `all` \| `core` \| `competitions` \| … (réduit le contexte) |
| `KAGGLE_MCP_DOWNLOAD_DIR` | `./kaggle-downloads` | Destination des fichiers |
| `KAGGLE_MCP_CONNECT_TIMEOUT_MS` | `30000` | **Budget de connexion TLS** (voir plus bas) |
| `KAGGLE_MCP_TIMEOUT_MS` | `120000` | Budget de transfert complet |
| `KAGGLE_MCP_HTTP_TOKEN` | — | Protège le transport HTTP |
| `KAGGLE_MCP_MAX_TEXT_BYTES` | `400000` | Au-delà : réponse tronquée + invitation à télécharger |

## Surface d'outils : 10 par défaut, 150 si tu préfères

Par défaut le serveur expose **10 tools** regroupés par domaine. Un appel prend la forme
`{ "action": "<nom>", "params": { … } }` (la forme aplatie `{"action":"list","pageSize":20}`
fonctionne aussi, parce que les agents l'écrivent tout le temps) :

```json
{ "action": "list",      "params": { "group": "public", "sortBy": "votes", "pageSize": 20 } }
{ "action": "download_file", "params": { "competitionName": "titanic", "fileName": "test.csv", "downloadDir": "." } }
```

| Tool | Actions | Contenu |
|---|---|---|
| `kaggle_datasets` | 13 | list, get, files, files_tree, files_summary, metadata, status, download, create, version_create, **upload** (dossier local), delete |
| `kaggle_competitions` | 39 | list, get, files, download_file/files, leaderboard(+download), submissions, **submit_file**, submit_kernel, limits, pages, hosts, judges, topics, episodes, hackathon |
| `kaggle_kernels` | 16 | list, get, files, **push_file**, **pull_source**, sessions (create/cancel/status/logs), outputs, quota |
| `kaggle_models` | 21 | list, get, instances, versions, files, download, create/update/delete, consents, proxy, metrics, **upload** |
| `kaggle_discussions` | 8 | forums, topics (+par dataset/notebook/modèle/benchmark), topic, comments |
| `kaggle_search` | 2 | **entities** (recherche cross-objets), raw ListEntities |
| `kaggle_auth` | 12 | **login**, login_complete, refresh, logout, status, whoami, **permissions**, discover, + les 4 RPC OAuth |
| `kaggle_platform` | 6 | IAM (partage), groupes/memberships, blob upload, opérations longues |
| `kaggle_agentarena` | 32 | agents, harnesses, benchmark tasks, runs, leaderboards |
| `kaggle_advanced` | 4 | `rpc` (les 143 méthodes), `describe`, `list_rpc`, `list_enums` |

**Rien n'est perdu** : 133 des 143 méthodes sont des actions nommées ; les 10 restantes sont les
méthodes dépréciées/internes (`UploadDatasetFile`, `DownloadDatasetRaw`, `Keys`, `WellKnowEndpoint`,
`tokens/revoke`, la télémétrie `education`, l'inbox admin, `CreateDatasetVersionById`,
`DownloadDataset` — remplacé par l'action `download`, `GetResolvedWriteUpLinks`), toutes
accessibles via `kaggle_advanced { action: "rpc" }`. C'est vérifié en continu par
`test/unit/grouped.test.ts` (rapport de couverture + aucun doublon).

Gain de contexte : ~15 Ko de descriptions + 10 schémas, contre ~24 Ko + 150 schémas.

```bash
KAGGLE_MCP_TOOL_MODE=full kaggle-mcp      # un tool par méthode, si ton client les gère bien
kaggle-mcp tools                          # la surface du mode courant
kaggle-mcp tools --filter leaderboard     # cherche une action par mot-clé
```

### Découvrir sans schéma par tool

Un appel refusé dit exactement quoi est accepté, et l'échappatoire est documentée dans le message :

```json
{ "error": "unknown parameter \"nope\" (accepted: group, sortBy, size, …)",
  "hint":  "Parameters for …: group:enum:DatasetSelectionGroup, …. Full contract (incl. every
            enum value): kaggle_advanced { \"action\": \"describe\", \"params\": { \"rpc\": \"…\" } }" }
```

`describe` accepte un nom de tool (retourne **toutes** ses actions, leurs paramètres, leurs
valeurs d'enum et leurs champs requis) ou un `"<Service>.<ApiService>/<Method>"`. Les enums sont
aussi tolérants au wire qu'en mode plat : `"public"` → `DATASET_SELECTION_GROUP_PUBLIC`,
et une valeur réellement invalide est **rejetée localement avec la liste des valeurs**.

## Ce que le serveur sait faire

- **Datasets** — list/search, get, files (plat + arbre), summary, metadata get/update, status,
  download (zip ou fichier), delete, et `upload` : dossier local → blobs → version.
- **Compétitions** — list, get, files (+arbre, summary), download file/all, leaderboard (+CSV),
  submissions (list/get/download/limits), `submit_file` (upload + PUT + create + suivi),
  `submit_kernel`, pages/hosts/judges/topics/episodes, settings (hôte).
- **Notebooks** — list/search, get/pull, files, output list/download/zip, `push` (+ `push_file`
  depuis un `.ipynb`/`.py` local avec run distant optionnel), sessions, quota GPU/TPU.
- **Modèles** — list/get, instances, versions, files, download, create/update/delete, consents,
  proxy (token + quota), métriques, `upload`.
- **Discussions / recherche / partage** — forums, topics, comments, topics par ressource,
  recherche cross-objets, IAM `get/set` (partage), groupes synchronisés.
- **Auth & diagnostic** — login OAuth2 (démarrage + parachèvement par code), refresh, logout,
  identité, quota, **matrice de permissions live**, RPC brute, discovery.

Ressources exposées : `kaggle://catalog/rpc`, `kaggle://catalog/enums`, `kaggle://auth/status`,
`kaggle://docs/permissions`. Prompt : `kaggle-competition-starter`.

- **Datasets** — list/search, get, files (plat + arbre), summary, metadata get/update, status,
  download (zip ou fichier), delete, et `kaggle_datasets_upload` : dossier local → blobs → version.
- **Compétitions** — list, get, files (+arbre, summary), download file/all, leaderboard (+CSV),
  submissions (list/get/download/limits), `kaggle_competitions_submit_file` (upload + PUT + create + suivi),
  `submit_kernel`, pages/hosts/judges/topics/episodes, settings (hôte).
- **Notebooks** — list/search, get/pull, files, output list/download/zip, `kaggle_kernels_push`
  (+ `kaggle_kernels_push_file` depuis un `.ipynb`/`.py` local), sessions (create/cancel/status/logs), quota GPU/TPU.
- **Modèles** — list/get, instances, versions, files, download, create/update/delete, consents,
  proxy (token + quota), métriques, `kaggle_models_upload`.
- **Discussions / recherche / partage** — forums, topics, comments, topics par ressource,
  `kaggle_search_entities` (recherche cross-objets), IAM `get/set` (partage).
- **Auth & diagnostic** — `kaggle_auth_login` / `login_complete` / `refresh` / `logout` / `status`,
  `kaggle_whoami`, `kaggle_quota`, `kaggle_capabilities` (matrice des grants), `kaggle_rpc` (les 143 méthodes).

Ressources exposées : `kaggle://catalog/rpc`, `kaggle://catalog/enums`, `kaggle://auth/status`, `kaggle://docs/permissions`.
Prompt : `kaggle-competition-starter`.

## Choix techniques non négociables (et pourquoi)

0. **10 tools regroupés par défaut, pas 150.** Un agent n'a presque jamais besoin de plus de deux
   domaines par tâche, et 150 schémas JSON coûtent ~24 Ko de prompt pour rien. Le mode groupé garde
   le même code d'exécution : `{ action, params }` est résolu par le même dispatcher, et la
   validation des paramètres vient du catalogue généré (donc un champ inventé, un mauvais type ou un
   enum invalide est rejeté **localement** avec les valeurs acceptées — ce que le mode plat ne
   faisait pas : il transmettait le champ inconnu à Kaggle).
   `KAGGLE_MCP_TOOL_MODE=full` rend la surface plate si ton client route par nom d'outil.
   La couverture est vérifiée en continu (`test/unit/grouped.test.ts`) : un lint de regroupement a
   fait disparaître les 143 RPC une fois, et seule l'assertion de couverture l'a attrapé.

1. **Pas de `fetch()` global.** Le connecteur d'undici impose un timeout de connexion **fixe de 10 s**,
   non configurable. Sur les liens lents/VPN (handshakes TLS mesurés ici entre 10 et 22 s), *tous* les appels
   Kaggle mouraient en `UND_ERR_CONNECT_TIMEOUT` alors que les mêmes requêtes réussissaient ailleurs.
   Le transport (`src/api/transport.ts`) sépare budget de connexion et budget de transfert, et **retry**
   les pannes transitoires. Un test de garde empêche `fetch` de réapparaître.
2. **Les téléchargements sont streamés sur disque.** Une réponse RPC peut être le fichier lui-même
   (CSV, ZIP). Bufferiser un dataset de plusieurs Go en RAM est interdit ; `maxRedirects: 0` permet aussi
   de lire une `Location` sans la suivre.
3. **Une 302 vers une URL signée ne rejoue jamais le POST ni le bearer.** Les downloads Kaggle répondent
   302 vers Google Cloud dont la signature couvre méthode + content-type : rejouer le corps donne
   `SignatureDoesNotMatch`. Le cross-origin **supprime aussi l'Authorization** (fuite du token évitée).
   Les trois comportements sont couverts par des tests.
4. **Trois dialectes d'erreur décodés.** RPC `{error:{message}}`, REST `{code,message}`,
   OAuth `{error, error_description}`, et le HTML 404 de la SPA. Chacun produit un message réel
   (pas « HTTP 400 ») et, quand Kaggle nomme la permission refusée, une instruction exploitable.
5. **Une session expirée reste utilisable mais le dit.** Si le refresh échoue (panne réseau, token révoqué),
   le dernier token est quand même présenté — et `status().renewalError` explique pourquoi, au lieu
   d'un silence indebuggable.

## Développement

```bash
npm test              # 59 tests unitaires, hors réseau
npm run test:protocol # build + protocole réel sur le binaire compilé (stdio)
npm run test:live     # contre api.kaggle.com (credentials requis)
npm run demo          # handshake MCP complet in-process
npm run codegen       # régénère le catalogue depuis kagglesdk
```

`npm run codegen` ré-extrait les 143 méthodes et les enums depuis le SDK Python officiel
(`pip install kagglesdk`, puis `python scripts/codegen-catalog.py`) : si Kaggle ajoute un champ ou une
méthode, le catalogue et les schémas suivent, sans réécriture manuelle.

## Sécurité

- Le token de refresh est le secret long-vécu : `~/.kaggle/credentials.json`, mode `600` (ACL sur Windows),
  écriture atomique. Jamais loggé.
- Aucun token n'est envoyé hors de l'origine Kaggle (voir point 3).
- Le transport HTTP exige un bearer si tu le lies ailleurs que `127.0.0.1`.
- Les tools destructeurs sont annotés `destructiveHint: true` pour que ton client demande confirmation.
- `kaggle_datasets_upload`, `kaggle_competitions_submit_file`, `kaggle_models_upload` modifient réellement
  ton compte. Kaggle applique ses propres quotas (ex. 5 soumissions/jour).

## Dépannage

| Symptôme | Cause réelle | Solution |
|---|---|---|
| `403 Permission 'datasets.get' was denied` | token page settings | `auth login` (OAuth2) puis `auth permissions` |
| `invalid_grant: OAuth flow not completed` | code obtenu sans vraie connexion | recommencer `auth login`, signer avec Google |
| `401 Invalid refresh token` | session révoquée | `auth login` |
| `UND_ERR_CONNECT_TIMEOUT` | ne doit plus exister ici | augmenter `KAGGLE_MCP_CONNECT_TIMEOUT_MS` |
| Réponse « TRUNCATED » | payload > `KAGGLE_MCP_MAX_TEXT_BYTES` | baisser `pageSize`, ou utiliser les tools `*_download` |
| `You do not have a Team in this Competition` | tu n'as pas rejoint | accepte les règles sur le site (ce n'est pas un échec d'auth) |

## Licence

MIT
