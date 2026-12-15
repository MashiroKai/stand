// 模型配置收敛后的会话角色枚举与本地化键的静态回归。

import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = join(HERE, '..', 'src', 'main', 'resources', 'web');

// 逐字钉住的三行常量（简化批 2026-12-14 复核）：
//   · ALL_ROLES 的角色键 = **槽名**：`BOT_DEFAULT`（= 'bot-default'，后端 ModelRoles.BotDefaultSlot
//     单点）与 `subagent`——旧字面量 `'Nebula'`（拿根 agent 身份名当类别名）自 2026-12-11
//     模型类与根身份解耦后已不存在，本条随之改钉常量形态（值仍是两类）。
//   · follower 派生仍从主角色过滤（`/model` 面板的 follower 块消费它，简化批未动）。
test('模型配置枚举两类会话角色（智能体默认 + 子智能体）并从主角色派生 follower', async () => {
  const src = readFileSync(join(WEB, 'js', 'modelPanel.js'), 'utf8');
  expect(src).toContain("const ALL_ROLES = [BOT_DEFAULT, 'subagent'];");
  expect(src).toContain('const ROLES = ALL_ROLES.filter((r) => !PANEL_HIDDEN_ROLES.includes(r));');
  expect(src).toContain("const FOLLOWER_ROLES = ROLES.filter((r) => r !== BOT_DEFAULT);");
});

test('Batch 2 清理：model.roleDispatcher 键已从 zh/en 移除', async () => {
  for (const locale of ['zh-CN', 'en']) {
    const src = readFileSync(join(WEB, 'js', 'locales', `${locale}.js`), 'utf8');
    expect(src, `${locale} removes model.roleDispatcher`).not.toContain('roleDispatcher');
  }
});
