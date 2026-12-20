/* Render the official calligraphy-S glyph (transparent) with Playwright.
 * Same pipeline as the icon-plan batch (Playwright real render, no global installs).
 *
 * Run from mobile/:  NODE_PATH=<repo>/node_modules node scripts/render-glyph.mjs
 * Output: icons/foreground-glyph-432.png (transparent, 432px = adaptive-icon xxxhdpi canvas)
 */
const fs = require("fs");
const { chromium } = require("playwright");

(async () => {
  const svg = fs.readFileSync("icons/glyph-paper.svg", "utf8"); // white S, for ink background
  const html =
    '<!DOCTYPE html><html><head><style>' +
    "html,body{margin:0;padding:0;background:transparent}" +
    "#target{width:432px;height:432px}" +
    "#target svg{width:100%;height:100%;display:block}" +
    "</style></head><body><div id=\"target\">" + svg + "</div></body></html>";
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 480, height: 480 } });
  await page.setContent(html);
  const el = page.locator("#target");
  await el.screenshot({ path: "icons/foreground-glyph-432.png", omitBackground: true });
  await browser.close();
  console.log("rendered icons/foreground-glyph-432.png");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
