/**
 * What the codebase Lupa runs in already has: colour and font variables, SVG icons and components.
 * `lupa design` points the design at them, so an agent reuses them instead of adding copies.
 */
import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { ProjectHints } from "../model/render";
import { phoenixComponents, reactComponents } from "./code-components";
import { codeIcons, iconLibraries, type CodeIcon, type IconLibrary } from "./icons";
import { tailwindConfigTheme, tailwindV3Defaults } from "./tailwind-config";
import { TAILWIND_THEME } from "./tailwind-theme";

export interface ProjectIndex {
  /** #rrggbb or #rrggbbaa → how code refers to it: var(--x), $x, @x, hsl(var(--x)). */
  colors: Map<string, string[]>;
  /** Lower-case font family → references. */
  fonts: Map<string, string[]>;
  /** SVG files by drawing (see `shapeOf`), paths relative to the current directory. */
  icons: Map<string, { file: string; nums: number[] }[]>;
  /**
   * Slug ("search-field") → where it is defined: ".search-field (components/search.css)", "src/SearchField.tsx",
   * or with its props: `<Button variant="default*|outline"> (src/components/ui/button.tsx)`.
   */
  components: Map<string, string[]>;
  /** Classes that only set text properties (.t-body { font: 400 14px/17px var(--font-text) }). */
  textStyles: TextStyle[];
  /** Icon libraries the project uses (Lucide, Heroicons), loaded when an icon is matched. */
  iconLibs?: IconLibrary[];
  /** Tailwind theme (v4 `@theme`, v3 config): text sizes and the names of font weights and tracking, for utility classes. */
  tailwind?: TailwindTheme;
  /** Set when the scan stopped before reading the whole project, so a missing match proves nothing. */
  incomplete?: string;
}

interface TailwindTheme {
  /** `--text-sm: 0.875rem` → text-sm; `own` when the project defines it rather than Tailwind's defaults. */
  text: { cls: string; size: number; lineHeight?: number; weight?: number; letterSpacing?: number; own: boolean }[];
  /** 500 → "medium" */
  weights: Map<number, string>;
  /** em → "tight" */
  tracking: Map<number, string>;
}

interface TextStyle {
  ref: string;
  family?: string;
  weight: number;
  italic: boolean;
  size: number;
  /** px, or "normal"; undefined when the rule doesn't say. */
  lineHeight?: number | "normal";
  /** px */
  letterSpacing: number;
  transform: string;
}

/** Properties a text style class may set. */
const TEXT_PROPS = /^(font(-[\w-]+)?|line-height|letter-spacing|text-transform|text-decoration[\w-]*|color|-webkit-font-smoothing|-moz-osx-font-smoothing|text-rendering)$/;

const SKIP_DIRS = new Set([
  "node_modules", "bower_components", "dist", "build", "out", "coverage", "vendor", "target",
  "storybook-static", "__pycache__", "venv", "Pods", "DerivedData", "tmp", "temp", "_build", "deps",
]);
const STYLE = /\.(css|scss|sass|less|styl|pcss)$/i;
const COMPONENT_FILE = /\.(tsx|jsx|vue|svelte|astro)$/i;
const NOT_COMPONENT = /^(index|page|layout|main|app|route|\+page|\+layout)$|\.(test|spec|stories|story)$/i;
const MAX_ENTRIES = 30000;
const MAX_MS = 2000;
const MAX_STYLES = 600;
const MAX_SVGS = 3000;
const MAX_CODE = 4000;

/**
 * Index the project under `root`, leaving out `exclude` (folders Lupa writes to).
 * In a git work tree it reads the files git doesn't ignore; elsewhere it walks the folders.
 * Undefined for the home folder or the filesystem root, and when a complete scan finds nothing usable.
 */
