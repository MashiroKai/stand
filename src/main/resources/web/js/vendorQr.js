// vendorQr.js — 第三方二维码编码器（/vendor/qrcode.js）的**单一按需装载点**。
//
// 同资源重复拉取专项（2026-12-16）：botMode.js（飞书绑定 QR）与 socialPanel.js
// （渠道扫码绑定 QR）此前各写一份「有全局 qrcode 就用，否则注入
// <script src="/vendor/qrcode.js">」的装载器与 promise 缓存 —— 同一 vendor 资产
// 两份装载事实（并发首用各注一次 script / 任一份失败语义漂移）。收口为单飞装载器：
//   · 按需：qrcode.js（≈58KB 源码）不在首开瀑布里，首次真实要画码才注入
//     （console-load-perf 批语义原样，loadedBy 单源 = 本文件）；
//   · 单飞：并发调用共享同一枚 promise，同一页面生命周期至多注入一次 script；
//   · 失败可重试：onerror 清缓存并 reject，调用方走各自既有 fallback 出口。
//
// 零依赖叶子模块（不 import 任何业务模块）⇒ 不会形成静态环（check-circular）。

/** @type {Promise<void>|null} */
let vendorPromise = null;

/** @returns {Promise<void>} */
export function ensureVendorQr() {
  const w = /** @type {any} */ (window);
  if (typeof w.qrcode === 'function') return Promise.resolve();
  if (!vendorPromise) {
    vendorPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = '/vendor/qrcode.js';
      script.onload = () => resolve();
      script.onerror = () => {
        vendorPromise = null; // 失败可重试：下次渲染再注入
        reject(new Error('vendor qrcode.js load failed'));
      };
      document.head.appendChild(script);
    });
  }
  return vendorPromise;
}
