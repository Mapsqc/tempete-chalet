// La tempête chez l'oncle Réal — appli des joueurs.
// Tout le contenu est chiffré dans data.json : un code de joueur ouvre sa fiche,
// un code d'étape (dit à voix haute par les game masters) ouvre l'étape.

const STORAGE_KEY = 'tempete.v1';
const ERROR_LOGIN = "Ce code n'existe pas. Vérifie l'orthographe.";
const ERROR_STAGE = 'Ce code ne débloque rien. Vérifie avec les game masters.';
const ERROR_LOAD = "Impossible de charger le jeu. Vérifie ta connexion et réessaie.";

const app = document.getElementById('app');
const enc = new TextEncoder();
const dec = new TextDecoder();
const keyCache = new Map();

const state = {
  data: null,
  charCode: null,
  profile: null,
  stages: {},      // id -> { code, text, personal, gm }
  accuse: null,
};

// ---------- Utilitaires ----------
// Doit rester identique à normalize() dans src/build.mjs.
function normalize(code) {
  return code.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function fromB64(text) {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

function escapeHtml(text) {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function inline(text) {
  return escapeHtml(text).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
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
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ charCode: state.charCode, stageCodes, accuse: state.accuse }));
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
}

// ---------- Navigation ----------
function go(view) {
  if (location.hash === `#${view}`) render();
  else location.hash = view; // déclenche hashchange → render()
}

function currentView() {
  return location.hash.replace('#', '') || 'home';
}

function stageMeta(id) {
  return state.data.stages.find((s) => s.id === id);
}

// ---------- Écrans ----------
function renderLogin(error = '') {
  app.innerHTML = `
    <section class="hero">
      <div class="house" aria-hidden="true">🏚️</div>
      <h1>La tempête chez l'oncle Réal</h1>
      <p>Entre le code secret que les game masters t'ont envoyé.</p>
    </section>
    <form class="code" id="login-form" autocomplete="off">
      <label for="login-code">Ton code de joueur</label>
      <input id="login-code" type="text" inputmode="text" autocapitalize="none" spellcheck="false" placeholder="ex. : sapin-00" required>
      <button type="submit" id="login-btn">Entrer au chalet</button>
      <p class="error" role="alert">${escapeHtml(error)}</p>
    </form>
    <p class="hint">Personne ne doit voir ton écran.</p>`;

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
    go('home');
  });
}

function whoBar() {
  const p = state.profile;
  return `
    <header class="who">
      <div class="name"><span class="emoji" aria-hidden="true">${escapeHtml(p.emoji)}</span>${escapeHtml(p.name)}</div>
      <button class="link" id="switch-player" type="button">Changer de joueur</button>
    </header>`;
}

function bindWhoBar() {
  const button = document.getElementById('switch-player');
  button.addEventListener('click', () => {
    if (button.dataset.armed !== '1') {
      button.dataset.armed = '1';
      button.textContent = 'Toucher encore pour confirmer';
      return;
    }
    forget();
    go('home');
  });
}

function unlockForm(error = '') {
  return `
    <form class="code" id="stage-form" autocomplete="off">
      <label for="stage-code">Code d'étape (dit à voix haute par les game masters)</label>
      <input id="stage-code" type="text" autocapitalize="characters" spellcheck="false" placeholder="CODE" required>
      <button type="submit" id="stage-btn">Débloquer</button>
      <p class="error" role="alert">${escapeHtml(error)}</p>
    </form>`;
}

function bindUnlockForm() {
  document.getElementById('stage-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = document.getElementById('stage-btn');
    const code = document.getElementById('stage-code').value;
    button.disabled = true;
    button.textContent = 'Vérification…';
    const stage = await unlockStage(code);
    if (!stage) return renderHome(ERROR_STAGE);
    state.stages[stage.id] = stage;
    save();
    go(`stage-${stage.id}`);
  });
}

