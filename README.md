# MuTray (version Tauri / Rust)

Lecteur de musique dans la zone de notification de Windows : liste d'artistes → albums, onglet lecture avec pulsation sur le rythme, onglet « Sound » (tempo, pitch, delay, reverb, égaliseur). Formats : mp3, m4a, opus.

- **Clic gauche** sur l'icône : lecture / pause
- **Clic droit** : ouvre / ferme la fenêtre

## Obtenir le .exe (sans rien installer)

Le .exe est compilé automatiquement par GitHub :

1. Envoyez tous les fichiers de ce dossier dans le repo (voir plus bas).
2. Ouvrez l'onglet **Actions** du repo : le workflow **Build MuTray** démarre tout seul (≈ 5 à 10 min la première fois).
3. Quand la pastille devient verte, cliquez sur l'exécution, puis en bas, dans **Artifacts**, sur **MuTray** : vous téléchargez un zip qui contient `MuTray.exe`.

Pour relancer une compilation sans rien modifier : Actions → Build MuTray → **Run workflow**.

## Prérequis

Windows 10/11 avec WebView2 (déjà installé sur Windows 11).

## Structure

- `src/index.html` : l'interface (HTML/CSS/JS)
- `src-tauri/src/main.rs` : la partie Rust (icône de notification, fenêtre, analyse du dossier de musique, covers)
- `src-tauri/tauri.conf.json` : réglages de la fenêtre
- `.github/workflows/build.yml` : la compilation automatique
