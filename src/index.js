// LessPerToken LLM Cost Check: a GitHub Action that scans LLM API calls for wasted tokens.
// It runs inside your own CI. Your code is read from the checked-out workspace and never sent anywhere;
// the only outside request is for public prices (https://lesspertoken.com/prices.json).
"use strict";
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const core = require("./core.js");

const SITE = "https://lesspertoken.com";
const MARKER = "<!-- lesspertoken-llm-cost-check -->";
const MAX_FILES = 3000, MAX_BYTES = 300000;
const SEV = { 3: ["🔴", "High"], 2: ["🟠", "Medium"], 1: ["⚪", "Low"] };

const input = (name, def) => {
  const v = process.env["INPUT_" + name.toUpperCase()];
  return v === undefined || v === "" ? def : v.trim();
};
const log = (s) => process.stdout.write(s + "\n");
const escData = (s) => String(s).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
const escProp = (s) => escData(s).replace(/:/g, "%3A").replace(/,/g, "%2C");

function listFiles(root, ignore) {
  let paths;
  try {
    paths = execFileSync("git", ["-C", root, "ls-files", "-z"], { maxBuffer: 1 << 28 }).toString().split("\0").filter(Boolean);
  } catch {
    paths = [];
    (function walk(dir) {
      for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
        if (e.name === ".git") continue;
        const p = dir ? dir + "/" + e.name : e.name;
        if (e.isDirectory()) walk(p); else paths.push(p);
      }
    })("");
  }
  const out = [];
  for (const p of paths) {
    if (!core.CODE.test(p) || core.SKIP.test(p) || core.MINIFIED.test(p)) continue;
    if (ignore.some((pre) => p === pre || p.startsWith(pre.endsWith("/") ? pre : pre + "/"))) continue;
    let st; try { st = fs.statSync(path.join(root, p)); } catch { continue; }
    if (!st.isFile() || st.size > MAX_BYTES) continue;
    out.push(p);
    if (out.length >= MAX_FILES) break;
  }
  return out;
}

async function getJSON(url, opts = {}, timeoutMs = 15000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { ...opts, signal: ctl.signal });
    if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
    return r.status === 204 ? null : await r.json();
  } finally { clearTimeout(t); }
}

