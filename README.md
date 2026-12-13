# Undercover — Party Game

Real-time browser party game in the style of **Undercover** / Spyfall. Hosts spin up a room, share a 6-char code, players join with a nickname — no accounts. Most players get the **Civilian** word; one or two get the **Undercover** word (similar but different). Describe, vote, eliminate. Ships with pop-culture themes: **Anime, Baldur's Gate 3, Beasts & Myths, D&D, Fantasy, Harry Potter, League of Legends, LOTR, Magic: The Gathering, Pokémon**, plus **Cinema** and **Music**. The host can combine any number of themes, or pick **All Themes (Mix)**.

## Stack

- Node.js 20 + Express 4 + Socket.IO 4
- React 18 + Vite (built into `public/`, served by Express)
- In-memory room state (no DB, no addons)

## Local development

```bash
npm install
npm --prefix client install
npm run dev            # runs server on :3001 and Vite dev server on :5173 with proxy
# open http://localhost:5173
```

Or run production-style locally:

```bash
npm install
npm run build          # builds client into public/
npm start              # single process on :3001
# open http://localhost:3001
```

Test with **3 browser windows** (use incognito to avoid session-storage collisions): one host, two players.

## Deploy to Render

Push the repo to GitHub, then in the [Render dashboard](https://dashboard.render.com/) pick **New → Blueprint** and point it at the repo. Render reads `render.yaml` and provisions a single web service — no addons, no env vars required.

Build command: `npm install && npm run build` (builds the React client into `public/`).
Start command: `npm start` (runs `node server/index.js`).
Health check: `/api/health`.

## Adding a theme

Drop a new file into `themes/` following this schema — it's auto-loaded on boot. Each `pair` is a symmetric two-word array; the server randomly decides per game which word goes to the civilians and which to the undercover, so ordering inside the array doesn't matter:

```json
{
  "id": "star_wars",
  "name": "Star Wars",
  "pairs": [
    ["Luke Skywalker", "Anakin Skywalker"],
    ["Lightsaber", "Blaster"]
  ]
}
```

## Game rules

- 3–20 players per room.
- Host picks one or more themes (word pairs are drawn from all selected themes) and the undercover count (1–3). Undercovers must be a strict minority (1 for 3–4 players, up to 2 for 5–6, up to 3 for 7+); if the host doesn't pick, it defaults to 1, or 2 with 7+ players.
- Each game: server picks a fresh word pair (no repeats in a room until the theme is exhausted) and assigns roles secretly. Words and roles stay the same for the whole game. Each round, players describe their word in a random speaking order.
- Host clicks **Start Voting**; every alive player casts a secret vote; highest-voted player is eliminated and their role revealed. A tie triggers one runoff between the tied players (or a full revote if everyone is tied); a second tie eliminates nobody.
- Disconnected players keep their seat for 30 seconds in the lobby (`DISCONNECT_GRACE_MS`), and for the whole game once it has started. If the host stays away longer than that mid-game, the host role passes to a connected player.
- **Civilians win** when all undercovers are eliminated. **Undercovers win** when alive undercovers ≥ alive civilians.
- Ties re-vote among tied players; a second tie skips the elimination.
