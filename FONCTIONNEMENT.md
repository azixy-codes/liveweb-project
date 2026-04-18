# FONCTIONNEMENT — Explication détaillée du code

Ce document décrit **comment le code fonctionne** et **pourquoi il est écrit ainsi**. Il complète le `README.md` (qui explique comment installer et utiliser le projet).

> À lire avec le code ouvert en parallèle. Les références de lignes sont approximatives (elles bougent avec les éditions).

---

## Table des matières

1. [Vue d'ensemble](#1-vue-densemble)
2. [Flux d'un utilisateur du début à la fin](#2-flux-dun-utilisateur-du-début-à-la-fin)
3. [Serveur — `server/db.js`](#3-serveur--serverdbjs)
4. [Serveur — `server/index.js`](#4-serveur--serverindexjs)
5. [Client — `public/js/app.js`](#5-client--publicjsappjs)
6. [Client — `public/js/chat.js`](#6-client--publicjschatjs)
7. [Client — `public/js/dashboard.js`](#7-client--publicjsdashboardjs)
8. [Client — `public/js/notifications.js`](#8-client--publicjsnotificationsjs)
9. [Client — `public/js/scores.js`](#9-client--publicjsscoresjs)
10. [Client — `public/js/video.js`](#10-client--publicjsvideojs)
11. [Choix de conception](#11-choix-de-conception)

---

## 1. Vue d'ensemble

L'architecture globale :

```
Navigateur (onglet)                     Serveur Node.js
┌────────────────────┐                 ┌──────────────────────┐
│  index.html        │                 │                      │
│  app.html          │ ── HTTP ──────► │  Express             │
│  js/* (modules)    │                 │   ↳ routes /api/*    │
│                    │                 │   ↳ fichiers static  │
│  WebSocket ─────── │ ◄──────────────►│  WebSocketServer     │
│  EventSource ───── │ ◄────────────── │  SSE /dashboard      │
│                    │                 │                      │
│  RTCPeerConnection │ ◄──── P2P ────► │  (juste signaling)   │
└────────────────────┘                 │                      │
                                       │  SQLite (data.db)    │
                                       └──────────────────────┘
```

Trois canaux de communication :

- **HTTP classique** (Express) : login, historiques (chat, notifs), scores.
- **WebSocket** : chat, liste en ligne, notifications push, signaling WebRTC.
- **SSE** : télémétrie CPU/RAM.
- **WebRTC** : flux audio/vidéo P2P, le serveur n'est là que pour le signaling.

---

## 2. Flux d'un utilisateur du début à la fin

1. L'utilisateur ouvre `/` → `index.html` affiche le formulaire.
2. Il saisit son pseudo → `POST /api/login` → cookie `pseudo` posé.
3. Redirection vers `/app.html`.
4. `app.js` démarre :
   - appelle `/api/me` (vérifie la session),
   - ouvre une connexion **WebSocket** sur `/ws`,
   - appelle les fonctions `initChat()`, `initDashboard()`, `initNotifications()`, `initScores()`, `initVideo()` (définies dans les modules respectifs).
5. Chaque module s'abonne aux messages WebSocket qui l'intéressent via `WL.on('chat', callback)`.
6. Le serveur maintient :
   - `onlineUsers: Map<pseudo, Set<WebSocket>>` — pour savoir qui est connecté,
   - `sseClients: Set<client>` — pour diffuser la télémétrie,
   - `rtcRooms: Map<roomId, [peers]>` — pour placer les utilisateurs à 2 dans les rooms WebRTC.

---

## 3. Serveur — `server/db.js`

Initialise SQLite et crée 4 tables si elles n'existent pas :

- `users (id, pseudo UNIQUE, created_at)` — simple registre.
- `messages (id, pseudo, content, created_at)` — historique du chat.
- `notifications (id, level, message, created_at)` — historique des notifs.
- `scores (pseudo PK, messages_sent, alerts_received, video_sessions)` — compteurs.

**Pourquoi `node:sqlite` (module natif Node 22+) :** API **synchrone** (`DatabaseSync`), aucune dépendance externe, aucune compilation native. Pas besoin de Python ni de build-tools Windows. Le code reste linéaire et lisible. Sous Node 22/23/24 c'est encore un module expérimental, d'où le flag `--experimental-sqlite` dans les scripts npm.

**API utilisée :** `db.prepare(sql).run(...)`, `.get(...)`, `.all(...)`, `db.exec(sql)`. Quasiment identique à `better-sqlite3`, à une différence près : `run()` retourne `lastInsertRowid` comme **BigInt**, d'où le `Number(...)` quand on l'utilise.

**`journal_mode = WAL`** : active le mode Write-Ahead Logging. Un seul écrivain à la fois, plusieurs lecteurs en parallèle, meilleures perfs sur petits projets.

---

## 4. Serveur — `server/index.js`

Le fichier est organisé en **blocs clairement séparés par des commentaires `// ---------- NOM ----------`**. Voici le rôle de chaque bloc :

### 4.1 Initialisation

```js
const app = express();
const server = http.createServer(app);
app.use(express.json());
app.use(cookieParser());
app.use(express.static(path.join(__dirname, '..', 'public')));
```

On crée un serveur HTTP explicite (`http.createServer`) parce qu'on attache à la fois Express **et** le WebSocket dessus. `express.static` sert les fichiers du dossier `public/` directement (HTML, CSS, JS).

### 4.2 Auth — `POST /api/login`, `requireAuth`, `/api/me`

- Le pseudo est validé par regex `/^[a-zA-Z0-9_-]{2,20}$/`.
- On insère le user dans `users` (sauf s'il existe déjà) + on initialise une ligne `scores`.
- On pose un cookie `pseudo` (durée 24 h). `httpOnly: false` pour pouvoir éventuellement le lire côté JS (non utilisé ici, mais pratique pour debug).
- `requireAuth` est un middleware Express qui bloque l'accès aux routes si le cookie est absent.

### 4.3 Messages, notifications, scores

Trois routes `GET` renvoient simplement des `SELECT` SQL :

```js
db.prepare('SELECT ... ORDER BY id DESC LIMIT 50').all()
```

La route `POST /api/notifications` fait deux choses :
1. **Persiste** la notif en base,
2. Appelle `broadcast({ type: 'notification', data: ... })` pour la pousser à tous les clients WebSocket.

La route `GET /api/scores` calcule le total directement en SQL :
```sql
SELECT pseudo, messages_sent, alerts_received, video_sessions,
       (messages_sent + alerts_received + video_sessions * 3) AS total
FROM scores ORDER BY total DESC LIMIT 20
```

### 4.4 SSE Dashboard — `/api/dashboard/stream`

C'est **le bloc à bien comprendre** pour expliquer SSE :

```js
res.writeHead(200, {
  'Content-Type': 'text/event-stream',   // ← indique à l'E navigateur qu'on ouvre un flux SSE
  'Cache-Control': 'no-cache',           // ← surtout ne pas cacher
  'Connection': 'keep-alive'             // ← laisser la connexion ouverte
});
res.write('retry: 3000\n\n');            // ← reconnect auto 3s si coupé
```

Le client (`EventSource`) reçoit ensuite chaque ligne `data: {...}\n\n` comme un événement.

Toutes les 2 s, un `setInterval` :
1. génère `{ cpu, ram, ts }` (fonction `generateMetrics()`),
2. écrit le payload à tous les clients SSE,
3. si seuil dépassé (CPU > 85 ou RAM > 85) **et** pas d'alerte dans les 10 dernières secondes → insère une notif + broadcast WS + incrémente `alerts_received` pour chaque user online.

**Pourquoi un anti-spam (10 s) :** sans ça, les seuils restent dépassés pendant plusieurs cycles de 2 s et on enverrait une alerte toutes les 2 s. On aurait 30 notifs en 1 minute.

### 4.5 WebSocket `/ws`

**À la connexion :**
```js
const cookie = req.headers.cookie || '';
const match = cookie.match(/pseudo=([^;]+)/);
```
Le navigateur envoie **automatiquement le cookie** lors du handshake WebSocket (c'est la même origine). On récupère le pseudo directement, pas besoin d'envoyer un message d'authentification.

Puis on ajoute le socket à `onlineUsers` et on rediffuse la liste (`sendOnlineList`).

**À la réception d'un message :** on `JSON.parse` puis `switch` sur `msg.type`.

| `type`       | Action serveur                                                                 |
|--------------|--------------------------------------------------------------------------------|
| `chat`       | INSERT en base + incScore + broadcast à tous                                   |
| `rtc-join`   | Cherche une room avec < 2 persons, sinon crée, met le socket dedans             |
| `rtc-signal` | Relaye `offer`/`answer`/`candidate` à tous les autres peers de la room         |
| `rtc-chat`   | Relaye le message aux peers de la room                                         |
| `rtc-leave`  | Appelle `leaveRoom(ws)`                                                        |

**À la déconnexion (`close`) :** retire le socket de la map online et de la room WebRTC, rediffuse la liste online.

### 4.6 Broadcast

```js
function broadcast(msg) {
  const data = JSON.stringify(msg);
  for (const sockets of onlineUsers.values()) {
    for (const ws of sockets) {
      if (ws.readyState === ws.OPEN) ws.send(data);
    }
  }
}
```

On itère tous les sockets connus et on envoie. Le check `readyState === OPEN` évite les erreurs si un socket est en train de se fermer.

### 4.7 Rooms WebRTC

C'est une `Map<roomId, [{ pseudo, ws }, ...]>`. L'algorithme de placement est volontairement naïf :
1. Parcourir les rooms existantes,
2. Prendre la 1ère qui a moins de 2 personnes,
3. Si aucune trouvée → créer une nouvelle room avec un id aléatoire.

**Limitations assumées** (énoncé = 1-to-1) :
- Pas de choix manuel de room,
- Pas de mise en relation par pseudo.

Suffisant pour la démo à 2 personnes.

---

## 5. Client — `public/js/app.js`

Le **module central**. Il :

1. **Vérifie la session** via `/api/me`. Si 401 → redirect vers `/`.
2. **Configure la navigation par onglets** (`setupTabs`).
3. **Ouvre une unique connexion WebSocket** partagée entre tous les modules.
4. Expose un **mini système de pub/sub** :
   ```js
   WL.on('chat', callback)   // s'abonne à un type de message
   WL.send({ type, ... })    // envoie sur le WebSocket
   ```
   Chaque module (`chat.js`, `notifications.js`, `video.js`, …) s'abonne à ses types.

5. Gère les **toasts de notification** (`showToast`) : quand un `{ type: 'notification' }` arrive, on affiche un petit encart en haut à droite qui disparait après 5 s, avec la couleur selon le niveau.

6. Gère la **liste des utilisateurs en ligne** (`updateOnlineList`) quand `{ type: 'users' }` arrive.

7. Reconnecte automatiquement le WebSocket en cas de coupure (backoff 2 s).

**Exports globaux (`WL.*`)** : le choix a été fait de ne pas utiliser de modules ES (`import/export`) pour garder le projet le plus simple possible — tous les scripts se partagent l'objet global `WL`, ce qui est suffisant à cette échelle et facile à expliquer.

---

## 6. Client — `public/js/chat.js`

```js
async function initChat() {
  // 1. Charge l'historique
  const msgs = await (await fetch('/api/messages')).json();
  msgs.forEach(appendMessage);

  // 2. S'abonne aux messages live
  WL.on('chat', appendMessage);

  // 3. Soumission du formulaire → envoi WebSocket
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    WL.send({ type: 'chat', content: input.value.trim() });
    input.value = '';
  });
}
```

**Point important :** le client **n'ajoute pas** son propre message à la liste au moment de l'envoi. Il attend que le serveur le renvoie via `WL.on('chat', ...)`. C'est la **source de vérité** : on affiche ce que le serveur a accepté, ce qui évite les messages fantômes si la connexion coupe juste après l'envoi.

Chaque message est **échappé via `escapeHtml`** pour éviter l'injection XSS (`<script>` dans un pseudo ou un contenu).

---

## 7. Client — `public/js/dashboard.js`

Crée un graphique Chart.js (type line) avec deux datasets (CPU et RAM). Ouvre un `EventSource` sur `/api/dashboard/stream`. À chaque `onmessage` :
1. Met à jour les deux gros chiffres (CPU / RAM) + classe CSS (`warn` ou `crit`).
2. Ajoute un point au graphique, supprime le plus ancien si plus de 30 points.
3. `chart.update('none')` : pas d'animation → rendu rapide.

Le graphe se comporte comme un **défilement** (30 points glissants ≈ 1 minute d'historique visuel).

---

## 8. Client — `public/js/notifications.js`

- **Historique** : `GET /api/notifications` et on ajoute chaque notif en haut de la liste.
- **Temps réel** : `WL.on('notification', prepend)` — les nouvelles notifs s'ajoutent en haut.
- **Formulaire admin** : POST sur `/api/notifications`. On ne remet pas nous-même la notif dans la liste — on attend le broadcast WebSocket (même principe que le chat).

Les trois niveaux ont des couleurs différentes via les classes CSS `.notif.info` / `.warning` / `.critical`.

---

## 9. Client — `public/js/scores.js`

Très simple : `GET /api/scores`, génère les lignes du tableau. Les 3 premiers ont un cercle coloré (or, argent, bronze) via CSS `tr:nth-child`. Rafraîchissement auto toutes les 5 s **si l'onglet Scores est actif** (pour ne pas poller en permanence).

---

## 10. Client — `public/js/video.js`

C'est le module le plus technique. Le cycle complet d'une session :

```
┌──────────┐   rtc-join        ┌────────┐   rtc-peer-joined   ┌──────────┐
│ Client A │ ────────────────► │ Server │ ───────────────────► │ Client B │
└──────────┘                   └────────┘                     └──────────┘
     │                                                              │
     │        createOffer() + setLocalDescription                   │
     │────────── rtc-signal {sdp: offer} ─────────────────────────►│
     │                                                              │
     │       setRemoteDescription + createAnswer + setLocalDesc     │
     │◄─────────── rtc-signal {sdp: answer} ───────────────────────│
     │                                                              │
     │◄──────── rtc-signal {candidate} (x plusieurs) ─────────────►│
     │                                                              │
     │═══════════════ flux vidéo/audio P2P ═══════════════════════►│
```

### 10.1 Détails clés

**Décision de qui envoie l'offer :**
```js
isInitiator = msg.peers && msg.peers.length > 0;
```
Quand on rejoint, le serveur nous dit quels peers étaient déjà là. S'il y en a, **c'est à nous d'envoyer l'offer**. Si on est arrivé en premier, on attend.

**`setupPeer()`** crée la `RTCPeerConnection` et attache :
- `pc.addTrack(track, stream)` pour chaque piste du `localStream`.
- `pc.onicecandidate` → envoie chaque candidate au serveur (qui le relaie).
- `pc.ontrack` → attache le flux distant à `remoteVideo`.

**Réception d'un signal** : selon qu'il contient un `sdp` ou un `candidate`, on fait les bons appels. Si c'est une `offer`, on génère une `answer` dans la foulée.

**Partage d'écran** : `replaceTrack` est une méthode élégante qui **ne recrée pas la RTCPeerConnection**. On remplace juste la piste vidéo en place. Quand l'utilisateur stoppe le partage depuis le navigateur (bouton natif Chrome), l'évènement `onended` de la piste remet la caméra automatiquement.

**`leaveRoom`** libère toutes les ressources : ferme la peer-connection, stoppe tous les tracks (important pour que la LED caméra s'éteigne), notifie le serveur.

### 10.2 STUN et non TURN

On utilise seulement un serveur STUN public (`stun.l.google.com:19302`). Cela fonctionne dans 80-90 % des cas (même réseau ou réseaux compatibles). Un serveur **TURN** (relai complet) serait nécessaire pour les réseaux restrictifs, mais ça sort du cadre du projet.

---

## 11. Choix de conception

### Pourquoi tout dans un seul `server/index.js` ?

Le projet est pédagogique. Le découper en 10 fichiers `routes/auth.js`, `ws/chat.js`, `middlewares/*.js` compliquerait la lecture sans gain réel à cette échelle. Les blocs commentés (`AUTH`, `SSE DASHBOARD`, `WEBSOCKET`) servent de table des matières naturelle. En prod réelle, on découperait.

### Pourquoi pas de build tool (Webpack, Vite) ?

L'énoncé encourage la simplicité. Le code JS est chargé par `<script>` direct. Ça rend le projet **inspectable en 1 clic** dans l'onglet Sources du navigateur, parfait pour une démo.

### Pourquoi un WebSocket unique au lieu de plusieurs ?

On pourrait avoir un socket `/chat` et un socket `/rtc`. Mais ça double les connexions et la logique de reconnexion. Un seul socket avec `msg.type` comme discriminateur suffit.

### Pourquoi SSE pour le dashboard et pas WebSocket ?

Le dashboard est **strictement descendant** (serveur → client). SSE a :
- une API client plus simple (`EventSource.onmessage`),
- une reconnexion automatique native,
- pas besoin de gestion d'upgrade.

Utiliser WebSocket serait surdimensionné.

### Pourquoi SQLite et pas MongoDB / Postgres ?

Un fichier unique, aucun démon à lancer, requêtes SQL standard. Plus simple à distribuer et démontrer. Les volumes sont minuscules.

### Pourquoi un cookie pseudo sans mot de passe ?

L'énoncé demande explicitement : « Chaque utilisateur se connecte avec un pseudo. » Pas d'authentification sérieuse attendue. Un cookie simple = la session la plus directe, et il passe automatiquement dans le handshake WebSocket, ce qui nous évite un message d'authentification custom au-dessus du socket.

### Sécurité minimale mise en place

- **XSS** : tout contenu utilisateur est passé dans `escapeHtml` avant injection dans le DOM.
- **Injection SQL** : toutes les requêtes utilisent **`db.prepare(...)` + `.run(values)`** (paramétrées, jamais de concat).
- **Taille des messages** : limitée à 500 caractères côté serveur.
- **Validation pseudo** : regex stricte.

### Ce qui n'est **pas** couvert (volontairement)

- Authentification forte (mots de passe, 2FA).
- Salons / DM / rooms chat.
- Modération / blocage.
- Limites de débit (rate limiting).
- Scaling multi-instance (un seul process = source de vérité).
- Serveur TURN.

Tout cela serait nécessaire en production mais dépasse le cadre du module.
