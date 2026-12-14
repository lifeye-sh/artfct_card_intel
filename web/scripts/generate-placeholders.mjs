import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

const WEB_OUT_DIR = path.resolve(
  "e:/AIAgents/claude/tgc/artfct-app/services/card-intel/web/public/images/placeholders",
);
const APP_OUT_DIR = path.resolve(
  "E:/AIAgents/claude/tgc/design/ARTFCT_2026-12-05/02_app_prototype_and_ocr/artfct_app_v2_2026-12-08/public/images/placeholders",
);

// Official ARTFCT orbital-A brand mark geometry from public/brand/ARTFCT_Symbol_Black.svg (viewBox 0 0 200 200)
const ARTFCT_ORBIT_BACK =
  "M 22.19 136.17 L 22.12 135.12 L 22.16 134.02 L 22.30 132.89 L 22.55 131.71 L 22.90 130.49 L 23.35 129.24 L 23.90 127.95 L 24.56 126.63 L 25.32 125.28 L 26.18 123.90 L 27.14 122.49 L 28.19 121.05 L 29.35 119.59 L 30.60 118.11 L 31.94 116.60 L 33.37 115.08 L 34.89 113.54 L 36.50 111.99 L 38.20 110.43 L 39.97 108.85 L 41.83 107.27 L 43.77 105.68 L 45.78 104.09 L 47.86 102.50 L 50.02 100.91 L 52.24 99.32 L 54.53 97.73 L 56.87 96.15 L 59.28 94.59 L 61.74 93.03 L 64.25 91.48 L 66.81 89.96 L 69.41 88.45 L 72.06 86.96 L 74.74 85.49 L 77.46 84.04 L 80.20 82.62 L 82.98 81.23 L 85.77 79.86 L 88.59 78.53 L 91.42 77.23 L 94.26 75.96 L 97.11 74.74 L 99.97 73.54 L 102.82 72.39 L 105.67 71.28 L 108.51 70.22 L 111.34 69.19 L 114.16 68.21 L 116.95 67.28 L 119.73 66.40 L 122.48 65.56 L 125.19 64.78 L 127.88 64.05 L 130.52 63.37 L 133.13 62.74 L 135.69 62.17 L 138.20 61.65 L 140.66 61.18 L 143.07 60.78 L 145.42 60.43 L 147.70 60.14 L 149.93 59.90 L 152.08 59.72 L 154.17 59.60 L 156.18 59.54 L 158.12 59.54 L 159.98 59.60 L 161.76 59.71 L 163.46 59.88 L 165.07 60.11 L 166.59 60.40 L 168.03 60.75 L 169.37 61.15 L 170.62 61.61 L 171.78 62.12 L 172.84 62.69 L 173.80 63.31 L 174.66 63.99 L 175.42 64.72 L 159.52 68.77 L 158.98 68.37 L 158.36 68.02 L 157.66 67.72 L 156.88 67.45 L 156.01 67.23 L 155.06 67.06 L 154.03 66.93 L 152.93 66.84 L 151.75 66.80 L 150.50 66.80 L 149.17 66.85 L 147.77 66.95 L 146.30 67.08 L 144.77 67.26 L 143.17 67.49 L 141.50 67.76 L 139.78 68.07 L 137.99 68.43 L 136.16 68.83 L 134.26 69.27 L 132.32 69.75 L 130.33 70.27 L 128.29 70.84 L 126.21 71.44 L 124.09 72.08 L 121.93 72.76 L 119.74 73.48 L 117.51 74.23 L 115.26 75.01 L 112.98 75.83 L 110.68 76.68 L 108.36 77.57 L 106.02 78.48 L 103.67 79.43 L 101.31 80.40 L 98.94 81.39 L 96.57 82.42 L 94.20 83.46 L 91.83 84.53 L 89.47 85.62 L 87.12 86.73 L 84.77 87.86 L 82.45 89.00 L 80.14 90.16 L 77.86 91.33 L 75.60 92.52 L 73.36 93.71 L 71.16 94.91 L 68.99 96.12 L 66.86 97.34 L 64.77 98.56 L 62.71 99.78 L 60.71 101.00 L 58.75 102.22 L 56.84 103.44 L 54.99 104.65 L 53.19 105.86 L 51.45 107.06 L 49.77 108.25 L 48.15 109.42 L 46.59 110.59 L 45.11 111.74 L 43.69 112.88 L 42.34 114.00 L 41.06 115.10 L 39.86 116.18 L 38.74 117.24 L 37.69 118.28 L 36.72 119.29 L 35.83 120.28 L 35.02 121.23 L 34.29 122.17 L 33.65 123.07 L 33.09 123.94 L 32.61 124.78 L 32.22 125.58 L 31.92 126.35 L 31.70 127.09 L 31.57 127.79 L 31.53 128.45 Z";
