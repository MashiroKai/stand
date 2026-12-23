// botAvatarMark.js — Bot 身份标识（像素头像）的**唯一渲染器** + 预设表。
//
// 身份标识是 Bot 头像最后一级回落（无动态头像、无上传头像时才画），**不回落首字母**。
// 2026-12-19 动态头像统一批：原在 botMode.js，迁出以避免 botMode ↔ botAvatar 循环依赖
// （botAvatar.js 是 Bot 头像的唯一解析器，botMode.js 依赖它）。
//
// 数据：pattern 每字符为调色板索引（'0'=透明，'1'=墨色五官，'2'+=体色/点缀），
// palette[0] 恒为墨色；旧单色 Bot（'0'/'1' + color、无 palette）由渲染器回退兼容。

export const BOT_AVATAR_COLORS = [
  'var(--bot-palette-0)',
  'var(--bot-palette-1)',
  'var(--bot-palette-2)',
  'var(--bot-palette-3)',
  'var(--bot-palette-4)',
  'var(--bot-palette-5)',
];

// 2026-12-07 设计批 v2：预设 4 案（单色描边）→ 12 案（多色像素生灵，对齐用户预设画风）。
// 设计说明与预览：vault docs/20261207_bot-avatar-set/（分支 design/bot-avatar-set-20261207）。
export const BOT_AVATAR_PRESETS = [
  // B01 小鸡（新建 Bot 默认案）
  {
    palette: ['#111827', '#FACC15', '#F97316'],
    pattern: [
      '0002000',
      '0022200',
      '0222220',
      '2212122',
      '2223222',
      '0222220',
      '0300030',
    ],
  },
  // B02 小猪
  {
    palette: ['#111827', '#F9A8D4', '#EC4899'],
    pattern: [
      '2000002',
      '2222222',
      '2212122',
      '2222222',
      '2233322',
      '0222220',
      '0022200',
    ],
  },
  // B03 小熊
  {
    palette: ['#111827', '#92603A', '#E8C9A0'],
    pattern: [
      '2000002',
      '2222222',
      '2212122',
      '2233322',
      '2231322',
      '0222220',
      '0022200',
    ],
  },
  // B04 猫头鹰
  {
    palette: ['#111827', '#8B5E3C', '#FCEBCF', '#F97316'],
    pattern: [
      '2000002',
      '2222222',
      '2333332',
      '2313132',
      '2333332',
      '2224222',
      '0222220',
    ],
  },
  // B05 绵羊
  {
    palette: ['#111827', '#E5E7EB', '#D9B382'],
    pattern: [
      '0222220',
      '2222222',
      '2333332',
      '2313132',
      '2333332',
      '0222220',
      '0100010',
    ],
  },
  // B06 蝴蝶
  {
    palette: ['#111827', '#EC4899', '#F9A8D4'],
    pattern: [
      '0100010',
      '0011100',
      '3334333',
      '3334333',
      '0331330',
      '0031300',
      '0000000',
    ],
  },
  // B07 小鼠
  {
    palette: ['#111827', '#9CA3AF', '#F9A8D4'],
    pattern: [
      '0300030',
      '0222220',
      '2212122',
      '2222222',
      '0223220',
      '0022203',
      '0000000',
    ],
  },
  // B08 外星人
  {
    palette: ['#111827', '#4ADE80'],
    pattern: [
      '0200020',
      '0022200',
      '0222220',
      '2112112',
      '2222222',
      '0222220',
      '0022200',
    ],
  },
  // B09 宇航员
  {
    palette: ['#111827', '#E5E7EB', '#38BDF8'],
    pattern: [
      '0222220',
      '2222222',
      '2233322',
      '2233322',
      '2222222',
      '0222220',
      '0022200',
    ],
  },
  // B10 史莱姆
  {
    palette: ['#111827', '#60A5FA', '#93C5FD'],
    pattern: [
      '0022200',
      '0232220',
      '2222222',
      '2112122',
      '2211122',
      '2222222',
      '2222222',
    ],
  },
  // B11 云朵
  {
    palette: ['#111827', '#BFDBFE'],
    pattern: [
      '0220220',
      '2222222',
      '2222222',
      '2212122',
      '2221222',
      '0222220',
      '0000000',
    ],
  },
  // B12 南瓜
  {
    palette: ['#111827', '#F97316', '#16A34A'],
    pattern: [
      '0003000',
      '0222220',
      '2222222',
      '2212122',
      '2222222',
      '2211122',
      '0222220',
    ],
  },
];

