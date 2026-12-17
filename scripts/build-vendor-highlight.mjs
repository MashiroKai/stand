#!/usr/bin/env node
// build-vendor-highlight.mjs — 随包分发构建：按「核心 + 语言清单」重新打
// highlight.js（11.10.0）成单文件 IIFE，落进 src/main/resources/web/vendor/highlight.min.js。
// 不做整包（全部 190+ 语言）塞入：只注册 Markdown 代码围栏实际需要的语言。
//
// 复现步骤（检出内，一次性）：
//   npm install --no-save --no-package-lock highlight.js@11.10.0
//   node scripts/build-vendor-highlight.mjs
// 若 highlight.js 装在别处，可用 HIGHLIGHT_NODE_PATH 指向含 highlight.js 的 node_modules 根：
//   HIGHLIGHT_NODE_PATH=/path/to/node_modules node scripts/build-vendor-highlight.mjs
// 构建后把打印出的 sha256 / bytes 填进 package.json 的 vendorAssets.assets
// （`shasum -a 256 <file>` 可独立复核）。
//
// 装载契约（消费者 = index.html:1292 的 defer script + js/utils.js `_highlightFencedCode`）：
//   脚本在全局 `hljs` 上暴露 highlight.js 核心实例；新增语言只需在 LANGUAGES 里加一行。

import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(REPO, 'src', 'main', 'resources', 'web', 'vendor');
const OUT_FILE = join(OUT_DIR, 'highlight.min.js');
const HLJS_VERSION = '11.10.0';
const NODE_PATH = process.env.HIGHLIGHT_NODE_PATH || join(REPO, 'node_modules');

// 既有 36 语言（2026-12 前的 vendored 构建基线）+ P1-A 补充：
//   scala / dart / dockerfile / powershell / gradle / protobuf
// （toml 经 ini 的别名已可用；swift / kotlin 原本已在列。）
const LANGUAGES = [
  'bash', 'c', 'cpp', 'csharp', 'css', 'diff', 'go', 'graphql', 'ini', 'java',
  'javascript', 'json', 'kotlin', 'less', 'lua', 'makefile', 'markdown',
  'objectivec', 'perl', 'php', 'php-template', 'plaintext', 'python',
  'python-repl', 'r', 'ruby', 'rust', 'scss', 'shell', 'sql', 'swift',
  'typescript', 'vbnet', 'wasm', 'xml', 'yaml',
  'scala', 'dart', 'dockerfile', 'powershell', 'gradle', 'protobuf',
];

const imports = LANGUAGES.map((name, i) => `import l${i} from 'highlight.js/lib/languages/${name}';`).join('\n');
const registers = LANGUAGES.map((name, i) => `hljs.registerLanguage(${JSON.stringify(name)}, l${i});`).join('\n');
const ENTRY = `
import hljs from 'highlight.js/lib/core';
${imports}
${registers}
globalThis.hljs = hljs;
`;

const res = await build({
  stdin: { contents: ENTRY, resolveDir: NODE_PATH, sourcefile: 'nf-highlight-entry.js', loader: 'js' },
  nodePaths: [NODE_PATH],
  bundle: true, minify: true, format: 'iife', platform: 'browser', target: 'es2022',
  write: false, logLevel: 'warning', legalComments: 'none',
  banner: {
    js: `/*!\n  Highlight.js v${HLJS_VERSION} (core + ${LANGUAGES.length} languages; see scripts/build-vendor-highlight.mjs)\n  (c) 2006-2024 Josh Goebel <hello@joshgoebel.com> and other contributors\n  License: BSD-3-Clause\n */`,
  },
});

mkdirSync(OUT_DIR, { recursive: true });
const code = res.outputFiles[0].contents;
writeFileSync(OUT_FILE, code);

const sha256 = createHash('sha256').update(readFileSync(OUT_FILE)).digest('hex');
console.log(`wrote ${OUT_FILE}`);
console.log(`languages: ${LANGUAGES.length} (${LANGUAGES.join(',')})`);
console.log(`bytes:  ${code.length}`);
console.log(`min:    ${(code.length / 1024).toFixed(1)} KB`);
console.log(`gzip:   ${(gzipSync(code).length / 1024).toFixed(1)} KB`);
console.log(`sha256: ${sha256}`);
