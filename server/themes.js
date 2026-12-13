const fs = require('fs');
const path = require('path');

const THEMES_DIR = path.join(__dirname, '..', 'themes');
const ALL_ID = 'all';

let themes = [];
let themesById = new Map();

function loadThemes() {
  themes = [];
  themesById = new Map();
  const files = fs.readdirSync(THEMES_DIR).filter((f) => f.endsWith('.json'));
  for (const file of files) {
    const raw = fs.readFileSync(path.join(THEMES_DIR, file), 'utf8');
    let data;
    try {
      data = JSON.parse(raw);
    } catch (err) {
      console.error(`[themes] failed to parse ${file}:`, err.message);
      continue;
    }
    if (!data.id || !data.name || !Array.isArray(data.pairs) || data.pairs.length === 0) {
      console.error(`[themes] ${file} is missing id/name/pairs`);
      continue;
    }
    themes.push(data);
    themesById.set(data.id, data);
  }
  themes.sort((a, b) => a.name.localeCompare(b.name));
  if (themes.length > 0) {
    const allPairs = themes.flatMap((t) => t.pairs);
    const allTheme = { id: ALL_ID, name: 'All Themes (Mix)', pairs: allPairs };
    themes.unshift(allTheme);
    themesById.set(allTheme.id, allTheme);
  }
  console.log(`[themes] loaded ${themes.length}: ${themes.map((t) => t.name).join(', ')}`);
}

function list() {
  return themes.map((t) => ({ id: t.id, name: t.name, pairCount: t.pairs.length }));
}

function getById(id) {
  return themesById.get(id) || null;
}

// Keep only known theme ids, without repeats. Picking "all" replaces any other choice.
function normalizeIds(ids) {
  if (!Array.isArray(ids)) return [];
  const known = [...new Set(ids.filter((id) => typeof id === 'string' && themesById.has(id)))];
  return known.includes(ALL_ID) ? [ALL_ID] : known;
}

// The real themes behind a selection ("all" expands to every theme).
function resolve(ids) {
  const selected = normalizeIds(ids);
  if (selected.includes(ALL_ID)) return themes.filter((t) => t.id !== ALL_ID);
  return selected.map((id) => themesById.get(id));
}

// Pick a random pair from the selected themes, avoiding pairs already played.
// `usedKeys` holds "themeId:index" keys; once every pair of the selection has
// been played, those keys are cleared and the pool starts over.
function pickPairFrom(ids, usedKeys = new Set()) {
  const pool = [];
  for (const theme of resolve(ids)) {
    for (let i = 0; i < theme.pairs.length; i++) pool.push({ theme, index: i, key: `${theme.id}:${i}` });
  }
  if (pool.length === 0) return null;
  let available = pool.filter((entry) => !usedKeys.has(entry.key));
  if (available.length === 0) {
    for (const entry of pool) usedKeys.delete(entry.key);
    available = pool;
  }
  const pick = available[Math.floor(Math.random() * available.length)];
  const pair = pick.theme.pairs[pick.index];
  const [w1, w2] = Array.isArray(pair) ? pair : [pair.civilian, pair.undercover];
  const flip = Math.random() < 0.5;
  return {
    key: pick.key,
    themeId: pick.theme.id,
    civilian: flip ? w2 : w1,
    undercover: flip ? w1 : w2,
  };
}

loadThemes();

module.exports = { list, getById, normalizeIds, resolve, pickPairFrom, loadThemes, ALL_ID };
