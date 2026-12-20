# Méli-Mélo

Jeu multijoueur en ligne à plusieurs modes : **Disguise**, **Prop Hunt** et **Murder**.

- `index.html` : le jeu (Three.js).
- `server.js` : sert le jeu et relaie les joueurs d'un même salon (WebSocket `/ws`).
- `avatars/` : personnages Microsoft Rocketbox (licence MIT, voir `avatars/LICENSE-Rocketbox.txt`).

## Lancer en local

```bash
npm install
npm start
```

Puis ouvre http://localhost:10000 dans deux onglets.

## Render

Service web Node : build `npm install`, start `npm start` (voir `render.yaml`).
