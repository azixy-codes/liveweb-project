# WebLive — Plateforme collaborative en temps réel

Projet de fin de module : une plateforme web collaborative permettant à plusieurs utilisateurs de discuter, de consulter un tableau de bord système en direct, de recevoir des notifications, de lancer une visioconférence et de suivre un classement des plus actifs.

---

## Table des matières

1. [Aperçu rapide](#1-aperçu-rapide)
2. [Prérequis](#2-prérequis)
3. [Installation](#3-installation)
4. [Lancement du projet](#4-lancement-du-projet)
5. [Structure du projet](#5-structure-du-projet)
6. [Présentation des fonctionnalités et du cours associé](#6-présentation-des-fonctionnalités-et-du-cours-associé)
   - [6.1 Authentification](#61-authentification)
   - [6.2 Chat en temps réel — WebSocket](#62-chat-en-temps-réel--websocket)
   - [6.3 Tableau de bord système — SSE](#63-tableau-de-bord-système--sse)
   - [6.4 Notifications push — WebSocket](#64-notifications-push--websocket)
   - [6.5 Streaming audio/vidéo — WebRTC](#65-streaming-audiovidéo--webrtc)
   - [6.6 Tableau des scores — Persistance SQLite](#66-tableau-des-scores--persistance-sqlite)
7. [API HTTP](#7-api-http)
8. [Messages WebSocket](#8-messages-websocket)
9. [Tester toutes les fonctionnalités](#9-tester-toutes-les-fonctionnalités)
10. [Dépannage (FAQ)](#10-dépannage-faq)

---

## 1. Aperçu rapide

| Fonctionnalité            | Techno utilisée              | Fichier serveur                           | Fichier client                 |
|---------------------------|------------------------------|-------------------------------------------|--------------------------------|
| Authentification pseudo   | Express + cookie             | `server/index.js` (`/api/login`)          | `public/index.html`            |
| Chat                      | WebSocket (`ws`)             | `server/index.js` (bloc `WEBSOCKET`)      | `public/js/chat.js`            |
| Dashboard CPU / RAM       | SSE (`text/event-stream`)    | `server/index.js` (bloc `SSE DASHBOARD`)  | `public/js/dashboard.js`       |
| Notifications push        | WebSocket (broadcast)        | `server/index.js` (`/api/notifications`)  | `public/js/notifications.js`   |
| Visioconférence 1-to-1    | WebRTC + signaling WebSocket | `server/index.js` (messages `rtc-*`)      | `public/js/video.js`           |
| Scores / classement       | SQLite                       | `server/db.js` + `/api/scores`            | `public/js/scores.js`          |

**Stack :** Node.js + Express + `ws` + SQLite (module natif `node:sqlite`) côté serveur, HTML/CSS/JS vanilla + Chart.js côté client. Aucun framework front, tout est explicite et lisible.

---

## 2. Prérequis

- **Node.js ≥ 18** (testé avec Node 20)
- **npm** (livré avec Node)
- Un navigateur moderne (Chrome, Firefox, Edge). Pour la visioconférence, la caméra et le micro doivent être autorisés.
- Le projet fonctionne en local (`http://localhost:3000`). WebRTC fonctionne en `localhost` sans HTTPS ; sur un autre hostname, il faudrait activer HTTPS.

Vérifier Node :

```bash
node -v
npm -v
```

---

## 3. Installation

Cloner ou récupérer le dossier, puis installer les dépendances :

```bash
cd weblive
npm install
```

Les 3 dépendances installées :

- **express** — serveur HTTP et routing
- **ws** — serveur WebSocket
- **cookie-parser** — lecture du cookie `pseudo` pour identifier les utilisateurs

> **SQLite** est fourni par Node.js lui-même via le module `node:sqlite` (intégré depuis Node 22). **Aucune compilation native, aucune dépendance Python, aucun build-tool nécessaire.** C'est pour cela qu'on le préfère ici à `better-sqlite3`.

> La base de données `data.db` est créée automatiquement au premier lancement à la racine du projet.

---

## 4. Lancement du projet

**Démarrage classique :**

```bash
npm start
```

**Mode dev (redémarrage auto à chaque modification) :**

```bash
npm run dev
```

La console affiche :

```
WebLive en écoute sur http://localhost:3000
```

Ouvrir ensuite `http://localhost:3000` dans **plusieurs onglets** (ou navigateurs) pour simuler plusieurs utilisateurs. Chacun entre un pseudo et arrive sur l'application.

**Pour réinitialiser la base** (supprimer l'historique) : arrêter le serveur, supprimer `data.db`, relancer.

---

## 5. Structure du projet

```
weblive/
├── server/
│   ├── index.js          ← serveur Express + WebSocket + SSE + routes API
│   └── db.js             ← initialisation SQLite et schéma des tables
├── public/
│   ├── index.html        ← page de connexion (pseudo)
│   ├── app.html          ← application principale (onglets)
│   ├── css/
│   │   └── style.css     ← styles (design volontairement minimaliste)
│   └── js/
│       ├── app.js        ← initialisation, auth, WebSocket partagé, toasts
│       ├── chat.js       ← module chat
│       ├── dashboard.js  ← module dashboard (SSE + Chart.js)
│       ├── notifications.js ← module notifications (admin + liste)
│       ├── scores.js     ← module scores
│       └── video.js      ← module WebRTC
├── package.json
├── data.db               ← base SQLite (créée au 1er lancement)
├── README.md             ← (ce fichier)
└── FONCTIONNEMENT.md     ← explication détaillée du code
```

Tout le serveur tient dans **un seul fichier** `server/index.js` pour rester lisible et facile à expliquer lors d'une démo. La logique est découpée par blocs clairement commentés (`AUTH`, `MESSAGES`, `SSE DASHBOARD`, `WEBSOCKET`, etc.).

---

## 6. Présentation des fonctionnalités et du cours associé

Cette section explique ce que fait chaque module, **quel concept du cours il illustre** et pourquoi cette technologie a été choisie.

### 6.1 Authentification

**Ce que ça fait :** chaque utilisateur entre un pseudo sur `index.html`. Le serveur l'enregistre dans la table `users` (si nouveau), puis pose un cookie `pseudo` qui sert d'identifiant pour toutes les requêtes suivantes.

**Concepts du cours :**
- Requêtes HTTP POST / JSON
- Utilisation de cookies pour maintenir une session simple (pas de JWT, pas de mot de passe)
- Middleware Express (`requireAuth`) pour protéger les routes

**Pourquoi cette approche :** l'énoncé demande une simple connexion par pseudo. Un cookie suffit, et permet à la fois aux routes HTTP et au handshake WebSocket de connaître l'utilisateur (le navigateur envoie automatiquement le cookie lors de la requête d'upgrade WebSocket).

### 6.2 Chat en temps réel — WebSocket

**Ce que ça fait :** tous les clients connectés partagent un canal WebSocket (`/ws`). Quand un utilisateur envoie un message, le serveur :
1. le persiste dans la table `messages`,
2. incrémente son compteur `messages_sent`,
3. le **broadcast** à tous les clients.

**Concepts du cours :**
- **WebSocket** = connexion TCP bidirectionnelle persistante, contrairement à HTTP (requête/réponse).
- Handshake HTTP → upgrade en WebSocket.
- Broadcast : le serveur garde la liste des sockets connectés et leur envoie les messages à tous.
- Persistance : l'historique est rechargé au démarrage de l'app (requête `GET /api/messages`).

**Pourquoi WebSocket ici :** le chat est **bidirectionnel et multi-sens** (client→serveur et serveur→tous-clients). SSE ne permet que serveur→client, donc insuffisant.

**Liste des utilisateurs en ligne :** côté serveur, `onlineUsers` est une `Map<pseudo, Set<WebSocket>>`. À chaque connexion/déconnexion, on rediffuse la liste (`{ type: 'users', data: [...] }`). Un même pseudo peut avoir plusieurs onglets ouverts.

### 6.3 Tableau de bord système — SSE

**Ce que ça fait :** le serveur émet toutes les 2 secondes une mesure CPU / RAM simulée sur `/api/dashboard/stream`. Les clients abonnés affichent la valeur courante et alimentent un graphique Chart.js avec les 30 derniers points. Si le CPU ou la RAM dépasse 85 %, une notification est automatiquement générée et broadcastée à tout le monde.

**Concepts du cours :**
- **SSE (Server-Sent Events)** = flux HTTP à sens unique, persistant, format `text/event-stream`. Chaque message = `data: ...\n\n`.
- Mécanisme de reconnexion automatique côté client (`EventSource`).
- Utilisation de `Chart.js` (via CDN) pour la visualisation en temps réel.
- Détection de seuils et déclenchement d'alertes.

**Pourquoi SSE et pas WebSocket :** pour une diffusion **purement descendante** (serveur→client) de télémétrie, SSE est plus simple :
- connexion HTTP classique (aucun upgrade),
- reconnexion native intégrée à `EventSource`,
- pas de gestion de messages côté client (juste `onmessage`).

**Simulation CPU / RAM :** un `setInterval` toutes les 2 s calcule :
```
cpu = 40 + 30·sin(t/10) + random(-10, +10)    → variation sinusoïdale + bruit
ram = 55 + 20·cos(t/15) + random(-7.5, +7.5)
```
Ça donne une courbe « réaliste » avec des pics qui déclenchent parfois des alertes, utile pour la démo.

### 6.4 Notifications push — WebSocket

**Ce que ça fait :** dans l'app, l'onglet « Notifications » **affiche uniquement** l'historique et les notifs reçues en live. L'**envoi** de notifications se fait depuis une **page admin cachée** : [http://localhost:3000/admin.html](http://localhost:3000/admin.html) (accessible en tapant l'URL directement, aucun lien n'y mène depuis l'interface principale). La page admin nécessite d'être connecté avec un pseudo.

Quand l'admin envoie une notification (`info`, `warning` ou `critical`), le serveur la persiste puis la diffuse à tous les clients WebSocket. Un **toast** apparaît en haut à droite chez tout le monde, et la notif est ajoutée à la liste dans leur onglet Notifications.

Les alertes issues du dashboard (seuils CPU/RAM dépassés) passent par le **même mécanisme** : cohérence garantie.

**Concepts du cours :**
- Push serveur → client via WebSocket (réutilisation de la connexion ouverte pour le chat).
- Persistance dans SQLite + rechargement au démarrage (affichage différé = bonus demandé).
- Typage des notifications avec 3 niveaux, et traitement visuel différencié.

**Pourquoi WebSocket et pas SSE :** l'envoi d'une notification est déclenché par une requête HTTP POST (`/api/notifications`), puis propagé via la connexion WebSocket déjà ouverte. Pas besoin d'une 2e connexion SSE : on factorise.

### 6.5 Streaming audio/vidéo — WebRTC

**Ce que ça fait :**
1. L'utilisateur clique sur « Rejoindre » → le navigateur demande accès caméra/micro.
2. Le client envoie `{ type: 'rtc-join' }` au serveur via le WebSocket.
3. Le serveur place le client dans la **première room avec < 2 personnes**, sinon crée une nouvelle room.
4. Les deux peers s'échangent offer / answer / ICE candidates **via le WebSocket** (rôle de **serveur de signalisation**).
5. Une fois la connexion P2P établie, la vidéo et l'audio transitent **directement entre navigateurs** (pas par le serveur).
6. Un chat textuel parallèle est disponible pendant la session (relayé par le serveur).
7. **Bonus partage d'écran :** un bouton remplace la piste vidéo caméra par la capture d'écran (via `getDisplayMedia`) en utilisant `RTCRtpSender.replaceTrack`.

**Concepts du cours :**
- **WebRTC** = protocole peer-to-peer pour audio/vidéo/données, directement entre navigateurs.
- **Signaling** : WebRTC ne dit pas *comment* échanger les offres — ici on utilise notre WebSocket.
- **STUN** (`stun.l.google.com:19302`) pour découvrir les adresses IP publiques.
- **ICE candidates** : les différents chemins réseau possibles entre les peers.
- **MediaStream / getUserMedia / getDisplayMedia** : APIs pour capturer caméra, micro, écran.
- **RTCPeerConnection / RTCRtpSender** : gestion des flux et pistes.

**Pourquoi en P2P et pas en relais serveur :** Le serveur est **seulement** utilisé pour la signalisation (échange des SDP/ICE). Une fois la connexion établie, les données circulent directement entre les navigateurs. Cela économise énormément de bande passante côté serveur.

### 6.6 Tableau des scores — Persistance SQLite

**Ce que ça fait :** chaque action est comptée dans la table `scores` :

| Action                       | Compteur           | Poids dans le total |
|------------------------------|--------------------|---------------------|
| Envoyer un message chat      | `messages_sent`    | x1                  |
| Recevoir une alerte seuil    | `alerts_received`  | x1                  |
| Rejoindre une session vidéo  | `video_sessions`   | x3                  |

Le classement se calcule à la volée : `total = messages_sent + alerts_received + video_sessions * 3`, trié décroissant.

**Concepts du cours :**
- Base de données relationnelle **SQLite** (un seul fichier `data.db`).
- `better-sqlite3` : API synchrone = code plus simple, parfait pour un projet local.
- Requêtes préparées (sécurité, protection contre l'injection SQL).
- Agrégation et tri SQL.

**Pourquoi SQLite :** zéro configuration, zéro serveur à lancer, un seul fichier, support SQL standard. Idéal pour un projet pédagogique et une démo locale.

---

## 7. API HTTP

Toutes les réponses sont en JSON. Les routes « protégées » nécessitent le cookie `pseudo`.

| Méthode | Route                      | Auth | Description                                           |
|---------|----------------------------|------|-------------------------------------------------------|
| POST    | `/api/login`               | ❌   | Crée / identifie un utilisateur `{ pseudo }`           |
| POST    | `/api/logout`              | ❌   | Supprime le cookie                                    |
| GET     | `/api/me`                  | ❌   | Retourne le pseudo courant (ou 401)                   |
| GET     | `/api/messages`            | ✅   | Historique des 50 derniers messages chat              |
| GET     | `/api/notifications`       | ✅   | Historique des 30 dernières notifs                    |
| POST    | `/api/notifications`       | ✅   | Envoie une notification `{ level, message }`          |
| GET     | `/api/scores`              | ✅   | Classement (top 20)                                   |
| GET     | `/api/users/online`        | ✅   | Liste des pseudos en ligne                            |
| GET     | `/api/dashboard/stream`    | ✅   | Flux SSE des mesures CPU/RAM                          |

---

## 8. Messages WebSocket

Tous sur `ws://localhost:3000/ws`. Le client doit avoir le cookie `pseudo` sinon la connexion est refusée.

**Client → Serveur :**

| `type`          | Payload                    | Effet                                         |
|-----------------|----------------------------|-----------------------------------------------|
| `chat`          | `{ content }`              | Diffuse le message à tous, persiste           |
| `rtc-join`      | —                          | Rejoint une room WebRTC                       |
| `rtc-signal`    | `{ signal: { sdp/candidate } }` | Relai SDP ou ICE au peer dans la room      |
| `rtc-chat`      | `{ content }`              | Chat textuel dans la session vidéo            |
| `rtc-leave`     | —                          | Quitte la room WebRTC                         |

**Serveur → Client :**

| `type`             | Payload                          | Description                              |
|--------------------|----------------------------------|------------------------------------------|
| `users`            | `[pseudo, ...]`                  | Liste actualisée des utilisateurs en ligne |
| `chat`             | `{ pseudo, content, created_at }`| Nouveau message chat                     |
| `notification`     | `{ id, level, message, created_at }` | Notification push                    |
| `rtc-joined`       | `{ roomId, peers }`              | Confirmation d'entrée en room            |
| `rtc-peer-joined`  | `{ pseudo }`                     | Un peer a rejoint                        |
| `rtc-peer-left`    | `{ pseudo }`                     | Un peer a quitté                         |
| `rtc-signal`       | `{ from, signal }`               | Signal WebRTC relayé                     |
| `rtc-chat`         | `{ from, content }`              | Chat vidéo                               |

---

## 9. Tester toutes les fonctionnalités

Ouvrir **deux onglets** sur `http://localhost:3000` (ou deux navigateurs), connectez-vous avec deux pseudos différents.

1. **Chat** : envoyer un message → visible instantanément dans l'autre onglet. Fermer et rouvrir → l'historique est rechargé.
2. **Liste en ligne** (sidebar) : affichage dynamique, mise à jour à chaque connexion/déconnexion.
3. **Dashboard** : onglet « Dashboard » → le CPU et la RAM varient toutes les 2 secondes, le graphique se met à jour, les valeurs passent en orange > 85 % et rouge > 95 %.
4. **Notifications** : ouvrir `http://localhost:3000/admin.html` (page admin cachée) → envoyer une notification → un toast apparaît chez tous les connectés. L'onglet Notifications de l'app affiche l'historique. Laisser tourner : les alertes auto-générées par le dashboard arrivent également.
5. **Visio** : onglet « Visio » dans les deux navigateurs → « Rejoindre » dans les deux → accepter la caméra → les deux flux s'affichent. Tester le chat, le partage d'écran, puis « Quitter ».
6. **Scores** : onglet « Scores » → classement actualisé toutes les 5 secondes. Envoyer des messages, rejoindre des sessions vidéo → les compteurs montent.

---

## 10. Dépannage (FAQ)

**Le port 3000 est déjà utilisé :**
```bash
PORT=3001 npm start
```

**La caméra ne s'active pas :**
- WebRTC exige soit `localhost`, soit HTTPS. Si vous accédez via une IP (ex. `192.168.x.x`), le navigateur bloquera `getUserMedia`.
- Vérifier les permissions dans les paramètres du navigateur.

**Je veux réinitialiser les données :** arrêter le serveur, supprimer le fichier `data.db` à la racine, relancer.

**Deux onglets dans le même navigateur et même pseudo :** c'est supporté — le pseudo reste « en ligne » tant qu'au moins un onglet est connecté.

**Erreur `Unknown argument: --experimental-sqlite` :** votre version de Node a déjà stabilisé `node:sqlite`. Retirer le flag dans `package.json` :
```json
"start": "node server/index.js"
```

**Erreur `Cannot find module 'node:sqlite'` :** votre Node est trop vieux (< 22). Mettre à jour Node.js vers la v22 ou v24.

---

## Auteur

Projet réalisé dans le cadre du module « Développement temps réel » — ESGI.

Pour l'explication détaillée du **code** (fichier par fichier, fonction par fonction), voir [`FONCTIONNEMENT.md`](./FONCTIONNEMENT.md).
