# CampusSave Web

Interface React pour les étudiants, les commerçants et les administrateurs. Les données et les autorisations proviennent de l’API CampusSave.

## Démarrage local

Avec Node.js 22 compatible Vite 8, lancer depuis ce dossier :

```powershell
npm ci
npm run dev -- --port 5173 --strictPort
```

Ouvrir http://localhost:5173. Les appels `/api` partent vers la même origine et Vite les relaie vers le backend (http://127.0.0.1:5000, voir `vite.config.js`). Les variables disponibles sont décrites dans `.env.example`. Les variables `VITE_*` sont publiques une fois compilées.

## Environnements

- **Développement local** : `npm run dev`. Seuls `localhost` et `127.0.0.1` sont acceptés.
- **Démonstration distante (Cloudflare Quick Tunnel)** : lancer le backend, puis Vite, puis `cloudflared tunnel --url http://127.0.0.1:5173`. Vite lit le nom du tunnel auprès de cloudflared (`127.0.0.1:20241/quicktunnel`) et n’autorise que ce domaine-là. Si le tunnel est relancé avec un nouveau nom, Vite redémarre tout seul. Le backend reste sur la machine : les visiteurs passent par `https://<tunnel>/api`, relayé par Vite. Un autre domaine `*.trycloudflare.com` est refusé (403).
- **Production** : `npm run build` avec `VITE_API_URL=https://<backend>` ; le dossier `dist` est servi par un vrai hébergement, jamais par le serveur de développement. Le backend doit alors autoriser l’origine du site dans sa configuration CORS.

Le paiement DHMAD Sandbox redirige vers `DHMAD_REDIRECT_URL` (backend). Pour une démonstration distante, cette adresse doit être celle du tunnel et figurer dans la liste des URL autorisées du tableau de bord DHMAD.

Le paiement web nécessite que `GET /api/payments/config` retourne `mode: "mock"`. Le scanner de retrait requiert un contexte sécurisé et une caméra autorisée. La saisie manuelle du code est disponible dans le même écran. Campus Radar permet de rechercher au centre de la carte ou par latitude et longitude.

## Vérifications

```powershell
npm run lint
npm test
npm run build
```

Les tests Vitest simulent l’API. Ils peuvent être exécutés sans compte CampusSave ni accès à Firebase.