function renderHome(error = '') {
  const p = state.profile;
  const steps = state.data.stages.map((s) => {
    const isOpen = Boolean(state.stages[s.id]);
    return `<li><button type="button" class="${isOpen ? 'open' : 'locked'}" data-stage="${s.id}" ${isOpen ? '' : 'aria-disabled="true"'}>
      <span>${escapeHtml(s.title)}</span><span class="state">${isOpen ? 'Ouvrir →' : '🔒'}</span></button></li>`;
  }).join('');
  const latest = [...state.data.stages].reverse().find((s) => state.stages[s.id]);

  app.innerHTML = `
    ${whoBar()}
    ${latest ? `<button type="button" id="resume" style="width:100%">Reprendre : ${escapeHtml(latest.title)}</button>` : ''}
    <section class="card mine">
      <span class="tag">Pour toi seulement</span>
      ${md(p.avant)}
    </section>
    ${unlockForm(error)}
    <h3>Les étapes de la soirée</h3>
    <ul class="steps">${steps}</ul>
    ${p.isGm ? '<button type="button" class="ghost" id="open-gm" style="width:100%;margin-top:8px">🎲 Mode game master</button>' : ''}
    ${installHint()}`;

  bindWhoBar();
  bindUnlockForm();
  document.querySelectorAll('.steps button.open').forEach((b) => b.addEventListener('click', () => go(`stage-${b.dataset.stage}`)));
  document.getElementById('resume')?.addEventListener('click', () => go(`stage-${latest.id}`));
  document.getElementById('open-gm')?.addEventListener('click', () => go('gm'));
}

function installHint() {
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  if (standalone) return '';
  return `<p class="hint">Astuce : ajoute l'appli à ton écran d'accueil.<br>iPhone : Safari → Partager → « Sur l'écran d'accueil ».<br>Android : Chrome → ⋮ → « Ajouter à l'écran d'accueil ».</p>`;
}

function accusationPicker() {
  const buttons = state.data.suspects.map((name) =>
    `<button type="button" data-suspect="${escapeHtml(name)}" aria-pressed="${state.accuse === name}">${escapeHtml(name)}</button>`).join('');
  return `
    <section class="card mine">
      <span class="tag">Ton accusation secrète</span>
      <div class="suspects">${buttons}</div>
      ${state.accuse ? `<p class="verdict">J'accuse ${escapeHtml(state.accuse)}</p>` : ''}
    </section>`;
}

function renderStage(id) {
  const stage = state.stages[id];
  if (!stage) return go('home');
  const index = state.data.stages.findIndex((s) => s.id === id);
  const next = state.data.stages[index + 1];
  const nextOpen = next && state.stages[next.id];
  const publicCard = `<section class="card"><span class="tag">📣 Pour tout le monde</span>${md(stage.text)}</section>`;
  const personalCard = stage.personal
    ? `<section class="card mine"><span class="tag">🎭 Pour toi seulement</span>${md(stage.personal)}</section>` : '';
  // À l'intro, l'histoire commune passe d'abord ; ensuite, ce qui te concerne passe d'abord.
  const cards = id === 'intro' ? publicCard + personalCard : personalCard + publicCard;

  app.innerHTML = `
    ${whoBar()}
    <div class="stage-head">
      <p class="kicker">Étape ${index + 1} sur ${state.data.stages.length}</p>
      <h2>${escapeHtml(stageMeta(id).title)}</h2>
    </div>
    ${id === 'accusation' ? accusationPicker() : ''}
    ${cards}
    ${stage.gm ? `<section class="card gm"><span class="tag">Game master</span>${md(stage.gm)}</section>` : ''}
    <div class="nav">
      <button type="button" class="ghost" id="back">← Accueil</button>
      ${nextOpen ? `<button type="button" id="next">${escapeHtml(next.title)} →</button>` : ''}
    </div>
    ${nextOpen ? '' : '<p class="hint">Attends le prochain code des game masters, puis entre-le à l\'accueil.</p>'}`;

  bindWhoBar();
  document.getElementById('back').addEventListener('click', () => go('home'));
  document.getElementById('next')?.addEventListener('click', () => go(`stage-${next.id}`));
  document.querySelectorAll('[data-suspect]').forEach((b) => b.addEventListener('click', () => {
    state.accuse = b.dataset.suspect;
    save();
    renderStage(id);
  }));
}

function renderGm() {
  if (!state.profile.isGm) return go('home');
  app.innerHTML = `
    ${whoBar()}
    <section class="card gm">${md(state.profile.gmHome)}</section>
    <div class="nav"><button type="button" class="ghost" id="back">← Accueil</button></div>`;
  bindWhoBar();
  document.getElementById('back').addEventListener('click', () => go('home'));
}

function render() {
  window.scrollTo(0, 0);
  if (!state.profile) return renderLogin();
  const view = currentView();
  if (view.startsWith('stage-')) return renderStage(view.slice(6));
  if (view === 'gm') return renderGm();
  return renderHome();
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
    app.innerHTML = `<p class="error" style="margin-top:40vh">${ERROR_LOAD}</p>`;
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
