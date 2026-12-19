// Scène d'accueil : nuit de tempête, forêt de sapins, chalet éclairé.
// Tout est dessiné en SVG (aucune image à télécharger, marche hors ligne).
// Les sapins sont placés par un générateur pseudo-aléatoire à graine fixe :
// la scène est identique à chaque ouverture.

const VIEW_W = 400;

function seeded(seed) {
  let value = seed;
  return () => {
    value = (value * 1664525 + 1013904223) % 4294967296;
    return value / 4294967296;
  };
}

// Un sapin = trois étages de triangles empilés, plus un petit tronc.
function pine(x, base, height, width) {
  const tiers = [0, 1, 2].map((i) => {
    const top = base - height + i * height * 0.26;
    const bottom = top + height * 0.42 + i * height * 0.06;
    const half = width * (0.28 + i * 0.12);
    return `M${x} ${top}L${x + half} ${bottom}L${x - half} ${bottom}Z`;
  });
  return tiers.join('') + `M${x - width * 0.05} ${base - height * 0.06}h${width * 0.1}V${base}h${-width * 0.1}Z`;
}

function forestRow({ seed, count, base, minH, maxH, skipFrom = -1, skipTo = -1 }) {
  const rand = seeded(seed);
  const paths = [];
  for (let i = 0; i < count; i += 1) {
    const x = (i + rand() * 0.8) * (VIEW_W / count);
    const height = minH + rand() * (maxH - minH);
    const jitter = rand() * 6;
    if (x > skipFrom && x < skipTo) continue; // laisse de la place au chalet
    paths.push(pine(x, base + jitter, height, height * 0.5));
  }
  return paths.join('');
}

function chalet() {
  return `
    <g class="chalet">
      <rect x="164" y="244" width="8" height="22" fill="#0b0e13"/>
      <path d="M140 268 200 228l60 40Z" fill="#0b0e13"/>
      <path d="M140 268 200 228l60 40h-9l-51-33-51 33Z" fill="#dfe7f2" opacity=".85"/>
      <rect x="148" y="266" width="104" height="38" fill="#0d1117"/>
      <circle class="glow" cx="200" cy="284" r="46" fill="url(#window-glow)"/>
      <rect class="window" x="166" y="276" width="14" height="14" rx="1" fill="#ffcf8a"/>
      <rect class="window" x="220" y="276" width="14" height="14" rx="1" fill="#ffcf8a"/>
      <rect x="194" y="280" width="12" height="24" fill="#07090c"/>
    </g>`;
}

/** @returns {string} le HTML de la scène, purement décoratif. */
export function loginScene() {
  return `
    <div class="scene" aria-hidden="true">
      <svg viewBox="60 110 280 210" preserveAspectRatio="xMidYMax slice">
        <defs>
          <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stop-color="#05070a"/>
            <stop offset=".6" stop-color="#101a28"/>
            <stop offset="1" stop-color="#1b2a3d"/>
          </linearGradient>
          <radialGradient id="moon-glow">
            <stop offset="0" stop-color="#cfe3ff" stop-opacity=".35"/>
            <stop offset="1" stop-color="#cfe3ff" stop-opacity="0"/>
          </radialGradient>
          <radialGradient id="window-glow">
            <stop offset="0" stop-color="#ffb85c" stop-opacity=".45"/>
            <stop offset="1" stop-color="#ffb85c" stop-opacity="0"/>
          </radialGradient>
        </defs>
        <rect width="${VIEW_W}" height="320" fill="url(#sky)"/>
        <circle cx="268" cy="150" r="56" fill="url(#moon-glow)"/>
        <circle cx="268" cy="150" r="13" fill="#e6eefa" opacity=".92"/>
        <path d="M0 250Q80 205 170 236T400 222V320H0Z" fill="#131c29"/>
        <path fill="#1a2738" d="${forestRow({ seed: 7, count: 22, base: 258, minH: 30, maxH: 52 })}"/>
        <path fill="#111a26" d="${forestRow({ seed: 21, count: 14, base: 290, minH: 50, maxH: 84, skipFrom: 128, skipTo: 272 })}"/>
        ${chalet()}
        <path d="M0 302Q120 292 200 305T400 298V320H0Z" fill="#c9d6e6" opacity=".22"/>
        <path fill="#07090c" d="${forestRow({ seed: 3, count: 7, base: 334, minH: 110, maxH: 150, skipFrom: 96, skipTo: 304 })}"/>
      </svg>
      <div class="snow far"></div>
      <div class="snow near"></div>
    </div>`;
}