export async function scanProject(root: string, exclude: string[] = [], maxEntries = MAX_ENTRIES): Promise<ProjectIndex | undefined> {
  root = path.resolve(root);
  if (root === path.parse(root).root || root === os.homedir()) return undefined;
  const skip = [...new Set(exclude.map((e) => path.resolve(e)))];
  const styles: string[] = [];
  const svgs: string[] = [];
  const comps: string[] = [];
  const manifests: string[] = [];
  const elixir: string[] = [];
  const twConfigs: string[] = [];
  const shown = (p: string) => path.relative(process.cwd(), p).split(path.sep).join("/");
  let incomplete: string | undefined;
  const sort = (p: string) => {
    const name = path.basename(p);
    if (STYLE.test(name)) styles.push(p);
    else if (/\.svg$/i.test(name)) svgs.push(p);
    else if (COMPONENT_FILE.test(name)) comps.push(p);
    else if (name === "package.json" || name === "mix.exs") manifests.push(p);
    else if (name.endsWith(".ex")) elixir.push(p);
    else if (/^tailwind\.config\.(js|cjs|mjs|ts)$/.test(name)) twConfigs.push(p);
  };
  const skipped = (p: string) => skip.some((s) => p === s || p.startsWith(s + path.sep));

  const tracked = await gitFiles(root);
  if (tracked?.length) {
    for (const p of tracked) {
      const dirs = path.relative(root, p).split(path.sep).slice(0, -1);
      if (!dirs.some((d) => d.startsWith(".") || SKIP_DIRS.has(d)) && !skipped(p)) sort(p);
    }
  } else {
    const started = Date.now();
    let entries = 0;
    const walk = async (dir: string, depth: number): Promise<void> => {
      if (depth > 10) return;
      if (entries > maxEntries || Date.now() - started > MAX_MS) {
        incomplete ??= `stopped after ${entries > maxEntries ? `${maxEntries} entries` : `${MAX_MS / 1000}s`}, before ${shown(dir) || "."}`;
        return;
      }
      let list;
      try {
        list = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      entries += list.length;
      list.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const e of list) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) {
          if (!e.name.startsWith(".") && !SKIP_DIRS.has(e.name) && !skipped(p)) await walk(p, depth + 1);
        } else if (e.isFile()) sort(p);
      }
    };
    await walk(root, 0);
  }
  if (styles.length > MAX_STYLES) incomplete ??= `read only the first ${MAX_STYLES} of ${styles.length} stylesheets`;

  const idx: ProjectIndex = { colors: new Map(), fonts: new Map(), icons: new Map(), components: new Map(), textStyles: [] };
  const rules: { cls: string; decls: string; file: string }[] = [];
  const add = (m: Map<string, string[]>, key: string, ref: string) => {
    const list = m.get(key) ?? [];
    if (!list.includes(ref)) list.push(ref);
    m.set(key, list);
  };

  // Variables: name → raw value, in file order; aliases (var(--a) → --b) resolved after.
  const vars = new Map<string, string>();
  const classes = new Map<string, string>();
  // Tailwind v4: variables declared in @theme (or a plugin's theme block, like daisyUI's) become
  // utilities (--color-grey-200 → bg-grey-200); `--color-*: initial` drops Tailwind's defaults.
  let tailwind = false;
  const theme = new Set<string>();
  const resets: string[] = [];
  for (const f of styles.slice(0, MAX_STYLES)) {
    const css = await readText(f, 1_000_000);
    if (!css) continue;
    const text = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    // v4 imports "tailwindcss" or its .css parts; v3's "tailwindcss/base" and the like don't count.
    if (/@import\s+(?:url\(\s*)?["']tailwindcss(?:\/[\w-]+\.css)?["']|@theme\b/.test(text)) tailwind = true;
    for (const block of themeBlocks(text)) {
      for (const m of block.matchAll(/(?<=(?:^|[{;])\s*)(--[\w-]+)\s*:/g)) theme.add(m[1]!);
      for (const m of block.matchAll(/(--[\w-]*)\*\s*:\s*initial/g)) resets.push(m[1]!);
    }
    // The first definition of a name wins.
    const define = (re: RegExp) => {
      for (const m of text.matchAll(re)) if (!vars.has(m[1]!)) vars.set(m[1]!, m[2]!.trim());
    };
    // Declarations only: `.btn--primary:hover {` is a selector, not a variable.
    define(/(?<=(?:^|[{;])\s*)(--[\w-]+)\s*:\s*([^;{}]+)/g);
    if (/\.(scss|sass)$/i.test(f)) define(/^\s*(\$[\w-]+)\s*:\s*([^;\n]+)/gm);
    if (/\.less$/i.test(f)) define(/^\s*(@[\w-]+)\s*:\s*([^;\n]+)/gm);
    // Class roots ("btn" for .btn--primary, .btn__icon) from selectors only.
    const stem = slug(path.basename(f).replace(/\.[^.]+$/, ""));
    for (const m of text.matchAll(/(?<=^|[{};])\s*\.(-?[_a-zA-Z][\w-]*)\s*\{([^{}]*)\}/g)) {
      if (!/__|--/.test(m[1]!)) rules.push({ cls: m[1]!, decls: m[2]!, file: shown(f) });
    }
    for (const m of text.replace(/url\([^)]*\)/g, "").matchAll(/([^{};]+)\{/g)) {
      for (const c of m[1]!.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) {
        const rootClass = c[1]!.split(/__|--/)[0]!;
        if (!classes.has(rootClass) || stem === rootClass) classes.set(rootClass, shown(f));
      }
    }
  }
  // Tailwind's own theme, behind the project's, unless the project reset that namespace.
  const defaults = new Set<string>();
  if (tailwind) {
    for (const [k, v] of Object.entries(TAILWIND_THEME)) {
      // `--font-*: initial` resets font families only; font weights are their own namespace.
      if (vars.has(k) || resets.some((r) => k.startsWith(r) && !(r === "--font-" && k.startsWith("--font-weight-")))) continue;
      vars.set(k, v);
      theme.add(k);
      defaults.add(k);
    }
  }
  /** The Tailwind utility a theme variable makes: `*-grey-200` (bg-, text-, border-…), `font-sans`. */
  const utility = (name: string) => {
    if (!theme.has(name)) return undefined;
    const m = /^--(color|font)-([\w-]+)$/.exec(name);
    if (!m || (m[1] === "font" && m[2]!.startsWith("weight-"))) return undefined;
    return m[1] === "color" ? `*-${m[2]}` : `font-${m[2]}`;
  };
  const ref = (name: string, wrap?: string) => {
    const u = utility(name);
    if (u) return u;
    const r = name.startsWith("--") ? `var(${name})` : name;
    return wrap ? `${wrap}(${r})` : r;
  };
  const resolve = (value: string) => {
    let v = value;
    let alias = false;
    for (let hops = 0; hops < 5; hops++) {
      const a = /^var\(\s*(--[\w-]+)\s*\)$/.exec(v) ?? /^([$@][\w-]+)$/.exec(v);
      const next = a ? vars.get(a[1]!) : undefined;
      if (next === undefined) break;
      v = next;
      alias = true;
    }
    return { v, alias };
  };
  // Tailwind v3: the theme in tailwind.config.*, read as text, with v3's defaults unless the config replaces a key.
  if (twConfigs.length) {
    const channel = (name: string) => resolve(vars.get(name) ?? "").v || undefined;
    const replaced = new Set<string>();
    const own: [string, string][] = [];
    for (const f of twConfigs.slice(0, 8)) {
      const src = await readText(f, 200_000);
      if (!src) continue;
      const c = tailwindConfigTheme(src, channel);
      c.replaced.forEach((p) => replaced.add(p));
      own.push(...c.vars);
    }
    const add = (k: string, v: string, isDefault: boolean) => {
      if (vars.has(k)) return;
      vars.set(k, v);
      theme.add(k);
      if (isDefault) defaults.add(k);
    };
    for (const [k, v] of own) add(k, v, false);
    // `@theme` takes over from a config that only a v4 project's `@config` still points at.
    if (!tailwind) for (const [k, v] of tailwindV3Defaults(replaced)) add(k, v, true);
    tailwind = true;
  }
  // Order of the names printed for a value: the project's Tailwind utilities, then aliases
  // (--color-bg: var(--white) is the name to use), then plain definitions, then Tailwind's defaults.
  const ranked: { name: string; v: string; rank: number }[] = [];
  for (const [name, value] of vars) {
    const { v, alias } = resolve(value);
    const rank = defaults.has(name) ? 3 : utility(name) ? 0 : alias ? 1 : 2;
    ranked.push({ name, v, rank });
  }
  ranked.sort((a, b) => a.rank - b.rank);
  for (const { name, v } of ranked) {
    const c = parseColor(v);
    if (c) add(idx.colors, c.hex, ref(name, c.wrap));
    else if (/font|family|typeface/i.test(name) && !/^--(font-weight|text)-/.test(name)) {
      const fam = firstFamily(v);
      if (fam && !/^\d|^var\(/.test(fam)) add(idx.fonts, fam, ref(name));
    }
  }
  if (tailwind) idx.tailwind = tailwindTheme(theme, defaults, (name) => {
    const raw = vars.get(name);
    return raw === undefined ? undefined : resolve(raw).v;
  });

  const family = (v: string | undefined): string | undefined => {
    let x = v?.trim();
    for (let hops = 0; x && hops < 5; hops++) {
      const a = /^var\(\s*(--[\w-]+)\s*(?:,[^)]*)?\)$/.exec(x) ?? /^([$@][\w-]+)$/.exec(x);
      if (!a) break;
      x = vars.get(a[1]!);
    }
    return x ? firstFamily(x) || undefined : undefined;
  };
  for (const r of rules) {
    const t = textStyle(r.decls, family);
    if (t) idx.textStyles.push({ ...t, ref: `.${r.cls} (${r.file})` });
  }

  for (const f of svgs.slice(0, MAX_SVGS)) {
    const svg = await readText(f, 64_000);
    const s = svg && shapeOf(svg);
    if (!s) continue;
    const list = idx.icons.get(s.key) ?? [];
    list.push({ file: shown(f), nums: s.nums });
    idx.icons.set(s.key, list);
  }

  const ownIcons: CodeIcon[] = [];
  const reactIconSets = new Set<string>();
  for (const [k, f] of comps.entries()) {
    let stem = path.basename(f).replace(/\.[^.]+$/, "");
    if (/^index$/i.test(stem)) stem = path.basename(path.dirname(f));
    if (/\.(test|spec|stories|story)$/i.test(stem)) continue;
    // React components with their variant props; other files by name.
    const text = /\.(tsx|jsx)$/i.test(f) && k < MAX_CODE ? await readText(f, 200_000) : undefined;
    const found = text ? reactComponents(text) : [];
    if (text) ownIcons.push(...codeIcons(text, shown(f)));
    for (const m of text?.matchAll(/from\s+["']react-icons\/(\w+)["']/g) ?? []) reactIconSets.add(m[1]!);
    for (const c of found) add(idx.components, slug(c.name), `${c.api} (${shown(f)})`);
    if (!found.some((c) => slug(c.name) === slug(stem)) && !NOT_COMPONENT.test(stem)) add(idx.components, slug(stem), shown(f));
  }
  // Phoenix function components, outside tests.
  for (const f of elixir.filter((f) => !/(^|[/\\])test[/\\]/.test(path.relative(root, f))).slice(0, MAX_CODE)) {
    const text = await readText(f, 400_000);
    if (text) ownIcons.push(...codeIcons(text, shown(f), true));
    if (!text || !/^\s*(attr|slot)\s+:/m.test(text)) continue;
    for (const c of phoenixComponents(text)) add(idx.components, slug(c.name), `${c.api} (${shown(f)})`);
  }
  for (const [c, f] of classes) add(idx.components, c.toLowerCase(), `.${c} (${f})`);
  // Shared UI folders first; mail templates and the like last.
  const rank = (ref: string) => (/components?[/\\]ui[/\\]|core_components|_ui[/\\]|[/\\]components[/\\]/.test(ref) ? 0 : /mail|email|stories|example/i.test(ref) ? 2 : 1);
  for (const list of idx.components.values()) list.sort((a, b) => rank(a) - rank(b));

  const libs = await iconLibraries(root, manifests, ownIcons, reactIconSets).catch(() => []);
  if (libs.length) idx.iconLibs = libs;

  if (svgs.length > MAX_SVGS) incomplete ??= `read only the first ${MAX_SVGS} of ${svgs.length} SVG files`;
  if (incomplete) idx.incomplete = `project scan of ${shown(root) || "."} ${incomplete}`;

  const empty = !idx.colors.size && !idx.fonts.size && !idx.icons.size && !idx.components.size && !idx.textStyles.length && !idx.tailwind?.text.length && !idx.iconLibs;
  return empty && !incomplete ? undefined : idx;
}

/** Files under `root` that git tracks or would track (ignored ones left out); undefined outside a git work tree. */
async function gitFiles(root: string): Promise<string[] | undefined> {
  try {
    const { stdout } = await promisify(execFile)("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
      cwd: root,
      maxBuffer: 256 * 1024 * 1024,
      timeout: 10_000,
    });
    return stdout.split("\0").filter(Boolean).map((f) => path.join(root, f));
  } catch {
    return undefined;
  }
}

/** Tells the agent reading the output that a missing project match proves nothing when the scan was cut short. */
export function withScanNote(text: string, idx: ProjectIndex | undefined): string {
  if (!idx?.incomplete) return text;
  return `${text}\n\n## project scan incomplete\n${idx.incomplete}: a colour, font, icon or component without a project match may still exist, so search the code before adding a copy`;
}

/* ------------------------------------------------------------------ */
/* Tailwind v4                                                         */
/* ------------------------------------------------------------------ */

/** Bodies of `@theme {…}`, `@theme inline {…}` and `@plugin "…" {…}` blocks (daisyUI themes register colours there). */
function themeBlocks(css: string): string[] {
  const out: string[] = [];
  for (const m of css.matchAll(/@(?:theme|plugin)\b[^{;]*\{/g)) {
    let depth = 1;
    let i = m.index! + m[0].length;
    const start = i;
    for (; i < css.length && depth; i++) {
      if (css[i] === "{") depth++;
      else if (css[i] === "}") depth--;
    }
    out.push(css.slice(start, i - 1));
  }
  return out;
}

/** px of a line height: a length, a ratio of the font size, or Tailwind's `calc(1.25 / 0.875)`. */
function lineHeightPx(v: string, size: number): number | undefined {
  const c = /^calc\(\s*([\d.]+)\s*\/\s*([\d.]+)\s*\)$/.exec(v.trim());
  return c ? (parseFloat(c[1]!) / parseFloat(c[2]!)) * size : px(v, size);
}

function tailwindTheme(theme: Set<string>, defaults: Set<string>, value: (name: string) => string | undefined): TailwindTheme {
  const out: TailwindTheme = { text: [], weights: new Map(), tracking: new Map() };
  // The project's names come first in `theme`, so they win over Tailwind's for the same value.
  for (const name of theme) {
    const v = value(name);
    if (v === undefined) continue;
    let m: RegExpExecArray | null;
    if ((m = /^--font-weight-([\w-]+)$/.exec(name))) {
      const w = parseInt(v, 10);
      if (w && !out.weights.has(w)) out.weights.set(w, m[1]!);
    } else if ((m = /^--tracking-([\w-]+)$/.exec(name))) {
      const em = /^(-?[\d.]+)em$/.exec(v.trim());
      if (em && !out.tracking.has(parseFloat(em[1]!))) out.tracking.set(parseFloat(em[1]!), m[1]!);
    } else if ((m = /^--text-([\w-]+)$/.exec(name)) && !m[1]!.includes("--")) {
      const size = /[a-z%]$/i.test(v.trim()) ? px(v, 16) : undefined;
      if (!size) continue;
      const lh = value(`${name}--line-height`);
      const fw = value(`${name}--font-weight`);
      const ls = value(`${name}--letter-spacing`);
      out.text.push({
        cls: `text-${m[1]}`,
        size,
        lineHeight: lh === undefined ? undefined : lineHeightPx(lh, size),
        weight: fw === undefined ? undefined : parseInt(fw, 10) || undefined,
        letterSpacing: ls === undefined ? undefined : px(ls, size),
        own: !defaults.has(name),
      });
    }
  }
  return out;
}

const num = (x: number) => String(+x.toFixed(2));

/** Utility classes for a text spec: the theme's size, plus what differs from it (`text-sm font-medium leading-[17px]`). */
function tailwindText(tw: TailwindTheme, t: { size: number; weight: number; italic: boolean; lh?: number; ls: number; lsText?: string; transform: string }): string[] {
  const sized = tw.text.filter((x) => Math.abs(x.size - t.size) <= 0.01);
  const own = sized.filter((x) => x.own);
  return (own.length ? own : sized).map((x) => {
    const parts = [x.cls];
    if ((x.weight ?? 400) !== t.weight) parts.push(`font-${tw.weights.get(t.weight) ?? `[${t.weight}]`}`);
    if (t.italic) parts.push("italic");
    if (t.lh !== undefined && (x.lineHeight === undefined || Math.abs(x.lineHeight - t.lh) > 0.5)) parts.push(`leading-[${num(t.lh)}px]`);
    if (Math.abs((x.letterSpacing ?? 0) - t.ls) > 0.05) {
      const named = [...tw.tracking].find(([em]) => Math.abs(em * t.size - t.ls) <= 0.05);
      parts.push(named ? `tracking-${named[1]}` : `tracking-[${t.lsText ?? `${num(t.ls)}px`}]`);
    }
    if (t.transform !== "none") parts.push(t.transform);
    return parts.join(" ");
  });
}

/** `"Inter", system-ui, sans-serif` → "inter". */
function firstFamily(stack: string): string {
  return stack.split(",")[0]!.trim().replace(/^["']|["']$/g, "").toLowerCase();
}

async function readText(file: string, max: number): Promise<string | undefined> {
  try {
    const buf = await readFile(file);
    return buf.length > max ? undefined : buf.toString("utf8");
  } catch {
    return undefined;
  }
}

/** "SearchField", "search_field", "Search field" → "search-field". */
export function slug(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/* ------------------------------------------------------------------ */
/* Lookups                                                             */
/* ------------------------------------------------------------------ */

/** The project's references for a design colour (#rrggbb or #rrggbbaa); converted values may be 1 off per channel. */
export function colorRefs(idx: ProjectIndex, hex: string): string[] {
  const key = normHex(hex);
  if (!key) return [];
  const exact = idx.colors.get(key);
  if (exact) return exact;
  const want = channels(key);
  for (const [k, refs] of idx.colors) {
    const have = channels(k);
    if (have.length === want.length && have.every((v, i) => Math.abs(v - want[i]!) <= 1)) return refs;
  }
  return [];
}

export function fontRefs(idx: ProjectIndex, family: string): string[] {
  return idx.fonts.get(family.toLowerCase()) ?? [];
}

/** A project SVG that draws the same thing (any colour, stroke width or scale), if there is one. */
export function iconFile(idx: ProjectIndex, svg: string): string | undefined {
  const s = shapeOf(svg);
  if (!s) return undefined;
  return idx.icons.get(s.key)?.find((c) => c.nums.length === s.nums.length && c.nums.every((v, i) => Math.abs(v - s.nums[i]!) <= 0.01))?.file;
}

/** Where the project defines a component named like this Figma one ("Forms/Search field", "Auditor avatar"). */
export function componentRefs(idx: ProjectIndex, figmaName: string): string[] {
  const parts = figmaName.split("/").map((p) => p.trim()).filter(Boolean).reverse();
  const tries = [slug(figmaName), ...parts.map(slug)];
  const last = parts[0]?.split(/\s+/).pop();
  if (last) tries.push(slug(last));
  for (const t of tries) {
    const hit = t && idx.components.get(t);
    if (hit) return hit.slice(0, 3);
  }
  return [];
}

export function projectHints(idx: ProjectIndex): ProjectHints {
  return {
    color: (hex) => colorRefs(idx, hex),
    font: (f) => fontRefs(idx, f),
    component: (name) => componentRefs(idx, name),
    text: (spec) => textRefs(idx, spec),
  };
}

/* ------------------------------------------------------------------ */
/* Text styles                                                         */
/* ------------------------------------------------------------------ */

const WEIGHTS: Record<string, number> = { normal: 400, bold: 700, lighter: 300, bolder: 700 };

/** px of a CSS length; `em` and unitless are relative to `size`, rem to 16px. */
function px(v: string, size: number): number | undefined {
  const m = /^(-?[\d.]+)(px|rem|em|%)?$/.exec(v.trim());
  if (!m) return undefined;
  const x = parseFloat(m[1]!);
  return m[2] === "px" ? x : m[2] === "rem" ? x * 16 : m[2] === "%" ? (x * size) / 100 : x * size;
}

/** A rule that only sets text properties, as a text style; undefined for anything else or without a size. */
function textStyle(decls: string, family: (v: string | undefined) => string | undefined): Omit<TextStyle, "ref"> | undefined {
  const d: Record<string, string> = {};
  for (const part of decls.split(";")) {
    const i = part.indexOf(":");
    if (i < 0) continue;
    const k = part.slice(0, i).trim().toLowerCase();
    if (!k) continue;
    if (!TEXT_PROPS.test(k)) return undefined;
    d[k] = part.slice(i + 1).replace(/!important/i, "").trim();
  }
  let fam = d["font-family"];
  let weight = d["font-weight"];
  let style = d["font-style"];
  let size = d["font-size"];
  let lh = d["line-height"];
  if (d.font) {
    const m = /^(?:(italic|oblique|normal)\s+)?(?:(normal|bold|bolder|lighter|\d{3})\s+)?([\d.]+(?:px|rem|em))(?:\s*\/\s*([\d.]+(?:px|rem|em|%)?|normal))?\s+(.+)$/.exec(d.font);
    if (!m) return undefined;
    [style, weight, size, lh, fam] = [m[1] ?? style, m[2] ?? weight, m[3], m[4] ?? lh, m[5]];
  }
  const fontSize = size ? px(size, 16) : undefined;
  if (!fontSize) return undefined;
  const w = weight ? (WEIGHTS[weight] ?? parseInt(weight, 10)) : 400;
  const ls = d["letter-spacing"] && d["letter-spacing"] !== "normal" ? px(d["letter-spacing"], fontSize) : 0;
  return {
    family: family(fam),
    weight: w,
    italic: /italic|oblique/.test(style ?? ""),
    size: fontSize,
    lineHeight: lh === undefined ? undefined : lh === "normal" ? "normal" : px(lh, fontSize),
    letterSpacing: ls ?? 0,
    transform: d["text-transform"] ?? "none",
  };
}

/**
 * Classes matching a typography spec as Lupa prints it:
 * `Family 500 [italic] ["Style"] 14/normal≈17 [ls:0.6px|0.05em] [uppercase]`.
 */
export function textRefs(idx: ProjectIndex, spec: string): string[] {
  const m = /^(?<family>.+?) (?<weight>\d+)(?<italic> italic)?(?: "[^"]*")? (?<size>[\d.]+)\/(?<lh>normal|[\d.]+%?)(?:≈(?<measured>[\d.]+))?(?<rest>.*)$/.exec(spec);
  if (!m?.groups) return [];
  const g = m.groups as { family: string; weight: string; italic?: string; size: string; lh: string; measured?: string; rest: string };
  const size = parseFloat(g.size);
  // Line height in px: Figma's measured one first; an unmeasured "normal" stays unknown.
  let lh: number | undefined;
  if (g.measured) lh = parseFloat(g.measured);
  else if (g.lh.endsWith("%")) lh = (parseFloat(g.lh) * size) / 100;
  else if (g.lh !== "normal") lh = parseFloat(g.lh);
  const lsm = /\bls:(-?[\d.]+)(px|em)/.exec(g.rest);
  const ls = lsm ? (lsm[2] === "em" ? parseFloat(lsm[1]!) * size : parseFloat(lsm[1]!)) : 0;
  const transform = /\b(uppercase|lowercase|capitalize)\b/.exec(g.rest)?.[1] ?? "none";
  const fam = g.family.toLowerCase();
  const tw = idx.tailwind
    ? tailwindText(idx.tailwind, { size, weight: Number(g.weight), italic: !!g.italic, lh, ls, lsText: lsm ? `${lsm[1]}${lsm[2]}` : undefined, transform })
    : [];
  const classes = idx.textStyles
    .filter((t) => {
      if (t.size !== size && Math.abs(t.size - size) > 0.01) return false;
      if (t.weight !== Number(g.weight) || t.italic !== !!g.italic || t.transform !== transform) return false;
      if (Math.abs(t.letterSpacing - ls) > 0.05) return false;
      // A rule without a family inherits one: only an exact line height makes it this style.
      if (t.family ? t.family !== fam : typeof t.lineHeight !== "number") return false;
      if (t.lineHeight === "normal") return g.lh === "normal";
      // An unmeasured "normal" can't be checked against a rule's line height.
      if (lh === undefined) return true;
      return typeof t.lineHeight === "number" && Math.abs(t.lineHeight - lh) <= 0.5;
    })
    .map((t) => t.ref);
  return [...classes, ...tw].slice(0, 3);
}

/* ------------------------------------------------------------------ */
/* Colours                                                             */
/* ------------------------------------------------------------------ */

const hex2 = (v: number) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0");

function normHex(h: string): string | undefined {
  const m = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(h.trim());
  if (!m) return undefined;
  let s = m[1]!.toLowerCase();
  if (s.length <= 4) s = [...s].map((c) => c + c).join("");
  return s.length === 8 && s.endsWith("ff") ? `#${s.slice(0, 6)}` : `#${s}`;
}

function channels(hex: string): number[] {
  const s = hex.slice(1);
  const out: number[] = [];
  for (let i = 0; i < s.length; i += 2) out.push(parseInt(s.slice(i, i + 2), 16));
  return out;
}

function toHex(r: number, g: number, b: number, a = 1): string {
  return `#${hex2(r)}${hex2(g)}${hex2(b)}${a < 0.999 ? hex2(a * 255) : ""}`;
}

const pct = (s: string, full: number) => (s.endsWith("%") ? (parseFloat(s) / 100) * full : parseFloat(s));

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0) * 255, f(8) * 255, f(4) * 255];
}

function oklchToRgb(l: number, c: number, h: number): [number, number, number] {
  const hr = (h * Math.PI) / 180;
  const a = c * Math.cos(hr);
  const b = c * Math.sin(hr);
  const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const lin = [
    4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_,
    -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_,
    -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_,
  ];
  const gamma = (x: number) => (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055) * 255;
  return [gamma(lin[0]!), gamma(lin[1]!), gamma(lin[2]!)];
}

/** A CSS colour value as hex, and the function code wraps a bare-channel variable in (shadcn's `--x: 0 0% 100%`). */
export function parseColor(value: string): { hex: string; wrap?: string } | undefined {
  const v = value.replace(/!important/i, "").trim().toLowerCase();
  const hex = normHex(v);
  if (hex) return { hex };
  if (v === "white") return { hex: "#ffffff" };
  if (v === "black") return { hex: "#000000" };
  const fn = /^(rgba?|hsla?|oklch)\(\s*([^)]*)\)$/.exec(v);
  const bare = /^(-?[\d.]+)(?:deg)?\s+([\d.]+%)\s+([\d.]+%)$/.exec(v);
  const args = fn ? fn[2]!.split(/[\s,/]+/).filter(Boolean) : bare ? [bare[1]!, bare[2]!, bare[3]!] : undefined;
  if (!args || args.length < 3 || args.some((a) => !/^-?[\d.]+(%|deg)?$/.test(a))) return undefined;
  const alpha = args[3] !== undefined ? pct(args[3], 1) : 1;
  const kind = fn ? fn[1]!.replace(/a$/, "") : "hsl";
  let rgb: [number, number, number];
  if (kind === "rgb") rgb = [pct(args[0]!, 255), pct(args[1]!, 255), pct(args[2]!, 255)];
  else if (kind === "hsl") rgb = hslToRgb(parseFloat(args[0]!), pct(args[1]!, 1), pct(args[2]!, 1));
  else rgb = oklchToRgb(pct(args[0]!, 1), pct(args[1]!, 0.4), parseFloat(args[2]!));
  return { hex: toHex(...rgb, alpha), ...(bare ? { wrap: "hsl" } : {}) };
}

/* ------------------------------------------------------------------ */
/* Icon drawings                                                       */
/* ------------------------------------------------------------------ */

/**
 * An SVG's drawing, independent of colour, stroke width and size: the visible shapes' commands
 * (`key`) and their coordinates as fractions of the viewBox (`nums`). Paths are made absolute,
 * so "l5 5" and "L10 12" from different exporters compare equal. Masks and clip paths don't count.
 */
export function shapeOf(svg: string): { key: string; nums: number[] } | undefined {
  const rootTag = /<svg\b[^>]*>/i.exec(svg)?.[0];
  if (!rootTag) return undefined;
  const root = attrs(rootTag);
  const vb = (root.viewBox ?? `0 0 ${parseFloat(root.width ?? "")} ${parseFloat(root.height ?? "")}`).split(/[\s,]+/).map(Number);
  const [vx, vy, vw, vh] = vb as [number, number, number, number];
  if (vb.length !== 4 || !(vw > 0) || !(vh > 0)) return undefined;
  const body = svg.replace(/<(mask|clipPath|defs|title|desc)\b[\s\S]*?<\/\1>/gi, "");
  // Coordinates as fractions of the viewBox; sizes as fractions of its width; flags and angles as they are.
  const scaled: Record<Val[1], (v: number) => number> = { x: (v) => (v - vx) / vw, y: (v) => (v - vy) / vh, s: (v) => v / vw, r: (v) => v };
  const keys: string[] = [];
  const nums: number[] = [];
  for (const m of body.matchAll(/<(path|rect|circle|ellipse|line|polyline|polygon)\b([^>]*)>/gi)) {
    const a = attrs(m[2]!);
    const fill = a.fill ?? root.fill ?? "black";
    const stroke = a.stroke ?? root.stroke ?? "none";
    if ((fill === "none" || fill === "transparent") && (stroke === "none" || stroke === "transparent")) continue;
    if (a.opacity === "0" || a.visibility === "hidden" || a.display === "none") continue;
    const g = geometry(m[1]!.toLowerCase(), a);
    if (!g) return undefined;
    keys.push(g.key);
    for (const [v, axis] of g.vals) nums.push(scaled[axis](v));
  }
  return keys.length ? { key: keys.join("|"), nums } : undefined;
}

function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([\w:-]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) out[m[1]!] = m[3] ?? m[4] ?? "";
  // style="fill:none;stroke:#000" counts like the attributes.
  for (const d of (out.style ?? "").split(";")) {
    const [k, v] = d.split(":").map((s) => s?.trim());
    if (k && v) out[k] = v;
  }
  return out;
}

type Val = [number, "x" | "y" | "s" | "r"];

function geometry(tag: string, a: Record<string, string>): { key: string; vals: Val[] } | undefined {
  const f = (k: string) => parseFloat(a[k] ?? "0") || 0;
  switch (tag) {
    case "path":
      return a.d ? absolutePath(a.d) : undefined;
    case "rect":
      return { key: "R", vals: [[f("x"), "x"], [f("y"), "y"], [f("width"), "s"], [f("height"), "s"], [f("rx") || f("ry"), "s"]] };
    case "circle":
      return { key: "O", vals: [[f("cx"), "x"], [f("cy"), "y"], [f("r"), "s"]] };
    case "ellipse":
      return { key: "E", vals: [[f("cx"), "x"], [f("cy"), "y"], [f("rx"), "s"], [f("ry"), "s"]] };
    case "line":
      return { key: "ML", vals: [[f("x1"), "x"], [f("y1"), "y"], [f("x2"), "x"], [f("y2"), "y"]] };
    default: {
      const pts = (a.points ?? "").trim().split(/[\s,]+/).map(Number);
      if (pts.length < 4 || pts.some(Number.isNaN)) return undefined;
      const vals: Val[] = pts.map((v, i) => [v, i % 2 ? "y" : "x"]);
      return { key: "M" + "L".repeat(pts.length / 2 - 1) + (tag === "polygon" ? "Z" : ""), vals };
    }
  }
}

const ARGS: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };

/** Path data with every command absolute; H and V become L. */
function absolutePath(d: string): { key: string; vals: Val[] } | undefined {
  const NUM = /[\s,]*(-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/y;
  const FLAG = /[\s,]*([01])/y;
  const CMD = /[\s,]*([MmLlHhVvCcSsQqTtAaZz])/y;
  let i = 0;
  const read = (re: RegExp): string | undefined => {
    re.lastIndex = i;
    const m = re.exec(d);
    if (!m) return undefined;
    i = re.lastIndex;
    return m[1];
  };
  const atEnd = () => /^[\s,]*$/.test(d.slice(i));
  let key = "";
  const vals: Val[] = [];
  let x = 0, y = 0, sx = 0, sy = 0;
  let cmd = "";
  while (i < d.length) {
    const c = read(CMD);
    if (c) cmd = c;
    else if (!cmd || /[Zz]/.test(cmd)) {
      if (atEnd()) break;
      return undefined;
    } else if (cmd === "M") cmd = "L";
    else if (cmd === "m") cmd = "l";
    const up = cmd.toUpperCase();
    const rel = cmd !== up;
    if (up === "Z") {
      key += "Z";
      x = sx;
      y = sy;
      continue;
    }
    const n: number[] = [];
    for (let k = 0; k < ARGS[up]!; k++) {
      const s = up === "A" && (k === 3 || k === 4) ? read(FLAG) : read(NUM);
      // Only separators after the last repeated command end the path; anything else is malformed.
      if (s === undefined) return k === 0 && !c && atEnd() ? { key, vals } : undefined;
      n.push(Number(s));
    }
    const ox = rel ? x : 0;
    const oy = rel ? y : 0;
    if (up === "H") {
      x = n[0]! + ox;
      key += "L";
      vals.push([x, "x"], [y, "y"]);
    } else if (up === "V") {
      y = n[0]! + oy;
      key += "L";
      vals.push([x, "x"], [y, "y"]);
    } else if (up === "A") {
      x = n[5]! + ox;
      y = n[6]! + oy;
      key += "A";
      vals.push([n[0]!, "s"], [n[1]!, "s"], [n[2]!, "r"], [n[3]!, "r"], [n[4]!, "r"], [x, "x"], [y, "y"]);
    } else {
      for (let k = 0; k < n.length; k += 2) vals.push([n[k]! + ox, "x"], [n[k + 1]! + oy, "y"]);
      x = n[n.length - 2]! + ox;
      y = n[n.length - 1]! + oy;
      key += up;
      if (up === "M") {
        sx = x;
        sy = y;
      }
    }
  }
  return { key, vals };
}
