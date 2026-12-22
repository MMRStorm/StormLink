# StormLink — Audio Bidirectionnel Android ↔ PC + Contrôles Musique Discord

[![CI](https://github.com/MMRStorm/StormLink/actions/workflows/ci.yml/badge.svg)](https://github.com/MMRStorm/StormLink/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/MMRStorm/StormLink)](https://github.com/MMRStorm/StormLink/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**StormLink** est un pont audio **bidirectionnel** en temps réel entre un téléphone Android et un PC Windows, avec un mini-lecteur **BetterDiscord** intelligent :

- **Tel → PC (tout audio)** : streame n'importe quelle app Android (YouTube Music, Spotify, TikTok, jeux, navigateur…) vers le PC en Wi-Fi direct ou 5G via **WebRTC P2P chiffré** (`Opus 128 kbps` + fallback `IMA-ADPCM` + tampon anti-coupures configurable `60–1000 ms`).
- **PC → Tel (solo)** : récupère tout le son système Windows (`WASAPI loopbackWithMute`) et l'envoie uniquement vers le téléphone (PC mis en muet automatiquement) pour écouter son PC avec ses écouteurs Bluetooth/filaires.
- **Partagé à 2 (PC + Tel)** : diffuse **le même son en même temps sur le PC et sur le téléphone** (`WASAPI loopback`), idéal pour regarder une vidéo ou écouter de la musique à deux avec deux casques/enceintes.
- **Mini-lecteur BetterDiscord multi-plateformes (`StormLinkControls.plugin.js`)** : s'active automatiquement pour les lecteurs de musique (**YouTube Music, ReVanced, Metrolist, Spotify, Deezer, SoundCloud, Apple Music, Tidal, Qobuz, Poweramp, VLC…**), masque les vidéos/réseaux sociaux sur Discord tout en laissant le son jouer sur le PC, et propose la **file d'attente**, des **raccourcis playlists / recherche**, l'accent dynamique pochette, les paroles synchronisées (LRCLIB) et le statut Discord local.
- **Auto-updater Android 1 clic** : vérifie automatiquement les nouvelles versions sur GitHub Releases, télécharge l'APK signé et l'installe par-dessus sans perdre la configuration.
- **Wi-Fi plug-and-play (zéro serveur requis)** : au premier lancement, `StormLink PC` génère automatiquement une clé d'appairage — il suffit de scanner le QR Code depuis le téléphone.

## Téléchargement direct (GitHub Releases)
- **[Dernière release →](https://github.com/MMRStorm/StormLink/releases/latest)** (`StormLink-vX.Y.Z.apk` signé, `StormLink-PC-vX.Y.Z-portable.exe`, `StormLinkControls.plugin.js`).

## Aperçu

| Mini-lecteur BetterDiscord | StormLink PC (3 modes) | Appairage QR Code |
| :---: | :---: | :---: |
| ![Mini-lecteur BetterDiscord](docs/assets/discord-miniplayer-demo.png) | ![StormLink PC](docs/assets/pc-agent-demo.png) | ![Appairage QR Code](docs/assets/pc-agent-qr.png) |

## Contenu du projet

| Dossier | Rôle |
| :--- | :--- |
| `pc-agent/` | Application Windows v2.3 (Electron 35 sandboxé, interface sombre émeraude, auto-updater GitHub Releases avec vérification SHA-256 + synchro plugin BetterDiscord, sélecteur 3 modes en 1 clic, capture audio Windows WASAPI loopback, tampon anti-coupures `60–1000 ms`, clé auto-générée + QR Code, LAN direct `:26539`, API BetterDiscord `:26538`, tests E2E) |
| `android-app/` | Application Android Kotlin v2.2 (`io.github.mmrstorm.stormlink`, `minSdk 29`, interface sombre émeraude, edge-to-edge safe area, détection média renforcée + fallback notifications compatible ROMs OEM agressives et lecteurs moddés, lecteur audio PC Opus/ADPCM, auto-updater GitHub Releases) |
| `discord-plugin/` | Plugin BetterDiscord `StormLinkControls.plugin.js` v2.1.1 (filtrage lecteurs musique uniquement + support des lecteurs moddés, file d'attente, raccourcis playlists, paroles synchronisées, statut Discord local) |
| `signal-server/` | Serveur de signalisation WebSocket ultra-léger **optionnel** (Node 20+, port `8090`, `MemoryMax=80M`) + relais bidirectionnel CGNAT pour la 5G / hors Wi-Fi (VPS, Docker, NAS ou mini-PC) |

## Installation rapide

### 1. Application PC (`pc-agent/`)
```powershell
cd pc-agent
npm install
npm start          # ou double-clic sur start-stormlink.vbs
npm run test:e2e   # vérifie preload sandboxé, clé auto, QR Code, slider buffer et 3 modes
npm run build:win  # génère StormLink PC portable
```
Clique **QR Code** dès l'ouverture — aucune configuration manuelle nécessaire en Wi-Fi local.

### 2. Application Android (`android-app/`)
1. Installe `StormLink-vX.Y.Z.apk` depuis la Release GitHub (les futures mises à jour se font en 1 clic directement dans l'application).
2. Autorise l'**Accès aux notifications** pour la détection des morceaux et contrôles musique.
   - *Android 13+ (si « Paramètre restreint » s'affiche)* : appui long sur l'icône **StormLink** → **Infos sur l'appli** → menu `⋮` (ou bas de page selon la ROM) → **Autoriser les paramètres restreints**, puis réactive l'accès aux notifications.
3. Scanne le QR Code affiché dans **StormLink PC**, puis choisis le mode en 1 clic :
   - **Tel → PC** (Audio + Contrôles Discord)
   - **PC → Tel** (Écouter le PC sur le téléphone, solo)
   - **Partagé à 2** (Même son sur le PC et le téléphone en même temps)
   - **Contrôles musique seuls (Discord)**

### 3. Plugin BetterDiscord (`discord-plugin/StormLinkControls.plugin.js`)
Copie `discord-plugin/StormLinkControls.plugin.js` dans `%APPDATA%\BetterDiscord\plugins\` et active-le dans **Discord → Paramètres → Plugins** (URL par défaut `http://127.0.0.1:26538`).

### 4. (Optionnel — uniquement pour la 5G / hors Wi-Fi) `signal-server/`
Déploie sur n'importe quel serveur Node 20+ (VPS, Docker, NAS ou mini-PC) :
1. Copie `signal-server/` dans `/opt/stormlink-signal` et crée `.env` depuis `.env.example` avec `SIGNAL_SECRET` généré via `openssl rand -hex 32`.
2. Lance `npm install --omit=dev` puis active `stormlink-signal.service` (port `8090`).
3. Expose-le en `wss://...` via reverse proxy ou tunnel HTTPS, puis renseigne cette URL et le même `SIGNAL_SECRET` dans **StormLink PC** et scanne le nouveau QR Code.

## Confidentialité & Marques tierces
- **Confidentialité & réseau** : StormLink ne contient aucune télémétrie, aucun analytics ni cookie. Les flux audio, clés d'appairage et préférences restent localement sur vos appareils (Wi-Fi direct P2P chiffré). Le serveur `signal-server/` est strictement optionnel et auto-hébergé par l'utilisateur.
- **Marques tierces** : StormLink est un projet indépendant non affilié, non sponsorisé et non approuvé par Google (YouTube Music / Android), Spotify, Deezer, Discord, BetterDiscord ou Microsoft (Windows).
- **Licences tierces** : voir [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Licence
Distribué sous licence [MIT](LICENSE).
