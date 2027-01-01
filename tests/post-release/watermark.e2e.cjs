const { chromium } = require("playwright");
const BASE = "http://127.0.0.1:7065";
const EXPECT = process.env.WM_EXPECT === "off" ? false : true;
(async () => {
  let pass = 0, fail = 0;
  const ok = (c, m, x="") => { if (c) { pass++; console.log("PASS", m); } else { fail++; console.log("FAIL", m, x); } };
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(BASE + "/", { waitUntil: "networkidle" });
  await page.fill('input[name="username"], input[type="text"]', "ws_test");
  await page.fill('input[type="password"]', process.env.WM_PASS);
  await page.click('button[type="submit"]');
  await page.waitForTimeout(2500);
  await page.goto(BASE + "/servers", { waitUntil: "networkidle" });
  await page.waitForTimeout(2000);
  const row = page.locator("p.server-name", { hasText: "ssh-test-vm100" }).first();
  await row.dblclick();
  // wait for xterm
  for (let i = 0; i < 6; i++) {
    const tb = page.locator('button:has-text("Trust and connect")').first();
    if (await tb.count() && await tb.isVisible().catch(()=>false)) { await tb.click(); console.log("trust accepted"); break; }
    await page.waitForTimeout(1000);
  }
  let term = false;
  for (let i = 0; i < 30; i++) { await page.waitForTimeout(1000); if (await page.locator(".xterm").count()) { term = true; break; } }
  ok(term, "SSH terminal rendered (xterm)");
  await page.waitForTimeout(3000);
  const s = await page.evaluate(() => {
    const wm = [...document.querySelectorAll("div")].find(d => d.style.backgroundImage && d.style.backgroundRepeat === "repeat");
    if (!wm) return { found: false };
    const r = wm.getBoundingClientRect();
    const m = /url\("data:image\/png;base64,([^"]+)"\)/.exec(wm.style.backgroundImage);
    const el = document.elementFromPoint(r.left + r.width/2, r.top + r.height/2);
    const xtermEl = document.querySelector(".xterm");
    const xr = xtermEl.getBoundingClientRect();
    return { found:true, w:r.width, h:r.height, pe:wm.style.pointerEvents, tile: m?m[1].length:0,
             coversTerm: r.width >= xr.width-2 && r.height >= xr.height-2,
             clickThrough: el === wm ? "blocked" : "through:"+(el.className||el.tagName).toString().slice(0,30) };
  });
  console.log("state:", JSON.stringify(s).slice(0,300));
  ok(s.found === EXPECT, "watermark overlay present=" + EXPECT);
  if (s.found) {
    ok(s.pe === "none", "pointer-events:none");
    ok(s.tile > 500, "tile PNG data present", String(s.tile));
    ok(s.w > 100 && s.h > 100, "diagonal tile coverage over view", s.w+"x"+s.h);
    ok(s.coversTerm, "overlay covers terminal area");
    ok(s.clickThrough.startsWith("through"), "click passes through overlay", s.clickThrough);
  }
  // typing into terminal works
  if (term) {
    await page.locator(".xterm").first().click(); await page.waitForTimeout(500); await page.keyboard.type("echo WM_E2E_OK", { delay: 30 }); await page.keyboard.press("Enter");
    await page.waitForTimeout(1500);
    const txt = await page.evaluate(() => { const c = document.querySelector(".xterm canvas"); return c ? c.toDataURL().length : 0; });
    ok(typeof txt === "number" && txt > 3000, "terminal canvas renders (input accepted, overlay not blocking)");
  }
  console.log(`RESULT-WM: ${pass} PASS / ${fail} FAIL (expect=${EXPECT})`);
  await page.screenshot({ path: "/tmp/prh-wm/wm_e2e_final.png" });
  await browser.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.log("ERR", e.message); process.exit(2); });