function gh(token) {
  const api = process.env.GITHUB_API_URL || "https://api.github.com";
  const headers = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "lesspertoken-llm-cost-check" };
  if (token) headers.Authorization = "Bearer " + token;
  return {
    get: (p) => getJSON(api + p, { headers }),
    send: (method, p, body) => getJSON(api + p, { method, headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  };
}

async function changedFiles(client, repo, number) {
  const files = new Set();
  for (let page = 1; page <= 30; page++) {
    const batch = await client.get(`/repos/${repo}/pulls/${number}/files?per_page=100&page=${page}`);
    for (const f of batch) if (f.status !== "removed") files.add(f.filename);
    if (batch.length < 100) break;
  }
  return files;
}

function report(res, prices, ctx) {
  const server = process.env.GITHUB_SERVER_URL || "https://github.com";
  const link = (l) => `[${l.path}:${l.line}](${server}/${ctx.repo}/blob/${ctx.sha}/${l.path.split("/").map(encodeURIComponent).join("/")}#L${l.line})`;
  const abs = (u) => (u.startsWith("/") ? SITE + u : u);
  const h = [MARKER, "### LLM cost check"];
  const where = ctx.scope === "changed" ? "in the files this pull request changes" : "in this repository";
  if (!res.findings.length) {
    h.push(`✅ Nothing obvious ${where}: no missing prompt caching, broken caches, unlimited outputs or growing histories spotted.`);
  } else {
    h.push(`Found **${res.findings.length}** thing${res.findings.length === 1 ? "" : "s"} worth checking ${where}. Each one costs money on every call until it's fixed.`);
    for (const x of res.findings) {
      const [icon, label] = SEV[x.sev];
      h.push("", `#### ${icon} ${label}: ${x.title}`);
      h.push(x.locs.slice(0, 8).map(link).join(", ") + (x.locs.length > 8 ? ` and ${x.locs.length - 8} more` : ""));
      if (x.snippet) h.push("", "```", x.snippet, "```");
      h.push("", x.why);
      const prose = !x.fix.includes("\n") && /^[A-Z][^=(){}]*\.$/.test(x.fix.trim());
      h.push("", prose ? `**Fix:** ${x.fix}` : ["<details><summary>Fix</summary>", "", "```", x.fix, "```", "", "</details>"].join("\n"));
      if (x.note) h.push("", `<sub>${x.note}</sub>`);
      if (x.guide) h.push("", `[${x.guideText || "How to fix it, step by step"} →](${abs(x.guide)})`);
    }
  }
  const used = Object.values(res.used || {});
  if (used.length && prices) {
    h.push("", "<details><summary>Models named in this repo, and the cheapest route we track</summary>", "",
      "| Model | List price (in / out per 1M) | Cheapest route |", "|---|---|---|");
    for (const u of used) {
      const lp = core.listOf(u.model), c = core.cheapest(u.model);
      h.push(`| [${u.model.name}](${SITE}/models/${u.model.slug}/) | ${core.usd(lp.in)} / ${core.usd(lp.out)} | ${c.route} ${core.usd(c.in)} / ${core.usd(c.out)} |`);
    }
    h.push("", `Prices checked ${prices.checked}. LessPerToken earns a referral reward from SayGM and Engy; the table shows the cheapest route whoever it is.`, "", "</details>");
  }
  h.push("", `<sub>[LessPerToken LLM cost check](${SITE}/check/) · runs in your CI, your code never leaves GitHub · pattern-based, so it can miss things or flag something that's fine · want a person to look? [Free hand audit](${SITE}/audit/)</sub>`);
  return h.join("\n");
}

async function main() {
  const root = process.env.GITHUB_WORKSPACE || process.cwd();
  const repo = process.env.GITHUB_REPOSITORY || "";
  const event = process.env.GITHUB_EVENT_PATH && fs.existsSync(process.env.GITHUB_EVENT_PATH)
    ? JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, "utf8")) : {};
  const pr = event.pull_request;
  const token = input("token", process.env.GITHUB_TOKEN || "");
  const wantComment = input("comment", "true") !== "false";
  let scope = input("scope", "changed");
  const client = gh(token);

  // .llm-cost-check.yml: repo-level config. Line-based parser, no dependencies.
  let cfgIgnore = [], cfgDisable = [];
  const cfgPath = path.join(root, ".llm-cost-check.yml");
  if (fs.existsSync(cfgPath)) {
    let section = null;
    for (const raw of fs.readFileSync(cfgPath, "utf8").split(/\r?\n/)) {
      const line = raw.replace(/(^|\s)#.*$/, "$1").trim();
      if (!line) continue;
      const h = line.match(/^(ignore|disable):/i);
      if (h) { section = h[1].toLowerCase(); continue; }
      if (/^[A-Za-z-]+:/.test(line) && !line.startsWith("-")) { section = null; continue; }
      const item = line.replace(/^[-\s]+/, "").replace(/^\.?\//, "").replace(/["']/g, "").trim();
      if (!item) continue;
      if (section === "ignore") cfgIgnore.push(item);
      else if (section === "disable") cfgDisable.push(item.toLowerCase());
    }
    log(`Loaded .llm-cost-check.yml: ${cfgIgnore.length} extra ignore paths, ${cfgDisable.length} disabled checks.`);
  }
  const ignore = [...new Set([...input("ignore", "").split(/[,\n]/).map((x) => x.trim().replace(/^\.?\//, "")).filter(Boolean), ...cfgIgnore])];
  const paths = listFiles(root, ignore);
  if (!paths.length) { log("No Python, JavaScript or TypeScript files found. Did you run actions/checkout first?"); return; }
  const corpus = paths.map((p) => ({ path: p, text: fs.readFileSync(path.join(root, p), "utf8"), lang: /\.py$/.test(p) ? "py" : "js" }));
  log(`Read ${corpus.length} code files.`);

  let prices = null;
  try { prices = await getJSON(process.env.LESSPERTOKEN_PRICES_URL || SITE + "/prices.json", { headers: { "User-Agent": "lesspertoken-llm-cost-check" } }, 10000); }
  catch (e) { log(`Couldn't load prices (${e.message}); model price hints are skipped.`); }

  const res = core.analyze(corpus, prices, {});
  log(`${res.llmFiles.length} files call an LLM SDK; ${res.findings.length} findings across the repo.`);

  let changed = null;
  if (scope === "changed" && pr) {
    try { changed = await changedFiles(client, repo, pr.number); }
    catch (e) { log(`Couldn't list the pull request's files (${e.message}); reporting the whole repo.`); scope = "all"; }
  } else scope = "all";
  if (changed) {
    res.findings = res.findings
      .map((x) => ({ ...x, locs: x.locs.filter((l) => changed.has(l.path)) }))
      .filter((x) => x.locs.length);
  }

  if (cfgDisable.length) {
    const before = res.findings.length;
    res.findings = res.findings.filter((x) => !cfgDisable.includes(String(x.key || "").toLowerCase()));
    if (before !== res.findings.length) log(`Disabled ${before - res.findings.length} finding(s) by .llm-cost-check.yml.`);
  }

  // Inline annotations on the diff: GitHub shows up to 10 warnings per step, so the most severe go first.
  let shown = 0;
  for (const x of res.findings) for (const l of x.locs) {
    if (shown++ >= 10) break;
    const cmd = x.sev === 3 ? "warning" : "notice";
    log(`::${cmd} file=${escProp(l.path)},line=${l.line},title=${escProp("LLM cost: " + x.title)}::${escData(x.why)}`);
  }

  if (input("sarif", "true") !== "false") {
    const rules = {};
    const results = [];
    for (const x of res.findings) {
      const id = "lpt/" + (x.key || x.title);
      if (!rules[id]) rules[id] = { id, name: x.title, shortDescription: { text: String(x.why).slice(0, 512) }, properties: { tags: ["llm-cost", x.sev === 3 ? "high" : "medium"] } };
      for (const l of x.locs) results.push({ ruleId: id, level: x.sev === 3 ? "warning" : "note", message: { text: String(x.why) }, locations: [{ physicalLocation: { artifactLocation: { uri: l.path }, region: { startLine: l.line || 1 } } }] });
    }
    const sarif = { $schema: "https://json.schemastore.org/sarif-2.1.0.json", version: "2.1.0", runs: [{ tool: { driver: { name: "LessPerToken LLM Cost Check", informationUri: "https://lesspertoken.com/check/", rules: Object.values(rules) } }, results }] };
    try {
      fs.writeFileSync(path.join(root, "llm-cost-check.sarif"), JSON.stringify(sarif, null, 1));
      if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, "sarif_file=llm-cost-check.sarif\n");
      log(`Wrote SARIF (${results.length} results) to llm-cost-check.sarif. Upload it with github/codeql-action/upload-sarif to see findings in the Security tab.`);
    } catch (e) { log(`Couldn't write the SARIF file (${e.message}).`); }
  }

  const ctx = { repo, sha: (pr && pr.head && pr.head.sha) || process.env.GITHUB_SHA || "HEAD", scope };
  const body = report(res, prices, ctx);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, body.replace(MARKER, "") + "\n");
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `findings=${res.findings.length}\nhigh=${res.findings.filter((x) => x.sev === 3).length}\n`);

  if (pr && wantComment) {
    try {
      let existing = null;
      for (let page = 1; page <= 10 && !existing; page++) {
        const cs = await client.get(`/repos/${repo}/issues/${pr.number}/comments?per_page=100&page=${page}`);
        existing = cs.find((c) => (c.body || "").includes(MARKER)) || null;
        if (cs.length < 100) break;
      }
      if (existing) await client.send("PATCH", `/repos/${repo}/issues/comments/${existing.id}`, { body });
      else if (res.findings.length) await client.send("POST", `/repos/${repo}/issues/${pr.number}/comments`, { body });
      log(existing ? "Updated the cost check comment." : res.findings.length ? "Posted the cost check comment." : "Nothing to report; no comment posted.");
    } catch (e) {
      log(`Couldn't comment on the pull request (${e.message}). Give the workflow "pull-requests: write" permission; on pull requests from forks GitHub doesn't allow it, and the findings are in the job summary instead.`);
    }
  }
}

main().catch((e) => { log(`::error::LLM cost check failed: ${escData(e.stack || e.message)}`); process.exitCode = 1; });
