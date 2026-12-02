/**
 * Installing and updating Lupa: `lupa setup` links the Claude skill and shows
 * where the Figma plugin lives, `lupa update` installs the latest release, and
 * the hub checks npm for a newer release once a day so commands can mention it.
 */

import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SERVER_VERSION } from "./bridge/hub";
import { PLUGIN_URL } from "./shared/protocol";

export const PACKAGE_NAME = "figma-lupa";
const SKILL = "figma-implement";
const DAY = 24 * 60 * 60 * 1000;

/** The installed package's folder (dist/.. when bundled, src/.. in development). */
export function packageRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
}

/** Lupa runs from a git clone (npm link) rather than an npm install. */
export function isCheckout(root = packageRoot()): boolean {
  return existsSync(path.join(root, ".git"));
}

/** -1, 0 or 1 for plain x.y.z versions; a pre-release sorts before its release. */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const [core = "", pre] = v.trim().replace(/^v/, "").split("-", 2);
    return { nums: core.split(".").map((x) => Number(x) || 0), pre };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d) return Math.sign(d);
  }
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre < y.pre ? -1 : 1;
}

/* ------------------------------------------------------------------ */
/* Update check                                                        */
/* ------------------------------------------------------------------ */

export function cacheDir(): string {
  if (process.env.LUPA_CACHE_DIR) return process.env.LUPA_CACHE_DIR;
  return path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"), "lupa");
}

export const updateChecksOff = () => !!process.env.LUPA_NO_UPDATE_CHECK;

interface UpdateInfo {
  checkedAt: number;
  latest?: string;
  /** When a command last printed the notice, and for which version. */
  notifiedAt?: number;
  notified?: string;
}

function readInfo(dir: string): UpdateInfo | undefined {
  try {
    return JSON.parse(readFileSync(path.join(dir, "update.json"), "utf8")) as UpdateInfo;
  } catch {
    return undefined;
  }
}

function writeInfo(dir: string, info: UpdateInfo): void {
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "update.json"), JSON.stringify(info));
  } catch {
    /* the cache is optional */
  }
}

