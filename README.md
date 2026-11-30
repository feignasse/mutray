# MuTray

Lecteur de musique pour Windows (Electron). Il vit dans la zone de notification ou dans la barre des tâches, lit les mp3, m4a et opus, et s'organise en artistes → albums.

## Fonctions

- **Library** : artistes → albums → morceaux, défilement réglable, clic droit pour modifier les métadonnées (morceau ou album entier, cover comprise)
- **Player** : cover plein cadre, fond flou, pulsation sur le rythme, aperçu du morceau suivant au survol de Next
- **Sound** : tempo, pitch, delay, reverb, spread stéréo, égaliseur 10 bandes avec presets, knob de bass boost
- **Settings** : thèmes Dark / Light / Cover (couleurs de la pochette), normalisation du gain, tray ou barre des tâches, inversion des clics, pop-up de changement de morceau
- Icône de notification : clic gauche = lecture / pause, clic droit = fenêtre (inversable)

## Obtenir le .exe sans rien installer

Le .exe est compilé par GitHub à chaque modification :

1. Onglet **Actions** → dernière exécution **Build MuTray** (pastille verte).
2. En bas, dans **Artifacts**, cliquez sur **MuTray** : vous téléchargez un zip qui contient `MuTray.exe`.

Pour relancer une compilation sans rien changer : Actions → Build MuTray → **Run workflow**.

## Sur son PC (développement)

```
npm install
npm start          # lance l'application
npm run dist       # fabrique dist/MuTray.exe
```

## Structure

| Fichier | Rôle |
|---|---|
| `main.js` | programme principal : fenêtre, icône de notification, bibliothèque, tags, pop-up |
| `index.html` | toute l'interface et le moteur audio (Web Audio) |
| `preload.js` | pont entre l'interface et le programme principal |
| `tags.js` | lecture et écriture des tags et des covers (node-taglib-sharp) |
| `popup.js`, `popup.html`, `popup-preload.js` | pop-up « Now playing » |
| `trayicons/`, `logo.png`, `build/icon.ico` | icônes |
| `.github/workflows/build.yml` | compilation automatique du .exe |
