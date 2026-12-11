// Browser check for the local trial. Requires puppeteer-core and Chrome:
// npm install puppeteer-core && node tests/e2e.mjs
import puppeteer from "puppeteer-core";

const base = process.env.BASE || "http://127.0.0.1:8765";
const shots = process.env.SHOTS || "/tmp/teacher-shots";
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME || "/usr/bin/google-chrome",
  headless: "new",
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"]
});
const page = await browser.newPage();
const errors = [];
const requests = [];
page.on("pageerror", (err) => errors.push(page.url() + " pageerror: " + err.message));
page.on("console", (msg) => {
  if (msg.type() === "error") errors.push(page.url() + " console: " + msg.text());
});
page.on("request", (req) => requests.push(req.url()));
await page.setViewport({ width: 1280, height: 900 });

async function shot(name) {
  await page.screenshot({ path: shots + "/" + name, fullPage: true });
}

function fail(message) {
  const error = new Error(message);
  error.errors = errors;
  throw error;
}

try {
  await page.goto(base + "/app/", { waitUntil: "networkidle0" });
  await page.waitForSelector("#setupNote");
  const setupText = await page.$eval("#setupNote", (el) => el.innerText);
  if (!/Setup needed/i.test(setupText)) fail("missing setup note: " + setupText);
  await shot("01-setup-needed.png");

  await page.click("#btnTrial");
  await page.waitForSelector("#className");
  await page.type("#className", "Period 3 Biology");
  await page.click("#btnCreateClass");
  await page.waitForSelector("#btnPasteSample");
  await page.click("#btnPasteSample");
  await page.waitForFunction(() => document.body.innerText.includes("4 submissions"));
  await page.click("#btnToMap");
  await page.waitForSelector("#btnToReview:not([disabled])");
  const mapText = await page.$eval("body", (el) => el.innerText);
  if (!mapText.includes("Auto-matched")) fail("fields were not auto-matched");
  await page.click("#btnToReview");
  await page.waitForSelector("#btnApproveAll");
  const before = await page.evaluate(() => window.__teacherApp.snapshot().rowCount);
  if (before !== 0) fail("rows existed before approval: " + before);
  if (!/Nothing is written until you approve/.test(await page.$eval("body", (el) => el.innerText))) fail("approval lock missing");
  await shot("02-review.png");
  await page.click("#btnApproveAll");
  await page.waitForSelector("#btnAppend:not([disabled])");
  await page.click("#btnAppend");
  await page.waitForSelector("#sheetRows");
  await page.waitForFunction(() => Number(document.querySelector("#sheetRows").dataset.count) === 4);
  await shot("03-sheet.png");
  await page.click("#btnUndo");
  await page.waitForFunction(() => Number(document.querySelector("#sheetRows").dataset.count) === 0);

  await page.click("#btnSchoologySample");
  await page.waitForSelector("#btnToReview:not([disabled])");
  await page.click("#btnToReview");
  await page.waitForSelector("#btnApproveAll");
  await page.click("#btnApproveAll");
  await page.waitForSelector("#btnAppend:not([disabled])");
  await page.click("#btnAppend");
  await page.waitForSelector("#sheetRows[data-count='6']");
  await page.click("[data-step='checkin']");
  await page.waitForSelector("#countPassing");
  const counts = await page.evaluate(() => ({
    passing: document.querySelector("#countPassing").textContent,
    work: document.querySelector("#countWork").textContent,
    failing: document.querySelector("#countFailing").textContent
  }));
  if (counts.passing !== "1" || counts.work !== "1" || counts.failing !== "1") fail("board counts " + JSON.stringify(counts));
  await shot("04-checkin.png");
  await page.click("#cciToggle");
  await page.waitForFunction(() => document.body.innerText.includes("Waiting for your approval"));
  if (!/Owen/.test(await page.$eval("#outboxList", (el) => el.innerText))) fail("Owen was not queued");
  await page.click("[data-action='msg-sent']");
  await page.waitForFunction(() => document.body.innerText.includes("nothing was actually sent"));
  await shot("05-outbox.png");

  await page.setViewport({ width: 390, height: 844 });
  await page.waitForSelector("#board");
  const mobile = await page.evaluate(() => {
    const board = document.querySelector(".board");
    const style = getComputedStyle(board);
    return {
      columns: style.gridTemplateColumns,
      scroll: document.documentElement.scrollWidth - document.documentElement.clientWidth
    };
  });
  if (!mobile.columns || mobile.columns.split(" ").length !== 1) fail("board did not stack: " + mobile.columns);
  if (mobile.scroll > 1) fail("horizontal overflow " + mobile.scroll);
  await shot("06-mobile-checkin.png");

  await page.setViewport({ width: 1280, height: 900 });
  await page.click("[data-step='sheet']");
  await page.waitForSelector("#btnExport");
  await page.click("#btnExport");
  await page.waitForFunction(() => document.querySelector("#toast").classList.contains("show") && /Exported/.test(document.querySelector("#toast").textContent));
  await page.goto(base + "/app/privacy.html", { waitUntil: "networkidle0" });
  if (!/Nothing is sold/.test(await page.$eval("body", (el) => el.innerText))) fail("privacy copy missing");
  await page.goto(base + "/app/setup.html", { waitUntil: "networkidle0" });
  if (!/anon public/.test(await page.$eval("body", (el) => el.innerText))) fail("setup page missing");
  if (errors.length) fail("console errors:\n" + errors.join("\n"));
  await page.goto(base + "/app/#/settings", { waitUntil: "networkidle0" });
  await page.waitForSelector("#btnDelete");
  await page.click("#btnDelete");
  await page.waitForSelector("#btnDeleteYes");
  await page.click("#btnDeleteYes");
  await page.waitForSelector("#setupNote");

  await page.goto(base + "/approve-and-append/", { waitUntil: "networkidle0" });
  const demo = await page.$eval("body", (el) => el.innerText);
  if (!demo.includes("Teacher app (beta)")) fail("demo link missing");
  const html = await page.content();
  if (!html.includes("https://formsubmit.co/ajax/andrescortez018745@gmail.com")) fail("formsubmit endpoint changed");
  await shot("07-demo.png");
  const root = await fetch(base + "/").then((response) => response.text());
  if (!root.includes("./approve-and-append/")) fail("root redirect missing");

  const leaked = requests.filter((url) => /formsubmit|mailto:|twilio|sendgrid|supabase\.co/i.test(url));
  if (leaked.length) fail("unexpected network request " + leaked.join(","));
  console.log("E2E OK");
} catch (err) {
  await shot("failure.png").catch(() => {});
  console.error(err);
  console.error(errors.join("\n"));
  process.exitCode = 1;
} finally {
  await browser.close();
}
