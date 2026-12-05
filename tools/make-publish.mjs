// Prepare the two publishable repo trees under publish/<repo>/ (QA-01). Each holds the full
// source and tests, its own LICENSE, the Pages workflow for its own site, and is configured
// for production and release-checked. Each tree becomes a local git repo with one commit;
// nothing is pushed. The entrant (or lead) adds the remote and pushes after QA.
//
//   node tools/make-publish.mjs
import { cpSync, rmSync, mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { APP } from "./paths.mjs";
import { releaseProblems } from "./release-check.mjs";

const REPOS = [
  { repo: "qr-receipt-check", owner: "codefixerZ", site: "site-checker", url: "https://codefixerz.github.io/qr-receipt-check/", license: "LICENSE-codefixerZ" },
  { repo: "claim-desk-demo.github.io", owner: "claim-desk-demo", site: "site-claims", url: "https://claim-desk-demo.github.io/", license: "LICENSE-codefixerZ" },
];
const COPY = ["shared", "site-checker", "site-claims", "tests", "tools", "README.md", "THIRD-PARTY-NOTICES.md", ".gitignore"];
// Skip the generated trees themselves (root publish/ only: tools/publish/ holds the templates and ships).
const PUBLISH_ROOT = path.join(APP, "publish");
const SKIP = (src) => /node_modules|\.DS_Store$/.test(src) || path.resolve(src) === PUBLISH_ROOT || path.resolve(src).startsWith(PUBLISH_ROOT + path.sep);

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed in ${cwd}:\n${r.stdout}${r.stderr}`);
  return r.stdout;
}

for (const r of REPOS) {
  const dest = path.join(APP, "publish", r.repo);
  // Keep an existing tree's git history: replace everything but .git, then commit on top.
  const existing = existsSync(path.join(dest, ".git"));
  if (existing) {
    for (const name of readdirSync(dest)) if (name !== ".git") rmSync(path.join(dest, name), { recursive: true, force: true });
  } else {
    rmSync(dest, { recursive: true, force: true });
  }
  mkdirSync(dest, { recursive: true });
  for (const item of COPY) cpSync(path.join(APP, item), path.join(dest, item), { recursive: true, filter: (src) => !SKIP(src) });
  // The repo's own MIT licence (copyright holder as in the existing GitHub repo), also
  // shipped inside both site folders so `sync-lib --check` stays consistent.
  const license = readFileSync(path.join(APP, "tools/publish", r.license));
  writeFileSync(path.join(dest, "LICENSE"), license);
  for (const site of ["site-checker", "site-claims"]) writeFileSync(path.join(dest, site, "LICENSE.txt"), license);
  // Workflows: deploy this repo's site; manual live smoke test.
  mkdirSync(path.join(dest, ".github/workflows"), { recursive: true });
  const tmpl = readFileSync(path.join(APP, "tools/publish/pages.yml.tmpl"), "utf8");
  writeFileSync(path.join(dest, ".github/workflows/pages.yml"), tmpl.replaceAll("__SITE__", r.site).replaceAll("__URL__", r.url));
  cpSync(path.join(APP, "tools/publish/smoke.yml.tmpl"), path.join(dest, ".github/workflows/smoke.yml"));
  // Production is the committed configuration in the publish trees (CI re-applies it).
  process.stdout.write(run(process.execPath, [path.join(APP, "tools/configure.mjs"), "--target", "production", "--root", dest], APP).split("\n").filter((l) => /Configured|ERROR/.test(l)).join("\n") + "\n");
  const problems = releaseProblems(dest, "production");
  if (problems.length) throw new Error(`${r.repo}: release check failed:\n${problems.join("\n")}`);
  // A local git repo as the GitHub account; no remote, no push.
  if (!existing) {
    run("git", ["init", "-q", "-b", "main"], dest);
    run("git", ["config", "user.name", "codefixerZ"], dest);
    run("git", ["config", "user.email", "92312942+codefixerZ@users.noreply.github.com"], dest);
  }
  run("git", ["add", "-A"], dest);
  const message = process.env.PUBLISH_MESSAGE || `QR Receipt Check + Claim Desk source; Pages workflow deploys ${r.site}/`;
  const status = run("git", ["status", "--porcelain"], dest);
  if (status.trim()) run("git", ["commit", "-q", "-m", `${message}\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`], dest);
  console.log(`${r.repo}: ready at ${path.relative(APP, dest)} (deploys ${r.site}/ to ${r.url}); not pushed.`);
}
if (!existsSync(path.join(APP, "publish"))) throw new Error("nothing written");