const ARTFCT_LETTER_A = "M 87 24 L 113 24 L 166 174 L 140.4 174 L 100 60 L 59.6 174 L 34 174 Z";
const ARTFCT_ORBIT_FRONT =
  "M 173.88 63.37 L 174.89 64.19 L 175.75 65.08 L 176.47 66.04 L 177.04 67.08 L 177.46 68.18 L 177.74 69.35 L 177.87 70.58 L 177.85 71.87 L 177.68 73.23 L 177.36 74.63 L 176.90 76.10 L 176.29 77.61 L 175.54 79.18 L 174.64 80.78 L 173.60 82.44 L 172.42 84.13 L 171.10 85.85 L 169.65 87.61 L 168.06 89.40 L 166.35 91.21 L 164.51 93.05 L 162.54 94.90 L 160.46 96.77 L 158.26 98.65 L 155.95 100.55 L 153.53 102.44 L 151.02 104.34 L 148.40 106.23 L 145.69 108.12 L 142.90 110.00 L 140.02 111.86 L 137.07 113.71 L 134.05 115.54 L 130.96 117.34 L 127.81 119.12 L 124.61 120.86 L 121.37 122.57 L 118.08 124.25 L 114.76 125.88 L 111.41 127.47 L 108.04 129.01 L 104.65 130.51 L 101.26 131.95 L 97.86 133.34 L 94.47 134.67 L 91.08 135.93 L 87.72 137.14 L 84.37 138.28 L 81.06 139.35 L 77.78 140.36 L 74.55 141.29 L 71.36 142.15 L 68.23 142.94 L 65.16 143.65 L 62.16 144.28 L 59.22 144.84 L 56.37 145.31 L 53.60 145.70 L 50.91 146.02 L 48.32 146.25 L 45.83 146.40 L 43.44 146.46 L 41.16 146.44 L 38.99 146.34 L 36.94 146.16 L 35.00 145.90 L 33.19 145.55 L 31.51 145.13 L 29.96 144.62 L 28.54 144.03 L 27.26 143.37 L 26.12 142.63 L 25.11 141.81 L 24.25 140.92 L 23.53 139.96 L 22.96 138.92 L 22.54 137.82 L 22.26 136.65 L 22.13 135.42 L 22.15 134.13 L 31.69 127.16 L 31.55 127.98 L 31.54 128.75 L 31.65 129.47 L 31.88 130.13 L 32.24 130.73 L 32.72 131.28 L 33.32 131.77 L 34.04 132.19 L 34.87 132.56 L 35.83 132.86 L 36.89 133.10 L 38.08 133.28 L 39.37 133.39 L 40.77 133.45 L 42.28 133.43 L 43.89 133.36 L 45.59 133.22 L 47.40 133.02 L 49.30 132.76 L 51.28 132.43 L 53.36 132.04 L 55.51 131.59 L 57.74 131.09 L 60.05 130.52 L 62.42 129.89 L 64.86 129.21 L 67.36 128.48 L 69.91 127.68 L 72.52 126.84 L 75.16 125.95 L 77.85 125.00 L 80.58 124.01 L 83.33 122.98 L 86.11 121.90 L 88.91 120.77 L 91.72 119.61 L 94.54 118.42 L 97.36 117.18 L 100.18 115.92 L 102.99 114.62 L 105.79 113.30 L 108.58 111.95 L 111.33 110.58 L 114.06 109.19 L 116.76 107.79 L 119.42 106.36 L 122.03 104.93 L 124.59 103.49 L 127.10 102.04 L 129.55 100.58 L 131.94 99.13 L 134.26 97.68 L 136.51 96.23 L 138.68 94.79 L 140.77 93.36 L 142.77 91.94 L 144.69 90.54 L 146.51 89.16 L 148.24 87.80 L 149.87 86.46 L 151.40 85.15 L 152.82 83.86 L 154.13 82.61 L 155.34 81.39 L 156.43 80.20 L 157.41 79.06 L 158.27 77.95 L 159.01 76.89 L 159.63 75.87 L 160.14 74.89 L 160.52 73.97 L 160.78 73.09 L 160.91 72.27 L 160.92 71.50 L 160.81 70.78 L 160.58 70.12 L 160.22 69.51 L 159.74 68.97 L 159.15 68.48 L 158.43 68.06 Z";

