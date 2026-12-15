// Generates the profile's monochrome dotted Activity card, with top languages (dark + light SVGs).
// Runs in GitHub Actions (see .github/workflows/stats.yml). No dependencies, Node 20+.
//
// Env:
//   GITHUB_TOKEN   provided by Actions; used for the GraphQL contribution calendar
//   STATS_TOKEN    optional personal token; if set, private repos also count toward languages
//   GH_USER        GitHub username (defaults to the repo owner)
//   STATS_DATA     optional path to a local JSON file ({days, repos}) instead of calling the API

import fs from "node:fs";
import path from "node:path";

const USER = process.env.GH_USER || (process.env.GITHUB_REPOSITORY || "dcmcamihan/").split("/")[0];
const OUT = "assets/stats";
const SKIP_LANGS = new Set(["Jupyter Notebook", "Shell", "Dockerfile", "Makefile", "Batchfile", "PowerShell"]);
const TOP_N = 6;

const THEMES = {
  dark: { title: "#E6EDF3", muted: "#8B949E", dot: "#E6EDF3", track: "#484F58", rule: "#30363D" },
  light: { title: "#1F2328", muted: "#656D76", dot: "#1F2328", track: "#AFB8C1", rule: "#D0D7DE" },
};

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/* ---------------- data ---------------- */

