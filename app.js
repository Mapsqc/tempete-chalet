import { loginScene } from './scene.js';

// La tempête chez l'oncle Réal — appli des joueurs.
// Tout le contenu est chiffré dans data.json : un code de joueur ouvre sa fiche,
// un code d'étape (dit à voix haute par les game masters) ouvre l'étape.
//
// Onglets : #profil (ta fiche), #jeu (l'avancement de la partie),
// #animation (game masters seulement). Une étape précise : #jeu-r2.

const STORAGE_KEY = 'tempete.v1';
const ERROR_LOGIN = "Ce code n'existe pas. Vérifie l'orthographe.";
const ERROR_STAGE = 'Ce code ne débloque rien. Vérifie avec les game masters.';
const ERROR_LOAD = 'Impossible de charger le jeu. Vérifie ta connexion et réessaie.';

const app = document.getElementById('app');
const enc = new TextEncoder();
const dec = new TextDecoder();
const keyCache = new Map();

const state = {
  data: null,
  charCode: null,
  profile: null,
  stages: {},      // id -> { code, text, personal, gm }
  accuse: null,   // suspect choisi à l'accusation
  locked: false,  // une fois verrouillé, le choix ne change plus
};

// ---------- Icônes (SVG, couleur héritée du texte) ----------
const ICON_PATHS = {
  profil: '<circle cx="12" cy="8" r="4"/><path d="M4 20c1.5-4 4.5-6 8-6s6.5 2 8 6"/>',
  jeu: '<circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5"/>',
  animation: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V3h6v1M9 10h6M9 14h6M9 18h3"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  check: '<path d="m5 12 5 5 9-10"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
};

function icon(name) {
  return `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[name]}</svg>`;
}

// ---------- Utilitaires ----------
// Doit rester identique à normalize() dans src/build.mjs.
function normalize(code) {
  return code.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function fromB64(text) {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function inline(text) {
  return escapeHtml(text).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
}

function initials(name) {
  return name.split(/[\s-]+/).map((part) => part[0]).join('').slice(0, 2).toUpperCase();
}

// Mini-markdown : ## titre, - liste, > citation, !! encadré, **gras**.
function md(src) {
  if (!src) return '';
  const out = [];
  let para = [], list = [], quote = [];
  const flushPara = () => { if (para.length) out.push(`<p>${para.join('<br>')}</p>`); para = []; };
  const flushList = () => { if (list.length) out.push(`<ul>${list.map((li) => `<li>${li}</li>`).join('')}</ul>`); list = []; };
  const flushQuote = () => {
    if (!quote.length) return;
    const paragraphs = quote.join('\n').split(/\n\s*\n/).map((p) => `<p>${p.split('\n').map(inline).join('<br>')}</p>`);
    out.push(`<blockquote>${paragraphs.join('')}</blockquote>`);
    quote = [];
  };
  const flushAll = () => { flushPara(); flushList(); flushQuote(); };

  for (const line of src.split('\n')) {
    if (line.startsWith('## ')) { flushAll(); out.push(`<h3>${inline(line.slice(3))}</h3>`); }
    else if (line.startsWith('- ')) { flushPara(); flushQuote(); list.push(inline(line.slice(2))); }
    else if (line.startsWith('>')) { flushPara(); flushList(); quote.push(line.replace(/^> ?/, '')); }
    else if (line.startsWith('!! ')) { flushAll(); out.push(`<p class="alert">${inline(line.slice(3))}</p>`); }
    else if (line.trim() === '') { flushAll(); }
    else { flushList(); flushQuote(); para.push(inline(line)); }
  }
  flushAll();
  return out.join('');
}

// ---------- Chiffrement ----------
async function deriveKey(secret, saltB64) {
  const cacheKey = `${secret}::${saltB64}`;
  if (keyCache.has(cacheKey)) return keyCache.get(cacheKey);
  const base = await crypto.subtle.importKey('raw', enc.encode(secret), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: fromB64(saltB64), iterations: state.data.iter, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt'],
  );
  keyCache.set(cacheKey, key);
  return key;
}

async function open(key, sealed) {
  try {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(sealed.iv) }, key, fromB64(sealed.ct));
    return JSON.parse(dec.decode(plain));
  } catch {
    return null; // mauvais code : l'authentification AES-GCM échoue
  }
}

