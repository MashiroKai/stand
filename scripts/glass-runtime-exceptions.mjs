#!/usr/bin/env node
// glass-runtime-exceptions.mjs — 运行时毛玻璃闸的**具名例外登记 + 违规路由**单源。
//
// 为什么单独一份：`scripts/check-glass-runtime.mjs` 顶层直接启浏览器跑门禁，不可被单测
// import；把「例外登记 + 命中路由」抽成纯模块后，负控单测（scripts/tests/
// check-glass-runtime-exceptions.test.mjs）可以证明：
//   · 例外选择器命中原 R2 违规 ⇒ 不再报错并计入「例外命中」；
//   · 换一个选择器、同样坐在 backdrop root 祖先下 ⇒ 仍然报 R2（未放宽、未关闸）。
//
// 纪律：例外只按「规则 + 场景 + 选择器 + 祖先根因」精确点名，一例一条；不放宽阈值，
// 不关掉某条判据，不做前缀/通配匹配。

export const NAMED_EXCEPTIONS = [
  {
    id: 'header-actions-pill-under-header-backdrop-root',
    rules: ['R2'],
    scenes: ['desktop-canvas'],
    sel: 'div#header-actions-pill.header-actions-pill',
    rootSel: 'div#header',
    rootFlag: 'backdropFilter=blur(24px) saturate(1.15)',
    reason: '作者裁定（2026-12-19 10:58）逐字：「右侧按钮可以是毛玻璃底没问题 不是整个顶栏都毛玻璃底啊 我们现状不是挺好的吗」——顶栏保持现状（#5422 已回滚），#header-actions-pill 坐在 #header 的 backdrop-filter 上属设计现状，不按 R2 判红；仅豁免该选择器在 desktop-canvas 场景下由 #header 这一祖先触发的那一条，其余选择器/祖先/场景照常判红。',
    match(v) {
      if (v.scene !== 'desktop-canvas') return false;
      if (v.sel !== 'div#header-actions-pill.header-actions-pill') return false;
      const roots = Array.isArray(v.root) ? v.root : [];
      return roots.some((r) => r && r.sel === 'div#header' && Array.isArray(r.flags) && r.flags.includes('backdropFilter=blur(24px) saturate(1.15)'));
    },
  },
];

/** 找命中的具名例外（规则必含 + 条目自带 match）。 */
export function findException(violation, exceptions = NAMED_EXCEPTIONS) {
  return exceptions.find((x) => x.rules.includes(violation.rule) && x.match(violation));
}

/**
 * 违规路由：命中具名例外则只记命中数，未命中一律交给 addViolation（判红）。
 * @returns {{ routeViolation: (rule: string, v: object) => boolean, exceptionHits: Map<string, number> }}
 *   routeViolation 返回 true = 被例外吞掉（未报错），false = 已记为违规。
 */
export function createViolationRouter(exceptions, addViolation) {
  const exceptionHits = new Map();
  const routeViolation = (rule, v) => {
    const ex = findException({ rule, ...v }, exceptions);
    if (ex) {
      exceptionHits.set(ex.id, (exceptionHits.get(ex.id) || 0) + 1);
      return true;
    }
    addViolation(rule, v);
    return false;
  };
  return { routeViolation, exceptionHits };
}