/** The latest version on npm, or undefined when the registry can't be reached. */
export async function fetchLatest(timeoutMs = 4_000): Promise<string | undefined> {
  try {
    const res = await fetch(`https://registry.npmjs.org/${PACKAGE_NAME}/latest`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return undefined;
    const body = (await res.json()) as { version?: unknown };
    return typeof body.version === "string" ? body.version : undefined;
  } catch {
    return undefined;
  }
}

/** Ask npm for the latest version unless that was done in the last day. The hub calls this. */
export async function refreshUpdateInfo(dir = cacheDir(), fetchVersion = fetchLatest): Promise<void> {
  if (updateChecksOff()) return;
  const info = readInfo(dir);
  if (info && Date.now() - info.checkedAt < DAY) return;
  const latest = await fetchVersion();
  // On failure, keep the old answer and try again tomorrow.
  writeInfo(dir, { ...info, checkedAt: Date.now(), latest: latest ?? info?.latest });
}

/** One line about a newer release, at most once a day per version; undefined otherwise. */
export function updateNotice(dir = cacheDir(), current = SERVER_VERSION): string | undefined {
  if (updateChecksOff()) return undefined;
  const info = readInfo(dir);
  if (!info?.latest || compareVersions(info.latest, current) <= 0) return undefined;
  if (info.notified === info.latest && info.notifiedAt && Date.now() - info.notifiedAt < DAY) return undefined;
  writeInfo(dir, { ...info, notified: info.latest, notifiedAt: Date.now() });
  return `Lupa ${info.latest} is available (this is ${current}). To update, run: lupa update`;
}

/* ------------------------------------------------------------------ */
/* setup                                                               */
/* ------------------------------------------------------------------ */

/** Where Claude Code reads user skills. */
export function skillsDirs(): string[] {
  const home = path.join(os.homedir(), ".claude", "skills");
  const config = process.env.CLAUDE_CONFIG_DIR ? path.join(process.env.CLAUDE_CONFIG_DIR, "skills") : home;
  return [...new Set([config, home])];
}

/**
 * Point `<skillsDir>/figma-implement` at the package's skill, so it changes with each update.
 * A copied skill from an older install is moved aside, not deleted. Returns one status line.
 */
export function linkSkill(skillsDir: string, source = path.join(packageRoot(), "skills", SKILL)): string {
  const link = path.join(skillsDir, SKILL);
  let stat: ReturnType<typeof lstatSync> | undefined;
  try {
    stat = lstatSync(link);
  } catch {
    /* not there yet */
  }
  let note = "";
  if (stat?.isSymbolicLink()) {
    const target = path.resolve(skillsDir, readlinkSync(link));
    if (target === source) return `✓ Claude skill: ${link} → ${source}`;
    rmSync(link);
    note = ` (it pointed at ${target})`;
  } else if (stat) {
    const backup = `${link}.old-${new Date().toISOString().slice(0, 10)}`;
    rmSync(backup, { recursive: true, force: true });
    renameSync(link, backup);
    note = ` (your copy is now ${backup}; delete it when you like)`;
  }
  mkdirSync(skillsDir, { recursive: true });
  // A junction needs no admin rights on Windows; elsewhere it is an ordinary symlink.
  symlinkSync(source, link, process.platform === "win32" ? "junction" : "dir");
  return `✓ Claude skill: linked ${link} → ${source}${note}`;
}

export interface SetupOptions {
  skillsDir?: string;
  /** The browser `compare --url` would use, or an error. */
  checkBrowser: () => Promise<string>;
  latest?: () => Promise<string | undefined>;
}

export async function setup(o: SetupOptions): Promise<string> {
  const root = packageRoot();
  const lines = [`Lupa ${SERVER_VERSION} in ${root}${isCheckout(root) ? " (a git checkout)" : ""}`, ""];

  // The skill: the user-level skills folder, plus any other folder that already has a copy.
  const dirs = o.skillsDir ? [path.resolve(o.skillsDir)] : skillsDirs().filter((d, i) => i === 0 || existsSync(path.join(d, SKILL)));
  for (const d of dirs) {
    try {
      lines.push(linkSkill(d));
    } catch (e) {
      lines.push(`✗ Claude skill: could not link it into ${d}: ${(e as Error).message}`);
    }
  }

  lines.push(`→ Figma plugin: install it once from Figma Community: ${PLUGIN_URL}`);
  const manifest = path.join(root, "plugin", "manifest.json");
  if (existsSync(path.join(root, "plugin", "dist", "code.js"))) {
    lines.push(
      `  ${isCheckout(root) ? "To run this checkout's plugin" : "If your organisation blocks Community plugins"}: Plugins → Development → Import plugin from manifest…, then pick`,
      `    ${manifest}`,
    );
  } else if (isCheckout(root)) {
    lines.push(`✗ This checkout's plugin is not built (${path.dirname(manifest)}/dist is missing). Run npm run build in ${root}.`);
  }

  try {
    lines.push(`✓ Browser for lupa compare --url: ${await o.checkBrowser()}`);
  } catch {
    lines.push("✗ Browser for lupa compare --url: none found. Run: npx playwright install chromium  (or install Google Chrome, or set LUPA_BROWSER)");
  }

  lines.push("  Optional, for MCP clients without a shell: claude mcp add --scope user lupa -- lupa mcp");

  const latest = await (o.latest ?? fetchLatest)();
  if (!latest) lines.push("  Could not reach npm to check for updates.");
  else if (compareVersions(latest, SERVER_VERSION) > 0) lines.push(`↑ Lupa ${latest} is available. Run: lupa update`);
  else lines.push("✓ Up to date.");
  return lines.join("\n");
}

/* ------------------------------------------------------------------ */
/* update                                                              */
/* ------------------------------------------------------------------ */

function npm(args: string[], inherit = false) {
  // npm is npm.cmd on Windows, which only runs through a shell.
  return spawnSync("npm", args, { stdio: inherit ? "inherit" : "pipe", encoding: "utf8", shell: process.platform === "win32" });
}

/** Install the latest release with npm. Returns the text to print and the exit code. */
export async function update(latest = fetchLatest): Promise<{ text: string; code: number }> {
  const root = packageRoot();
  if (isCheckout(root)) {
    return { code: 0, text: `This lupa runs from a git checkout. Update it with:\n  cd ${root} && git pull && npm ci && npm run build` };
  }
  const version = await latest();
  if (!version) return { code: 1, text: "Could not reach the npm registry. Check your connection and try again." };
  if (compareVersions(version, SERVER_VERSION) <= 0) return { code: 0, text: `Lupa ${SERVER_VERSION} is the latest version.` };

  const globalRoot = npm(["root", "-g"]).stdout?.trim();
  if (!globalRoot || path.resolve(globalRoot) !== path.dirname(root)) {
    return {
      code: 1,
      text: `Lupa ${version} is available, but this copy (${root}) was not installed with npm install -g. Update it with the tool that installed it, e.g. pnpm add -g ${PACKAGE_NAME}@latest.`,
    };
  }
  const res = npm(["install", "-g", `${PACKAGE_NAME}@${version}`], true);
  if (res.status !== 0) {
    return { code: 1, text: `npm install failed. Run it yourself to see why:\n  npm install -g ${PACKAGE_NAME}@latest` };
  }
  return {
    code: 0,
    text: [
      `Updated Lupa ${SERVER_VERSION} → ${version}.`,
      "- The next lupa command restarts the background hub on the new version.",
      "- If lupa then warns about the Figma plugin's version, close the plugin in Figma and run it again.",
    ].join("\n"),
  };
}