async function login(code) {
  const norm = normalize(code);
  if (!norm) return null;
  const key = await deriveKey(norm, state.data.loginSalt);
  for (const sealed of state.data.chars) {
    const profile = await open(key, sealed);
    if (profile) return profile;
  }
  return null;
}

async function unlockStage(code) {
  const norm = normalize(code);
  if (!norm) return null;
  const key = await deriveKey(norm, state.data.stageSalt);
  for (const stage of state.data.stages) {
    const pub = await open(key, stage);
    if (!pub) continue;
    const personalKey = await deriveKey(`${normalize(state.charCode)}|${norm}`, state.data.personalSalt);
    const personal = await open(personalKey, stage.personal[state.profile.id]);
    return { id: stage.id, code, text: pub.text, personal: personal?.text ?? '', gm: personal?.gm ?? null };
  }
  return null;
}

// ---------- Sauvegarde locale ----------
function save() {
  try {
    const stageCodes = Object.values(state.stages).map((s) => s.code);
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ charCode: state.charCode, stageCodes, accuse: state.accuse, locked: state.locked }));
  } catch (error) {
    console.warn('Sauvegarde impossible :', error);
  }
}

function loadSaved() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY)) ?? null;
  } catch {
    return null;
  }
}

function forget() {
  try { localStorage.removeItem(STORAGE_KEY); } catch { /* rien à effacer */ }
  state.charCode = null;
  state.profile = null;
  state.stages = {};
  state.accuse = null;
  state.locked = false;
}

// ---------- Navigation ----------
function go(view) {
  if (location.hash === `#${view}`) render();
  else location.hash = view; // déclenche hashchange → render()
}

function currentView() {
  return location.hash.replace('#', '') || 'profil';
}

function stageMeta(id) {
  return state.data.stages.find((s) => s.id === id);
}

function latestStage() {
  return [...state.data.stages].reverse().find((s) => state.stages[s.id]) ?? null;
}

function tabsFor(profile) {
  return [
    { id: 'profil', label: 'Profil' },
    { id: 'jeu', label: 'Jeu' },
    ...(profile.isGm ? [{ id: 'animation', label: 'Animation' }] : []),
  ];
}

function tabBar(tabs) {
  const items = tabs.map((t) =>
    `<button type="button" class="tab" data-tab="${t.id}" aria-label="${t.label}">${icon(t.id)}</button>`).join('');
  return `<nav class="tabbar" aria-label="Navigation" data-key="${tabs.map((t) => t.id).join(',')}">
    <span class="tabbar-pill" aria-hidden="true"></span>${items}
  </nav>`;
}

// La nav n'est dessinée qu'une fois : seul le contenu change d'un onglet à
// l'autre. La pastille garde donc sa place et glisse vers le nouvel onglet,
// pendant que l'écran change tout de suite.
function shell(active, title, body) {
  const tabs = tabsFor(state.profile);
  const key = tabs.map((t) => t.id).join(',');
  if (app.querySelector('.tabbar')?.dataset.key !== key) {
    app.innerHTML = `<header class="appbar"><h1></h1></header><div class="content"></div>${tabBar(tabs)}`;
    app.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => go(b.dataset.tab)));
  }
  app.querySelector('.appbar h1').textContent = title;
  app.querySelector('.content').innerHTML = body;
  const nav = app.querySelector('.tabbar');
  nav.style.setProperty('--tab-index', Math.max(0, tabs.findIndex((t) => t.id === active)));
  nav.querySelectorAll('[data-tab]').forEach((b) => (b.dataset.tab === active ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current')));
}

// ---------- Connexion ----------
function renderLogin(error = '') {
  app.innerHTML = `
    <section class="login">
      ${loginScene()}
      <div class="login-body">
      <p class="kicker">24 décembre · chemin du Lac-Caché</p>
      <h1>La tempête<br>chez l'oncle Réal</h1>
      <p class="tagline">La route est fermée. Quelqu'un ici l'a tué.</p>
      <form class="code" id="login-form" autocomplete="off">
        <input id="login-code" type="text" autocapitalize="none" spellcheck="false" placeholder="Ton code" aria-label="Ton code de joueur" required>
        <button type="submit" id="login-btn">Entrer</button>
        <p class="error" role="alert">${escapeHtml(error)}</p>
      </form>
      </div>
    </section>`;

  document.getElementById('login-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = document.getElementById('login-btn');
    const code = document.getElementById('login-code').value;
    button.disabled = true;
    button.textContent = 'Vérification…';
    const profile = await login(code);
    if (!profile) return renderLogin(ERROR_LOGIN);
    state.charCode = code;
    state.profile = profile;
    save();
    go('profil');
  });
}