function brandSymbolDefs(prefix) {
  return `
    <mask id="${prefix}_cut_back">
      <rect x="-50" y="-50" width="300" height="300" fill="white"/>
      <path d="${ARTFCT_LETTER_A}" fill="black" stroke="black" stroke-width="11" stroke-linejoin="miter"/>
      <path d="M 100 50 L 144 176 L 56 176 Z" fill="black"/>
    </mask>
    <mask id="${prefix}_cut_A">
      <rect x="-50" y="-50" width="300" height="300" fill="white"/>
      <path d="${ARTFCT_ORBIT_FRONT}" fill="black" stroke="black" stroke-width="11" stroke-linejoin="round"/>
    </mask>`;
}

function brandSymbolGroup(prefix, fillLetter, fillOrbit) {
  return `
    <path d="${ARTFCT_ORBIT_BACK}" fill="${fillOrbit}" mask="url(#${prefix}_cut_back)"/>
    <path d="${ARTFCT_LETTER_A}" fill="${fillLetter}" mask="url(#${prefix}_cut_A)"/>
    <path d="${ARTFCT_ORBIT_FRONT}" fill="${fillOrbit}"/>`;
}

function buildCardSvg(mode) {
  const isDark = mode === "dark";
  const p = isDark ? "cd" : "cl";
  const bgTop = isDark ? "#182030" : "#F9FAFC";
  const bgMid = isDark ? "#121824" : "#F2F4F8";
  const bgBot = isDark ? "#0D1119" : "#E8ECF2";
  const glowColor = isDark ? "#D9A94B" : "#C59B43";
  const glowOp = isDark ? "0.14" : "0.11";
  const gridColor = isDark ? "#E2E8F0" : "#101828";
  const gridOp = isDark ? "0.032" : "0.036";
  const outerStroke = isDark ? "rgba(255,255,255,0.09)" : "rgba(16,24,40,0.09)";
  const innerStroke = isDark ? "rgba(217,169,75,0.42)" : "rgba(185,138,47,0.38)";
  const subtleLine = isDark ? "rgba(255,255,255,0.08)" : "rgba(16,24,40,0.075)";
  const accentLine = isDark ? "rgba(217,169,75,0.28)" : "rgba(185,138,47,0.25)";
  const emblemBg = isDark ? "rgba(13,17,25,0.68)" : "rgba(255,255,255,0.72)";
  const emblemRing = isDark ? "rgba(217,169,75,0.45)" : "rgba(185,138,47,0.34)";
  const letterFill = isDark ? `url(#${p}_gold)` : "#202531";
  const orbitFill = `url(#${p}_gold)`;
  const tickColor = isDark ? "rgba(217,169,75,0.55)" : "rgba(185,138,47,0.50)";

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 500 700" width="500" height="700">
  <defs>
    <linearGradient id="${p}_bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${bgTop}"/>
      <stop offset="52%" stop-color="${bgMid}"/>
      <stop offset="100%" stop-color="${bgBot}"/>
    </linearGradient>
    <radialGradient id="${p}_glow" cx="50%" cy="48%" r="48%">
      <stop offset="0%" stop-color="${glowColor}" stop-opacity="${glowOp}"/>
      <stop offset="65%" stop-color="${glowColor}" stop-opacity="0.02"/>
      <stop offset="100%" stop-color="${glowColor}" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="${p}_gold" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${isDark ? "#F2D58B" : "#CFA44B"}"/>
      <stop offset="50%" stop-color="${isDark ? "#D9A94B" : "#B38427"}"/>
      <stop offset="100%" stop-color="${isDark ? "#9E7527" : "#8F6618"}"/>
    </linearGradient>
    <linearGradient id="${p}_sheen" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="${isDark ? "0.06" : "0.55"}"/>
      <stop offset="40%" stop-color="#FFFFFF" stop-opacity="0"/>
      <stop offset="100%" stop-color="#000000" stop-opacity="${isDark ? "0.18" : "0.03"}"/>
    </linearGradient>
    <pattern id="${p}_weave" width="28" height="28" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <line x1="0" y1="0" x2="0" y2="28" stroke="${gridColor}" stroke-opacity="${gridOp}" stroke-width="1"/>
      <line x1="0" y1="0" x2="28" y2="0" stroke="${gridColor}" stroke-opacity="${gridOp}" stroke-width="1"/>
    </pattern>
    ${brandSymbolDefs(p)}
  </defs>

  <!-- Base archival card stock -->
  <rect x="0" y="0" width="500" height="700" fill="url(#${p}_bg)"/>
  <rect x="0" y="0" width="500" height="700" fill="url(#${p}_weave)"/>
  <rect x="0" y="0" width="500" height="700" fill="url(#${p}_glow)"/>
  <rect x="0" y="0" width="500" height="700" fill="url(#${p}_sheen)"/>

  <!-- Double recessed museum card frame -->
  <rect x="20" y="20" width="460" height="660" rx="22" fill="none" stroke="${outerStroke}" stroke-width="1.5"/>
  <rect x="34" y="34" width="432" height="632" rx="15" fill="none" stroke="${innerStroke}" stroke-width="1.25"/>
  <rect x="44" y="44" width="412" height="612" rx="11" fill="none" stroke="${subtleLine}" stroke-width="0.9" stroke-dasharray="3 5"/>

  <!-- Precision corner registration brackets -->
  <g stroke="${tickColor}" stroke-width="1.6" fill="none" stroke-linecap="square">
    <path d="M 56 76 L 56 56 L 76 56"/>
    <path d="M 424 56 L 444 56 L 444 76"/>
    <path d="M 56 624 L 56 644 L 76 644"/>
    <path d="M 424 644 L 444 644 L 444 624"/>
  </g>

  <!-- Subtle architectural crosshairs & faceted diamond geometry -->
  <g fill="none">
    <line x1="250" y1="88" x2="250" y2="612" stroke="${subtleLine}" stroke-width="1"/>
    <line x1="86" y1="340" x2="414" y2="340" stroke="${subtleLine}" stroke-width="1"/>
    <polygon points="250,132 396,340 250,548 104,340" stroke="${accentLine}" stroke-width="1.15"/>
    <polygon points="250,166 372,340 250,514 128,340" stroke="${subtleLine}" stroke-width="1"/>
    <circle cx="250" cy="340" r="134" stroke="${subtleLine}" stroke-width="1" stroke-dasharray="2 6"/>
    <circle cx="250" cy="340" r="98" fill="${emblemBg}" stroke="${emblemRing}" stroke-width="1.5"/>
    <circle cx="250" cy="340" r="88" stroke="${subtleLine}" stroke-width="0.9"/>
  </g>

  <!-- Cardinal micro diamonds -->
  <g fill="${tickColor}">
    <polygon points="250,126 255,132 250,138 245,132"/>
    <polygon points="250,542 255,548 250,554 245,548"/>
    <polygon points="104,335 110,340 104,345 98,340"/>
    <polygon points="396,335 402,340 396,345 390,340"/>
  </g>

  <!-- Official ARTFCT orbital-A mark centered -->
  <g transform="translate(178, 268) scale(0.72)">
    ${brandSymbolGroup(p, letterFill, orbitFill)}
  </g>

  <!-- Subtle bottom archival balance flourish -->
  <g opacity="0.85">
    <line x1="176" y1="588" x2="232" y2="588" stroke="${accentLine}" stroke-width="1"/>
    <polygon points="250,583 255,588 250,593 245,588" fill="${tickColor}"/>
    <line x1="268" y1="588" x2="324" y2="588" stroke="${accentLine}" stroke-width="1"/>
  </g>
</svg>`;
}

function buildSetCoverSvg(mode) {
  const isDark = mode === "dark";
  const p = isDark ? "sd" : "sl";
  const bgTop = isDark ? "#192233" : "#F8F9FC";
  const bgMid = isDark ? "#131926" : "#F0F2F7";
  const bgBot = isDark ? "#0D111A" : "#E5E9F1";
  const glowColor = isDark ? "#D9A94B" : "#C59B43";
  const glowOp = isDark ? "0.16" : "0.12";
  const gridColor = isDark ? "#E2E8F0" : "#101828";
  const gridOp = isDark ? "0.028" : "0.032";
  const outerStroke = isDark ? "rgba(255,255,255,0.08)" : "rgba(16,24,40,0.08)";
  const innerStroke = isDark ? "rgba(217,169,75,0.35)" : "rgba(185,138,47,0.32)";
  const subtleLine = isDark ? "rgba(255,255,255,0.08)" : "rgba(16,24,40,0.07)";
  const cardBackFill = isDark ? "#1B2435" : "#E7EBF2";
  const cardMidFill = isDark ? "#161E2D" : "#EFF2F7";
  const cardFrontFill = isDark ? "#101622" : "#FFFFFF";
  const cardBorder = isDark ? "rgba(255,255,255,0.13)" : "rgba(16,24,40,0.12)";
  const goldBorder = isDark ? "rgba(217,169,75,0.62)" : "rgba(185,138,47,0.52)";
  const letterFill = isDark ? `url(#${p}_gold)` : "#1E2430";
  const orbitFill = `url(#${p}_gold)`;
  const tickColor = isDark ? "rgba(217,169,75,0.55)" : "rgba(185,138,47,0.52)";

  // 640x480 canvas; core booster/fan emblem sits cleanly inside central 340x340 square safe zone
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 480" width="640" height="480">
  <defs>
    <linearGradient id="${p}_bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${bgTop}"/>
      <stop offset="55%" stop-color="${bgMid}"/>
      <stop offset="100%" stop-color="${bgBot}"/>
    </linearGradient>
    <radialGradient id="${p}_glow" cx="50%" cy="50%" r="46%">
      <stop offset="0%" stop-color="${glowColor}" stop-opacity="${glowOp}"/>
      <stop offset="70%" stop-color="${glowColor}" stop-opacity="0.02"/>
      <stop offset="100%" stop-color="${glowColor}" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="${p}_gold" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${isDark ? "#F3D78F" : "#D3A84E"}"/>
      <stop offset="50%" stop-color="${isDark ? "#D9A94B" : "#B38427"}"/>
      <stop offset="100%" stop-color="${isDark ? "#9E7527" : "#8B6316"}"/>
    </linearGradient>
    <pattern id="${p}_grid" width="32" height="32" patternUnits="userSpaceOnUse">
      <path d="M 32 0 L 0 0 0 32" fill="none" stroke="${gridColor}" stroke-opacity="${gridOp}" stroke-width="1"/>
    </pattern>
    <filter id="${p}_shadow" x="-20%" y="-20%" width="140%" height="140%">
      <feDropShadow dx="0" dy="10" stdDeviation="12" flood-color="#0A0F1A" flood-opacity="${isDark ? "0.45" : "0.10"}"/>
    </filter>
    ${brandSymbolDefs(p)}
  </defs>

  <!-- Canvas background -->
  <rect x="0" y="0" width="640" height="480" fill="url(#${p}_bg)"/>
  <rect x="0" y="0" width="640" height="480" fill="url(#${p}_grid)"/>
  <rect x="0" y="0" width="640" height="480" fill="url(#${p}_glow)"/>

  <!-- Subtle architectural framing -->
  <rect x="20" y="20" width="600" height="440" rx="18" fill="none" stroke="${outerStroke}" stroke-width="1.4"/>
  <rect x="32" y="32" width="576" height="416" rx="12" fill="none" stroke="${innerStroke}" stroke-width="1"/>

  <!-- Concentric archive halo inside square safe zone -->
  <circle cx="320" cy="240" r="158" fill="none" stroke="${subtleLine}" stroke-width="1" stroke-dasharray="3 7"/>
  <circle cx="320" cy="240" r="126" fill="none" stroke="${innerStroke}" stroke-width="1" opacity="0.7"/>
  <line x1="120" y1="240" x2="520" y2="240" stroke="${subtleLine}" stroke-width="1"/>
  <line x1="320" y1="68" x2="320" y2="412" stroke="${subtleLine}" stroke-width="1"/>

  <!-- Layered archival collector booster-pack / card-fan silhouette -->
  <g filter="url(#${p}_shadow)">
    <!-- Back-left tilted card -->
    <g transform="translate(320, 246) rotate(-13) translate(-84, -118)">
      <rect x="0" y="0" width="168" height="236" rx="14" fill="${cardBackFill}" stroke="${cardBorder}" stroke-width="1.5"/>
      <rect x="11" y="11" width="146" height="214" rx="9" fill="none" stroke="${subtleLine}" stroke-width="1"/>
    </g>

    <!-- Back-right tilted card -->
    <g transform="translate(320, 246) rotate(13) translate(-84, -118)">
      <rect x="0" y="0" width="168" height="236" rx="14" fill="${cardMidFill}" stroke="${cardBorder}" stroke-width="1.5"/>
      <rect x="11" y="11" width="146" height="214" rx="9" fill="none" stroke="${subtleLine}" stroke-width="1"/>
    </g>

    <!-- Front center archival collector pack/sleeve -->
    <g transform="translate(232, 114)">
      <rect x="0" y="0" width="176" height="252" rx="15" fill="${cardFrontFill}" stroke="${goldBorder}" stroke-width="1.8"/>
      <!-- Top & bottom sealed booster crimp lines -->
      <line x1="14" y1="18" x2="162" y2="18" stroke="${innerStroke}" stroke-width="1" stroke-dasharray="4 4"/>
      <line x1="14" y1="234" x2="162" y2="234" stroke="${innerStroke}" stroke-width="1" stroke-dasharray="4 4"/>
      <!-- Recessed inner frame -->
      <rect x="14" y="28" width="148" height="196" rx="9" fill="none" stroke="${subtleLine}" stroke-width="1.1"/>
      <!-- Diamond facet behind emblem -->
      <polygon points="88,48 140,126 88,204 36,126" fill="none" stroke="${innerStroke}" stroke-width="1" opacity="0.8"/>
      <!-- Official ARTFCT orbital-A mark -->
      <g transform="translate(41, 79) scale(0.47)">
        ${brandSymbolGroup(p, letterFill, orbitFill)}
      </g>
    </g>
  </g>

  <!-- Corner accents -->
  <g fill="${tickColor}">
    <polygon points="320,76 325,81 320,86 315,81"/>
    <polygon points="320,394 325,399 320,404 315,399"/>
    <polygon points="154,235 159,240 154,245 149,240"/>
    <polygon points="486,235 491,240 486,245 481,240"/>
  </g>
</svg>`;
}

async function main() {
  await fs.mkdir(WEB_OUT_DIR, { recursive: true });
  await fs.mkdir(APP_OUT_DIR, { recursive: true });

  const assets = [
    { name: "card-missing", svg: buildCardSvg("light"), width: 500, height: 700 },
    { name: "card-missing-dark", svg: buildCardSvg("dark"), width: 500, height: 700 },
    { name: "set-cover-missing", svg: buildSetCoverSvg("light"), width: 640, height: 480 },
    { name: "set-cover-missing-dark", svg: buildSetCoverSvg("dark"), width: 640, height: 480 },
  ];

  const pngPreviews = [];

  for (const asset of assets) {
    const svgBuf = Buffer.from(asset.svg, "utf8");
    const webpBuf = await sharp(svgBuf, { density: 144 })
      .resize(asset.width, asset.height, { fit: "fill" })
      .webp({ quality: 92, effort: 6 })
      .toBuffer();

    for (const dir of [WEB_OUT_DIR, APP_OUT_DIR]) {
      await fs.writeFile(path.join(dir, `${asset.name}.svg`), svgBuf);
      await fs.writeFile(path.join(dir, `${asset.name}.webp`), webpBuf);
    }

    pngPreviews.push({
      name: asset.name,
      webpBytes: webpBuf.byteLength,
      svgBytes: svgBuf.byteLength,
      pngBuf: await sharp(webpBuf).png().toBuffer(),
    });
    console.log(
      `Generated ${asset.name}: svg=${(svgBuf.byteLength / 1024).toFixed(1)}KB, webp=${(webpBuf.byteLength / 1024).toFixed(1)}KB`,
    );
  }

  // Create a single 2x2 visual contact sheet in temp/preview dir for quick visual inspection
  const os = await import("node:os");
  const scratchDir = process.env.PLACEHOLDER_PREVIEW_DIR || path.join(os.tmpdir(), "artfct-placeholder-preview");
  await fs.mkdir(scratchDir, { recursive: true });
  const tileW = 420;
  const tileH = 420;
  const composites = [];
  for (let i = 0; i < pngPreviews.length; i += 1) {
    const resized = await sharp(pngPreviews[i].pngBuf)
      .resize(tileW - 40, tileH - 40, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .png()
      .toBuffer();
    composites.push({
      input: resized,
      left: (i % 2) * tileW + 20,
      top: Math.floor(i / 2) * tileH + 20,
    });
  }
  const sheetPath = path.join(scratchDir, "placeholders_preview_sheet.png");
  await sharp({
    create: {
      width: tileW * 2,
      height: tileH * 2,
      channels: 4,
      background: { r: 120, g: 126, b: 138, alpha: 1 },
    },
  })
    .composite(composites)
    .png()
    .toFile(sheetPath);
  console.log(`Preview contact sheet saved to ${sheetPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
