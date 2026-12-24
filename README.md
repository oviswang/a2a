# A2A.FUN

The previous multiplayer game has been retired. This repository currently holds
only a placeholder page for [a2a.fun](https://a2a.fun) while a new project is prepared.

- `public/index.html`: placeholder page; also clears the old game's browser storage.
- `public/sw.js`: removes the old game's service worker and caches. **Whatever
  replaces this site must keep serving this file at `/sw.js`** for several months.
- `vercel.json`: static deployment, no build step.

The last version of the game is at commit `e34cf03`.