// ---------- Profil ----------
function renderProfil() {
  const p = state.profile;
  const main = `<section class="card"><h2 class="card-title">L'histoire</h2>${md(p.synopsis)}</section>
    <section class="card accent"><h2 class="card-title">Ta fiche</h2>${md(p.fiche)}</section>`;

  shell('profil', 'Profil', `
    <section class="identity">
      <div class="avatar" aria-hidden="true">${escapeHtml(initials(p.name))}</div>
      <div>
        <p class="who-name">${escapeHtml(p.name)}</p>
        <p class="who-role">${escapeHtml(p.role)}</p>
        ${p.isGm ? '<span class="badge">Game master</span>' : ''}
      </div>
    </section>
    ${main}
    <button type="button" class="logout wide" id="switch-player">Se déconnecter</button>`);

  const button = document.getElementById('switch-player');
  button.addEventListener('click', () => {
    if (button.dataset.armed !== '1') {
      button.dataset.armed = '1';
      button.textContent = 'Confirmer la déconnexion';
      button.classList.add('armed');
      return;
    }
    forget();
    go('profil');
  });
}

// ---------- Jeu ----------
function progress() {
  const total = state.data.stages.length;
  const done = state.data.stages.filter((s) => state.stages[s.id]).length;
  const bars = state.data.stages.map((s) => `<span class="${state.stages[s.id] ? 'on' : ''}"></span>`).join('');
  return `<div class="bars" role="img" aria-label="${done} étapes sur ${total}">${bars}</div>`;
}

function unlockForm(error) {
  return `
    <form class="code inline" id="stage-form" autocomplete="off">
      <div class="row">
        <input id="stage-code" type="text" autocapitalize="characters" spellcheck="false" placeholder="Code de l'étape" aria-label="Code de l'étape" required>
        <button type="submit" id="stage-btn">OK</button>
      </div>
      <p class="error" role="alert">${escapeHtml(error)}</p>
    </form>`;
}

function bindUnlockForm() {
  document.getElementById('stage-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = document.getElementById('stage-btn');
    const code = document.getElementById('stage-code').value;
    button.disabled = true;
    button.textContent = '…';
    const stage = await unlockStage(code);
    if (!stage) return renderJeu(currentStageId(), ERROR_STAGE);
    state.stages[stage.id] = stage;
    save();
    go(`jeu-${stage.id}`);
  });
}

function accusationPicker() {
  if (state.locked) {
    return `
      <section class="card accent locked-vote">
        <h2 class="card-title">Ton choix est verrouillé</h2>
        <p class="verdict">${escapeHtml(state.accuse)}</p>
        <button type="button" class="wide" id="show-verdict">Montrer mon choix</button>
      </section>`;
  }
  const buttons = state.data.suspects.map((name) =>
    `<button type="button" class="choice" data-suspect="${escapeHtml(name)}" aria-pressed="${state.accuse === name}">${escapeHtml(name)}</button>`).join('');
  return `
    <section class="card accent">
      <h2 class="card-title">Qui a tué Réal ?</h2>
      <div class="suspects">${buttons}</div>
      ${state.accuse ? '<button type="button" class="wide lock" id="lock-vote">Verrouiller mon choix</button>' : ''}
    </section>`;
}

// Écran plein : seulement la personne accusée, à montrer au « 3, 2, 1 ».
function showVerdict() {
  document.querySelector('.verdict-screen')?.remove();
  const screen = document.createElement('div');
  screen.className = 'verdict-screen';
  screen.setAttribute('role', 'dialog');
  screen.setAttribute('aria-label', `J'accuse ${state.accuse}`);
  screen.innerHTML = `
    <p class="kicker">J'accuse</p>
    <div class="avatar big" aria-hidden="true">${escapeHtml(initials(state.accuse))}</div>
    <p class="accused">${escapeHtml(state.accuse)}</p>
    <button type="button" class="link" id="close-verdict">Fermer</button>`;
  document.body.append(screen);
  screen.querySelector('#close-verdict').addEventListener('click', () => screen.remove());
}