function normalizePattern(pattern) {
  if (Array.isArray(pattern) && pattern.length >= 1 && pattern.length <= 16) return pattern;
  return BOT_AVATAR_PRESETS[0].pattern;
}

/** palette 白名单清洗：非空字符串、截断 9 色（与后端 Decoder 同规）。 */
function normalizePalette(palette) {
  return Array.isArray(palette)
    ? palette.filter((c) => typeof c === 'string' && c.trim()).slice(0, 9)
    : [];
}

/**
 * Bot 身份标识像素 SVG（最终回落，绝不回落首字母）。
 *
 * 内容统一（2026-12-23 作者报障 IMG_2887「像素头像一个一个大一个小」修复②②）：viewBox
 * 从「定边距 gridSize+4」改为**内容 bbox ± 相对边距** —— 边距 = max(内容宽,高)/14 每侧，
 * 内容恒占 ≈7/8（87.5%）圆径，与上传像素 PNG 腿的裁剪归一（botAvatar.js）同一目标占比，
 * 与 pattern 网格尺寸（7×7 预设 / 12×12 编辑器）和留白画法解耦。空 pattern（无 '1'-'9'）
 * 回落旧定边距形态（绝不出 0 尺寸 viewBox）。
 * @param {{color?: string, pattern?: string[], palette?: string[]}|null|undefined} avatar
 * @param {number} [size]
 * @returns {SVGElement}
 */
export function renderBotAvatarSvg(avatar, size = 36) {
  const color = (avatar && avatar.color) || BOT_AVATAR_COLORS[0];
  const pattern = normalizePattern(avatar && avatar.pattern);
  const gridSize = pattern.length;
  // 多色：digit '1'..'9' → palette[N-1]；旧单色（无 palette）→ color（'1'）。
  const pal = normalizePalette(avatar && avatar.palette);
  const fillOf = (ch) => (pal.length ? pal[Number(ch) - 1] || color : color);
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('bot-avatar-svg');

  // 内容 bbox（一次预扫；'0'=透明，'1'..'9'=有像素）。
  let minC = Infinity, minR = Infinity, maxC = -1, maxR = -1;
  for (let r = 0; r < gridSize; r++) {
    const row = String(pattern[r] || '');
    for (let c = 0; c < row.length; c++) {
      const ch = row[c];
      if (ch >= '1' && ch <= '9') {
        if (c < minC) minC = c;
        if (c > maxC) maxC = c;
        if (r < minR) minR = r;
        if (r > maxR) maxR = r;
      }
    }
  }

  let vbX, vbY, vbW, vbH;
  if (maxC >= 0) {
    // 内容紧贴 + 相对边距（max 边/14 每侧）⇒ 内容占比 = w/(w+2·w/14) = 7/8。
    const bw = maxC - minC + 1;
    const bh = maxR - minR + 1;
    const pad = Math.max(bw, bh) / 14;
    vbX = minC - pad;
    vbY = minR - pad;
    vbW = bw + pad * 2;
    vbH = bh + pad * 2;
  } else {
    // 空 pattern：旧定边距形态（viewBox = gridSize+4，rect 整体 +2）。
    vbX = 0; vbY = 0;
    vbW = gridSize + 4;
    vbH = gridSize + 4;
  }
  svg.setAttribute('viewBox', `${vbX} ${vbY} ${vbW} ${vbH}`);

  const ox = maxC >= 0 ? 0 : 2; // 内容 bbox 式 rect 用原始网格坐标；旧式保持 +2。
  for (let r = 0; r < gridSize; r++) {
    const row = String(pattern[r] || '');
    for (let c = 0; c < row.length; c++) {
      const ch = row[c];
      if (ch >= '1' && ch <= '9') {
        const px = document.createElementNS(svgNS, 'rect');
        px.setAttribute('x', String(c + ox));
        px.setAttribute('y', String(r + ox));
        px.setAttribute('width', '1');
        px.setAttribute('height', '1');
        px.setAttribute('rx', '0.18');
        px.setAttribute('fill', fillOf(ch));
        svg.appendChild(px);
      }
    }
  }
  return svg;
}