async function gh(url, token, body) {
  const res = await fetch(url, {
    method: body ? "POST" : "GET",
    headers: {
      "User-Agent": "profile-stats",
      Accept: "application/vnd.github+json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${res.status} ${url}: ${await res.text()}`);
  return res.json();
}

async function fetchData() {
  if (process.env.STATS_DATA) return JSON.parse(fs.readFileSync(process.env.STATS_DATA, "utf8"));
  const token = process.env.STATS_TOKEN || process.env.GITHUB_TOKEN;

  const q = `query($login:String!){user(login:$login){contributionsCollection{contributionCalendar{
    weeks{contributionDays{date contributionCount}}}}}}`;
  const cal = await gh("https://api.github.com/graphql", token, { query: q, variables: { login: USER } });
  const days = cal.data.user.contributionsCollection.contributionCalendar.weeks
    .flatMap((w) => w.contributionDays.map((d) => [d.date, d.contributionCount]));

  const listUrl = process.env.STATS_TOKEN
    ? "https://api.github.com/user/repos?affiliation=owner&per_page=100"
    : `https://api.github.com/users/${USER}/repos?type=owner&per_page=100`;
  const list = await gh(listUrl, token);
  const repos = {};
  for (const r of list) {
    if (r.fork || r.archived) continue;
    repos[r.name] = await gh(r.languages_url, token);
  }
  return { days, repos };
}

/* ---------------- activity card (monochrome, dotted) ---------------- */

const MONO = "ui-monospace,SFMono-Regular,Menlo,Consolas,monospace";
const SERIF = "Georgia,'Times New Roman',serif";

function weekly(days) {
  days = [...days].sort((a, b) => a[0].localeCompare(b[0]));
  const weeks = [];
  for (let i = 0; i < days.length; i += 7) {
    const chunk = days.slice(i, i + 7);
    weeks.push({ start: chunk[0][0], total: chunk.reduce((s, d) => s + d[1], 0) });
  }
  return { weeks, total: days.reduce((s, d) => s + d[1], 0) };
}

// Monotone cubic interpolation (Fritsch-Carlson): smooth, never dips below 0 or overshoots
function monotone(ys) {
  const n = ys.length;
  const d = [], m = new Array(n).fill(0);
  for (let i = 0; i < n - 1; i++) d[i] = ys[i + 1] - ys[i];
  m[0] = d[0] || 0; m[n - 1] = d[n - 2] || 0;
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
    if (s > 9) { const k = 3 / Math.sqrt(s); m[i] = k * a * d[i]; m[i + 1] = k * b * d[i]; }
  }
  return (t) => {
    const i = Math.min(n - 2, Math.max(0, Math.floor(t)));
    const u = t - i, u2 = u * u, u3 = u2 * u;
    return (2 * u3 - 3 * u2 + 1) * ys[i] + (u3 - 2 * u2 + u) * m[i] + (-2 * u3 + 3 * u2) * ys[i + 1] + (u3 - u2) * m[i + 1];
  };
}

function languageShares(repos) {
  // Each repo counts equally, split by its own language mix, so one huge
  // generated file (a notebook export, a bundled build) can't dominate.
  const score = {};
  for (const langs of Object.values(repos)) {
    const kept = Object.entries(langs).filter(([k]) => !SKIP_LANGS.has(k));
    const tot = kept.reduce((s, [, v]) => s + v, 0);
    if (!tot) continue;
    for (const [k, v] of kept) score[k] = (score[k] || 0) + v / tot;
  }
  const sum = Object.values(score).reduce((a, b) => a + b, 0);
  const sorted = Object.entries(score).sort((a, b) => b[1] - a[1]);
  const top = sorted.slice(0, TOP_N).map(([k, v]) => [k, v / sum]);
  const topSum = top.reduce((s, [, v]) => s + v, 0);
  return top.map(([k, v]) => [k, v / topSum]); // normalise the shown languages to 100%
}

const f1 = (n) => n.toFixed(1);

function activityCard(data, t) {
  const W = 880, PAD = 24;
  const { weeks, total } = weekly(data.days);
  const x0 = PAD, x1 = W - PAD, yTop = 150, yBase = 330, STEP = 8, FADE = 120;
  const max = Math.max(4, ...weeks.map((w) => w.total));
  const f = monotone(weeks.map((w) => w.total));
  const cols = Math.floor((x1 - x0) / STEP);
  const xs = Array.from({ length: cols + 1 }, (_, c) => x0 + c * STEP);

  let dots = "";
  let endPt = null;
  xs.forEach((x, c) => {
    const v = Math.max(0, f((c / cols) * (weeks.length - 1)));
    const y = yBase - (v / max) * (yBase - yTop);
    dots += `<circle cx="${f1(x)}" cy="${f1(y)}" r="2.4"/>`;
    for (let yy = y + STEP; yy < yBase - 2; yy += STEP) {
      const r = 2.1 * (1 - (yy - y) / FADE);
      if (r < 0.45) break;
      dots += `<circle cx="${f1(x)}" cy="${f1(yy)}" r="${r.toFixed(2)}" opacity="0.8"/>`;
    }
    if (c === cols) endPt = [x, y];
  });

  let base = "";
  for (let x = x0; x <= x1; x += STEP) base += `<circle cx="${f1(x)}" cy="${yBase + 2}" r="0.9"/>`;

  // month labels at the first week of every other month
  const months = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
  let lastMonth = -1, labels = "", k = 0;
  weeks.forEach((w, i) => {
    const m = Number(w.start.slice(5, 7)) - 1;
    if (m !== lastMonth) {
      if (k++ % 2 === 0 && i < weeks.length - 2) {
        const x = x0 + (i / (weeks.length - 1)) * (x1 - x0);
        labels += `<text x="${f1(x)}" y="${yBase + 26}" text-anchor="middle">${months[m]}</text>`;
      }
      lastMonth = m;
    }
  });

  // languages: two columns, label + dotted bar
  const langs = languageShares(data.repos);
  const topShare = langs[0] ? langs[0][1] : 1;
  const gapX = 48, colW = (W - PAD * 2 - gapX) / 2, rowY0 = 466, rowH = 66;
  let langSvg = "";
  langs.forEach(([name, share], i) => {
    const cx = PAD + (i % 2) * (colW + gapX), cy = rowY0 + Math.floor(i / 2) * rowH;
    const pct = share * 100 < 1 ? "<1%" : `${(share * 100).toFixed(share * 100 < 10 ? 1 : 0)}%`;
    let track = "", fill = "";
    const fillW = (share / topShare) * colW;
    for (let x = cx + 3; x <= cx + colW - 3; x += 7) {
      (x - cx <= fillW ? (fill += `<circle cx="${f1(x)}" cy="${cy + 18}" r="2.2"/>`) : (track += `<circle cx="${f1(x)}" cy="${cy + 18}" r="1.4"/>`));
    }
    langSvg += `<text x="${cx}" y="${cy}" font-size="15" font-family="${FONT}" fill="${t.title}">${esc(name)}</text>
<text x="${f1(cx + colW)}" y="${cy}" font-size="12" font-family="${MONO}" fill="${t.muted}" text-anchor="end">${pct}</text>
<g fill="${t.track}">${track}</g><g fill="${t.dot}">${fill}</g>\n`;
  });

  const H = rowY0 + Math.ceil(langs.length / 2) * rowH - 16;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<title>Contributions over the last 12 months and top languages</title>
<text x="${PAD}" y="40" font-family="${MONO}" font-size="12" letter-spacing="2" fill="${t.muted}">ACTIVITY / LAST 12 MONTHS</text>
<text x="${PAD}" y="118" font-family="${SERIF}" font-style="italic" font-size="84" fill="${t.title}">${total}</text>
<text x="${W - PAD}" y="86" font-family="${FONT}" font-size="15" fill="${t.muted}" text-anchor="end">contributions</text>
<text x="${W - PAD}" y="108" font-family="${FONT}" font-size="15" fill="${t.muted}" text-anchor="end">in the past year</text>
<g fill="${t.dot}">${dots}</g>
<g fill="${t.track}">${base}</g>
${endPt ? `<circle cx="${f1(endPt[0])}" cy="${f1(endPt[1])}" r="7" fill="none" stroke="${t.dot}" stroke-width="1.2"/>` : ""}
<g font-family="${MONO}" font-size="11" letter-spacing="1.5" fill="${t.muted}">${labels}</g>
<line x1="${PAD}" y1="${yBase + 56}" x2="${W - PAD}" y2="${yBase + 56}" stroke="${t.rule}"/>
<text x="${PAD}" y="${yBase + 94}" font-family="${MONO}" font-size="11" letter-spacing="2" fill="${t.muted}">TOP LANGUAGES / ACROSS MY REPOSITORIES</text>
${langSvg}</svg>`;
}

/* ---------------- main ---------------- */

const data = await fetchData();
fs.mkdirSync(OUT, { recursive: true });
for (const [name, t] of Object.entries(THEMES)) {
  fs.writeFileSync(path.join(OUT, `activity-${name}.svg`), activityCard(data, t));
}
console.log(`Wrote stats cards to ${OUT}/`);