function bindAccusation(id) {
  document.getElementById('show-verdict')?.addEventListener('click', showVerdict);
  document.querySelectorAll('[data-suspect]').forEach((b) => b.addEventListener('click', () => {
    state.accuse = b.dataset.suspect;
    save();
    renderJeu(id);
  }));
  const lock = document.getElementById('lock-vote');
  lock?.addEventListener('click', () => {
    if (lock.dataset.armed !== '1') {
      lock.dataset.armed = '1';
      lock.textContent = `Sûr ? ${state.accuse}, pour de bon`;
      return;
    }
    state.locked = true;
    save();
    renderJeu(id);
    showVerdict();
  });
}

function stageBody(id) {
  const stage = state.stages[id];
  const publicCard = `<section class="card"><h2 class="card-title">Tout le monde</h2>${md(stage.text)}</section>`;
  const personalCard = id === 'intro'
    ? '<button type="button" class="wide" id="to-profil">Lire ma fiche</button>'
    : stage.personal ? `<section class="card accent"><h2 class="card-title">Pour toi</h2>${md(stage.personal)}</section>` : '';
  // À l'intro, l'histoire commune passe d'abord ; ensuite, ce qui te concerne passe d'abord.
  const cards = id === 'intro' ? publicCard + personalCard : personalCard + publicCard;
  const gmCard = stage.gm ? `<section class="card muted"><h2 class="card-title">Animation</h2>${md(stage.gm)}</section>` : '';
  return `
    <div class="stage-head">
      <h2>${escapeHtml(stageMeta(id).title)}</h2>
    </div>
    ${id === 'accusation' ? accusationPicker() : ''}
    ${id === 'intro' ? gmCard + cards : cards + gmCard}`;
}

function timeline(currentId) {
  const rows = state.data.stages.map((s) => {
    const isOpen = Boolean(state.stages[s.id]);
    const isCurrent = s.id === currentId;
    return `<li><button type="button" class="step ${isOpen ? 'open' : 'locked'} ${isCurrent ? 'current' : ''}" data-stage="${s.id}" ${isOpen ? '' : 'disabled'}>
      <span class="dot">${icon(isOpen ? 'check' : 'lock')}</span>
      <span class="label">${escapeHtml(s.title)}</span>
      ${isOpen ? icon('chevron') : ''}
    </button></li>`;
  }).join('');
  return `<ul class="timeline">${rows}</ul>`;
}

function currentStageId() {
  const view = currentView();
  if (view.startsWith('jeu-') && state.stages[view.slice(4)]) return view.slice(4);
  return latestStage()?.id ?? null;
}

function renderJeu(id = currentStageId(), error = '') {
  const waiting = `
    <section class="card empty">
      <p>La partie commence vers 21 h.</p>
    </section>`;

  shell('jeu', 'Jeu', `
    ${progress()}
    ${unlockForm(error)}
    ${id ? stageBody(id) : waiting}
    ${timeline(id)}`);

  bindUnlockForm();
  document.getElementById('to-profil')?.addEventListener('click', () => go('profil'));
  document.querySelectorAll('.step.open').forEach((b) => b.addEventListener('click', () => go(`jeu-${b.dataset.stage}`)));
  bindAccusation(id);
}

// ---------- Animation (game masters) ----------
function renderAnimation() {
  if (!state.profile.isGm) return go('profil');
  shell('animation', 'Animation', `<section class="card">${md(state.profile.gmHome)}</section>`);
}

function render() {
  window.scrollTo(0, 0);
  if (!state.profile) return renderLogin();
  const view = currentView();
  if (view === 'jeu' || view.startsWith('jeu-')) return renderJeu();
  if (view === 'animation') return renderAnimation();
  return renderProfil();
}

// ---------- Démarrage ----------
async function restore() {
  const saved = loadSaved();
  if (!saved?.charCode) return;
  const profile = await login(saved.charCode);
  if (!profile) return;
  state.charCode = saved.charCode;
  state.profile = profile;
  state.accuse = saved.accuse ?? null;
  state.locked = Boolean(saved.locked && saved.accuse);
  for (const code of saved.stageCodes ?? []) {
    const stage = await unlockStage(code);
    if (stage) state.stages[stage.id] = stage;
  }
}

async function start() {
  try {
    const response = await fetch('data.json', { cache: 'no-cache' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    state.data = await response.json();
  } catch (error) {
    console.error('Chargement de data.json impossible :', error);
    app.innerHTML = `<p class="error page">${ERROR_LOAD}</p>`;
    return;
  }
  await restore();
  window.addEventListener('hashchange', render);
  render();

  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js').catch((error) => console.warn('Service worker refusé :', error));
  }
}

start();
