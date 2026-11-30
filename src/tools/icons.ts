/**
 * Icon libraries a project uses (Lucide, Heroicons, react-icons, in React and in Phoenix) and a drawing
 * matcher that finds the library icon a Figma SVG shows, so the agent uses the library's
 * component instead of a copied SVG file.
 */
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

export interface IconLibrary {
  /** "lucide-react", "heroicons (Phoenix)", "project" … */
  name: string;
  load(): Promise<LibraryIcon[]>;
}

/** An icon component of the project itself, as found in its source. */
export interface CodeIcon {
  usage: string;
  name: string;
  svg: string;
}

export interface LibraryIcon {
  /** How code uses it: `<ChevronDown /> from lucide-react`, `<.icon name="hero-x-mark" />`. */
  usage: string;
  /** Icon name as the library spells it in files ("chevron-down"). */
  name: string;
  points: Points;
}

/** Sample points along an icon's lines, as fractions of its viewBox, plus their bounds. */
interface Points {
  xy: Float64Array;
  box: [number, number, number, number];
  /** Whether the shapes are stroked lines, filled outlines, or both. */
  kind: "stroke" | "fill" | "mixed";
  /** Total length of the lines, in the same units as `xy`. */
  len: number;
}

/* ------------------------------------------------------------------ */
/* Finding the libraries                                               */
/* ------------------------------------------------------------------ */

const pascal = (s: string) => s.replace(/(^|[-_])([a-z0-9])/g, (_, __, c: string) => c.toUpperCase());

async function exists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

/** The installed package folder: next to the package.json, or hoisted to a folder above it (workspaces), up to `root`. */
async function installed(from: string, root: string, pkg: string): Promise<string | undefined> {
  for (let dir = from; ; dir = path.dirname(dir)) {
    const p = path.join(dir, "node_modules", pkg);
    if (await exists(p)) return p;
    if (dir === root || path.dirname(dir) === dir || !dir.startsWith(root)) return undefined;
  }
}

async function files(dir: string, re: RegExp): Promise<string[]> {
  try {
    return (await readdir(dir)).filter((f) => re.test(f)).sort().map((f) => path.join(dir, f));
  } catch {
    return [];
  }
}

function once<T>(f: () => Promise<T>): () => Promise<T> {
  let p: Promise<T> | undefined;
  return () => (p ??= f());
}

/** Heroicons' four sets, with the suffix Phoenix's `hero-` classes give each and the React import path. */
const HERO_SETS = [
  { dir: "24/outline", suffix: "", stroke: true },
  { dir: "24/solid", suffix: "-solid", stroke: false },
  { dir: "20/solid", suffix: "-mini", stroke: false },
  { dir: "16/solid", suffix: "-micro", stroke: false },
];

/** SVG files of one folder as library icons. */
async function svgFolder(dir: string, usage: (name: string) => string): Promise<LibraryIcon[]> {
  const out: LibraryIcon[] = [];
  for (const f of await files(dir, /\.svg$/i)) {
    const svg = await readFile(f, "utf8").catch(() => "");
    const points = pointsOf(svg);
    const name = path.basename(f, ".svg");
    if (points) out.push({ usage: usage(name), name, points });
  }
  return out;
}

/** lucide-react / lucide-vue-next modules: `__iconNode = [["path", { d: "…" }], …]`. */
async function lucideModules(pkgDir: string, pkg: string): Promise<LibraryIcon[]> {
  const out: LibraryIcon[] = [];
  for (const f of await files(path.join(pkgDir, "dist/esm/icons"), /\.m?js$/)) {
    const js = await readFile(f, "utf8").catch(() => "");
    const els = [...js.matchAll(/\[\s*"(path|circle|rect|ellipse|line|polyline|polygon)"\s*,\s*\{([^}]*)\}\s*\]/g)];
    if (!els.length) continue;
    const body = els
      .map((m) => `<${m[1]} ${[...m[2]!.matchAll(/(\w+)\s*:\s*"([^"]*)"/g)].filter((a) => a[1] !== "key").map((a) => `${a[1]}="${a[2]}"`).join(" ")}/>`)
      .join("");
    const points = pointsOf(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor">${body}</svg>`);
    const name = path.basename(f).replace(/\.m?js$/, "");
    if (points) out.push({ usage: `<${pascal(name)} /> from ${pkg}`, name, points });
  }
  return out;
}

/** @heroicons/react modules: `React.createElement("path", { …, d: "…" })`. */
async function heroReact(pkgDir: string): Promise<LibraryIcon[]> {
  const out: LibraryIcon[] = [];
  for (const set of HERO_SETS) {
    for (const f of await files(path.join(pkgDir, set.dir), /Icon\.js$/)) {
      const js = await readFile(f, "utf8").catch(() => "");
      const ds = [...js.matchAll(/\bd:\s*"([^"]+)"/g)].map((m) => `<path d="${m[1]}"/>`).join("");
      const size = set.dir.split("/")[0];
      const points = pointsOf(`<svg viewBox="0 0 ${size} ${size}" ${set.stroke ? 'fill="none" stroke="currentColor"' : ""}>${ds}</svg>`);
      const comp = path.basename(f, ".js");
      const name = comp.replace(/Icon$/, "").replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
      if (points) out.push({ usage: `<${comp} /> from @heroicons/react/${set.dir}`, name, points });
    }
  }
  return out;
}

type GenNode = { tag: string; attr?: Record<string, string>; child?: GenNode[] };

/** A react-icons tree as SVG markup; camelCase props become attributes. */
function genSvg(n: GenNode): string {
  const attrs = Object.entries(n.attr ?? {})
    .map(([k, v]) => `${k === "viewBox" ? k : k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}="${String(v).replace(/"/g, "&quot;")}"`)
    .join(" ");
  return `<${n.tag} ${attrs}>${(n.child ?? []).map(genSvg).join("")}</${n.tag}>`;
}

/**
 * One react-icons set (`react-icons/lu`): `export function LuMail (props) { return GenIcon({…})(props) }`.
 * GenIcon fills with currentColor; its default stroke has width 0, so only a set's own stroke counts.
 */
async function reactIcons(pkgDir: string, set: string): Promise<LibraryIcon[]> {
  const out: LibraryIcon[] = [];
  const js = await readFile(path.join(pkgDir, set, "index.mjs"), "utf8").catch(() => "");
  for (const m of js.matchAll(/export function (\w+) \(props\) \{\s*return GenIcon\((\{.*\})\)\(props\)/g)) {
    let tree: GenNode;
    try {
      tree = JSON.parse(m[2]!) as GenNode;
    } catch {
      continue;
    }
    const points = pointsOf(genSvg({ ...tree, attr: { fill: "currentColor", ...tree.attr } }));
    const comp = m[1]!;
    if (points) out.push({ usage: `<${comp} /> from react-icons/${set}`, name: kebab(comp.replace(/^[A-Z][a-z]*/, "")), points });
  }
  return out;
}

/** Heroicons SVG folders (`optimized/` in the mix dependency, the npm package's root) as Phoenix `hero-` classes. */
async function heroPhoenix(base: string): Promise<LibraryIcon[]> {
  const out: LibraryIcon[] = [];
  for (const set of HERO_SETS) out.push(...(await svgFolder(path.join(base, set.dir), (n) => `<.icon name="hero-${n}${set.suffix}" />`)));
  return out;
}

const kebab = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, "$1-$2").replace(/_/g, "-").toLowerCase();

/** JSX/HEEx attribute expressions (`width={size}`, `{...props}`) made plain SVG. */
const plainSvg = (svg: string) => svg.replace(/\{\.\.\.[^{}]*\}/g, "").replace(/([\w:-]+)=\{[^{}]*\}/g, '$1="currentColor"');

/**
 * Components of a source file that render nothing but an `<svg>`: React components
 * (`export function PlusIcon() { return <svg …> }`) and Phoenix ones (`def plus_icon(assigns)` with `~H"<svg …>"`).
 */
export function codeIcons(src: string, file: string, phoenix = false): CodeIcon[] {
  const out: CodeIcon[] = [];
  if (!src.includes("<svg")) return out;
  if (phoenix) {
    for (const m of src.matchAll(/\bdef\s+(\w+)\(assigns\)[^~]*?~H"""\s*(<svg\b[\s\S]*?<\/svg>)\s*"""/g)) {
      out.push({ usage: `<.${m[1]} /> (${file})`, name: kebab(m[1]!).replace(/-?icon-?/, ""), svg: plainSvg(m[2]!) });
    }
    return out;
  }
  const defs = [...src.matchAll(/(?:function\s+([A-Z]\w*)|(?:const|let)\s+([A-Z]\w*)\s*(?::[^=]+)?=)/g)];
  for (const m of src.matchAll(/(?:return|=>)\s*\(?\s*(<svg\b[\s\S]*?<\/svg>)/g)) {
    const def = defs.filter((d) => d.index! < m.index!).pop();
    const name = def?.[1] ?? def?.[2];
    if (!name || !new RegExp(`export\\b[^\\n]*\\b${name}\\b`).test(src) || out.some((o) => o.usage.startsWith(`<${name} `))) continue;
    out.push({ usage: `<${name} /> (${file})`, name: kebab(name.replace(/Icon$/, "")), svg: plainSvg(m[1]!) });
  }
  return out;
}

/** The bracketed value starting at `open` (`[` or `{`), skipping strings. */
function bracketed(t: string, open: number): string {
  let depth = 0;
  for (let i = open; i < t.length; i++) {
    const c = t[i]!;
    if (c === '"' || c === "'" || c === "`") {
      for (i++; i < t.length && t[i] !== c; i++) if (t[i] === "\\") i++;
    } else if (c === "[" || c === "{") depth++;
    else if ((c === "]" || c === "}") && --depth === 0) return t.slice(open, i + 1);
  }
  return t.slice(open);
}

/**
 * Packages the project's lint rules forbid importing: named in the options of eslint/oxlint's
 * `no-restricted-imports` (biome's `noRestrictedImports`), or in the `import … from 'pkg'`
 * pattern of an ast-grep rule.
 */
async function bannedImports(root: string, pkgs: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  const quoted = (t: string, p: string) => t.includes(`'${p}'`) || t.includes(`"${p}"`);
  const names = [".oxlintrc.json", ".eslintrc", ".eslintrc.json", ".eslintrc.js", ".eslintrc.cjs", "eslint.config.js", "eslint.config.mjs", "eslint.config.cjs", "eslint.config.ts", "biome.json", "biome.jsonc"];
  for (const n of names) {
    const t = await readFile(path.join(root, n), "utf8").catch(() => "");
    for (const m of t.matchAll(/(?:no-restricted-imports|noRestrictedImports)["']?\s*[:=]\s*/g)) {
      const at = m.index! + m[0].length;
      if (t[at] !== "[" && t[at] !== "{") continue; // "off", "error" without options
      const opts = bracketed(t, at);
      if (/^\[\s*["']off["']|^\[\s*0\b/.test(opts)) continue;
      for (const p of pkgs) if (quoted(opts, p)) out.add(p);
    }
  }
  // ast-grep rules, in the folders sgconfig.yml names.
  const sg = await readFile(path.join(root, "sgconfig.yml"), "utf8").catch(() => "");
  const dirs = [...(/ruleDirs:\s*((?:\n\s*-\s*.+)+)/.exec(sg)?.[1] ?? "").matchAll(/-\s*["']?([^"'\n]+)/g)].map((m) => m[1]!.trim());
  for (const d of dirs) {
    for (const f of await files(path.join(root, d), /\.ya?ml$/)) {
      const t = await readFile(f, "utf8").catch(() => "");
      if (/^\s*severity:\s*off\b/m.test(t)) continue;
      for (const line of t.split("\n").filter((l) => /^\s*(?:-\s*)?pattern:/.test(l))) {
        for (const p of pkgs) if (/\b(?:from|import|require\s*\()/.test(line) && quoted(line, p)) out.add(p);
      }
    }
  }
  return out;
}

const ICON_PACKAGES = ["lucide-react", "lucide-vue-next", "@heroicons/react", "heroicons", "lucide-static", "react-icons"];

/**
 * The icon libraries the project declares (package.json files, mix.exs) and has installed.
 * Of react-icons, only the sets the code imports (`reactIconSets`: "lu", "fa6"…).
 * Nothing is read until a library's `load` is called.
 */
export async function iconLibraries(root: string, manifests: string[], own: CodeIcon[] = [], reactIconSets: Iterable<string> = []): Promise<IconLibrary[]> {
  const libs = new Map<string, IconLibrary>();
  // The project's own icon components come first: a match there beats a library's.
  if (own.length) {
    libs.set("project", {
      name: "project",
      load: once(async () => own.flatMap((i) => {
        const points = pointsOf(i.svg);
        return points ? [{ usage: i.usage, name: i.name, points }] : [];
      })),
    });
  }
  const banned = await bannedImports(root, ICON_PACKAGES);
  const add = (name: string, load: () => Promise<LibraryIcon[]>) => {
    if (!libs.has(name)) libs.set(name, { name, load: once(load) });
  };
  const phoenix = manifests.some((m) => path.basename(m) === "mix.exs");
  for (const m of manifests) {
    const dir = path.dirname(m);
    const text = await readFile(m, "utf8").catch(() => "");
    if (path.basename(m) === "mix.exs") {
      if (/\{:heroicons\b/.test(text)) {
        const base = path.join(root, "deps/heroicons/optimized");
        if (await exists(base)) add("heroicons (Phoenix)", () => heroPhoenix(base));
      }
      if (/\{:lucide_icons\b/.test(text)) {
        const base = path.join(root, "deps/lucide_icons/priv/node_modules/lucide-static/icons");
        if (await exists(base)) add("lucide_icons", () => svgFolder(base, (n) => `<Lucideicons.${n.replace(/-/g, "_")} />`));
      }
      continue;
    }
    let deps: Record<string, string> = {};
    try {
      const pkg = JSON.parse(text) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
      deps = { ...pkg.dependencies, ...pkg.devDependencies };
    } catch {
      continue;
    }
    for (const pkg of ICON_PACKAGES) {
      if (!(pkg in deps) || banned.has(pkg)) continue;
      const at = await installed(dir, root, pkg);
      if (!at) continue;
      if (pkg === "lucide-react" || pkg === "lucide-vue-next") add(pkg, () => lucideModules(at, pkg));
      else if (pkg === "@heroicons/react") add(pkg, () => heroReact(at));
      // Phoenix projects bundle the npm package through a Tailwind plugin as `hero-` classes.
      else if (pkg === "heroicons" && phoenix) add("heroicons (Phoenix)", () => heroPhoenix(at));
      else if (pkg === "lucide-static") {
        add(pkg, () => svgFolder(path.join(at, "icons"), (n) => `lucide-static/icons/${n}.svg`));
      } else if (pkg === "react-icons") {
        for (const set of reactIconSets) {
          if (/^[a-z0-9]+$/.test(set) && (await exists(path.join(at, set, "index.mjs")))) add(`react-icons/${set}`, () => reactIcons(at, set));
        }
      }
    }
  }
  return [...libs.values()];
}

/* ------------------------------------------------------------------ */
/* Matching                                                            */
/* ------------------------------------------------------------------ */

/**
 * The library icon a Figma SVG draws, if one matches. The comparison is on points along the
 * lines, so it holds across path encodings (arcs vs curves, merged paths), stroke widths and
 * strokes Figma exported as outlines: then every point sits about half a stroke away from the
 * library's centre line, a constant offset rather than a different shape.
 */
export async function matchLibraryIcon(libs: IconLibrary[], svg: string, layerName = ""): Promise<LibraryIcon | undefined> {
  if (!libs.length) return undefined;
  const p = pointsOf(svg);
  if (!p) return undefined;
  const wanted = layerName.split("/").pop()!.trim().toLowerCase().replace(/icon$/i, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const icons = (await Promise.all(libs.map(async (lib) => (await lib.load()).map((icon) => ({ icon, own: lib.name === "project" }))))).flat();
  // First as drawn in their frames; failing that, the same drawing at another size or in a cropped frame.
  for (const fit of [false, true]) {
    const a = fit ? fitted(p) : p;
    let best: { icon: LibraryIcon; score: number } | undefined;
    for (const { icon, own } of icons) {
      if (fit && icon.points.kind !== p.kind) continue;
      const q = fit ? fitted(icon.points) : icon.points;
      // Bounds may grow by half a stroke when Figma outlined it.
      if (q.box.some((v, i) => Math.abs(v - a.box[i]!) > 0.12)) continue;
      const score = compare(a, q, best?.score);
      if (score === undefined) continue;
      // The layer's own name decides between near-identical drawings, and so does the project having it as its own component.
      const s = score - (icon.name === wanted ? 0.01 : 0) - (own ? 0.01 : 0);
      if (!best || s < best.score) best = { icon, score: s };
    }
    if (best) return best.icon;
  }
  return undefined;
}

const fits = new WeakMap<Points, Points>();
/** The points scaled to fill a unit square by their own bounds, centred. */
function fitted(p: Points): Points {
  let f = fits.get(p);
  if (f) return f;
  const [x0, y0, x1, y1] = p.box;
  const size = Math.max(x1 - x0, y1 - y0) || 1;
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const xy = p.xy.map((v, i) => (v - (i % 2 ? cy : cx)) / size + 0.5);
  f = { xy, box: [(x0 - cx) / size + 0.5, (y0 - cy) / size + 0.5, (x1 - cx) / size + 0.5, (y1 - cy) / size + 0.5], kind: p.kind, len: p.len / size };
  fits.set(p, f);
  return f;
}

const MAX_OFFSET = 0.09; // half of a stroke up to ~4.3 px at 24 px
const SAME_KIND_OFFSET = 0.02; // two stroked (or two filled) drawings share their lines
const SPREAD = 0.025; // ~0.6 px at 24 px
const MIN_OUTLINE_RATIO = 1.3; // an outlined stroke runs along both sides of its line

/**
 * How well two point sets match (lower is better), or undefined when they draw different things.
 * The median distance is the offset (0 for the same centre line, half a stroke for an outlined
 * one); no point may be farther than the offset plus SPREAD. The smallest distances say nothing:
 * Figma's outlines keep vertices on the centre line.
 */
export function compare(a: Points, b: Points, beat = Infinity): number | undefined {
  const d1 = nearest(a.xy, b.xy, MAX_OFFSET + SPREAD);
  if (!d1) return undefined;
  const d2 = nearest(b.xy, a.xy, MAX_OFFSET + SPREAD);
  if (!d2) return undefined;
  const all = Float64Array.from([...d1, ...d2]).sort();
  const offset = all[all.length >> 1]!;
  const spread = all[all.length - 1]! - offset;
  // Only an outlined stroke against a stroked line sits half a stroke away; otherwise an offset is a different drawing.
  const maxOffset = a.kind === b.kind && a.kind !== "mixed" ? SAME_KIND_OFFSET : MAX_OFFSET;
  if (offset > maxOffset || spread > SPREAD) return undefined;
  const designStroke = a.kind === "stroke" && b.kind === "fill";
  if (designStroke || (a.kind === "fill" && b.kind === "stroke")) {
    const [fill, line] = designStroke ? [b, a] : [a, b];
    // A stroke outlined runs along both sides of its line, about twice its length; a solid shape with the same contour does not.
    if (fill.len < line.len * MIN_OUTLINE_RATIO) return undefined;
    // `a` is the design. A stroke there against a filled library icon must also sit half a stroke from all of it, not
    // merely be covered by a thick drawing. (Figma's own outlines, the other way round, cross their line at joins.)
    if (designStroke && Float64Array.from(d1).sort()[Math.floor(d1.length * 0.15)]! < offset * 0.8) return undefined;
  }
  const score = spread + offset / 4;
  return score < beat + 0.01 ? score : undefined;
}

/** Distance from each point of `a` to the nearest point of `b`; undefined as soon as one is farther than `limit`. */
function nearest(a: Float64Array, b: Float64Array, limit: number): number[] | undefined {
  const out: number[] = [];
  const lim2 = limit * limit;
  // Strided order, so a different drawing usually fails within the first few points.
  const stride = 14; // in array slots: every 7th point first
  for (let s = 0; s < stride; s += 2) {
    for (let i = s; i < a.length; i += stride) {
      const x = a[i]!;
      const y = a[i + 1]!;
      let m = Infinity;
      for (let j = 0; j < b.length; j += 2) {
        const dx = b[j]! - x;
        const dy = b[j + 1]! - y;
        const d = dx * dx + dy * dy;
        if (d < m) m = d;
      }
      if (m > lim2) return undefined;
      out.push(Math.sqrt(m));
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Points along an SVG's lines                                         */
/* ------------------------------------------------------------------ */

const STEP = 0.02; // of the viewBox
const MAX_POINTS = 240;

/** Points along every visible shape's outline or centre line, in viewBox fractions; undefined if it can't be read. */
export function pointsOf(svg: string): Points | undefined {
  const rootTag = /<svg\b[^>]*>/i.exec(svg)?.[0];
  if (!rootTag) return undefined;
  const root = attrs(rootTag);
  const vb = (root.viewBox ?? `0 0 ${parseFloat(root.width ?? "")} ${parseFloat(root.height ?? "")}`).split(/[\s,]+/).map(Number);
  const [vx, vy, vw, vh] = vb as [number, number, number, number];
  if (vb.length !== 4 || !(vw > 0) || !(vh > 0)) return undefined;
  const size = Math.max(vw, vh);
  const body = svg.replace(/<(mask|clipPath|defs|title|desc)\b[\s\S]*?<\/\1>/gi, "");
  const polys: number[][] = [];
  let stroked = false;
  let filled = false;
  for (const m of body.matchAll(/<(path|rect|circle|ellipse|line|polyline|polygon)\b([^>]*)>/gi)) {
    const a = attrs(m[2]!);
    const fill = a.fill ?? root.fill ?? "black";
    const stroke = a.stroke ?? root.stroke ?? "none";
    if ((fill === "none" || fill === "transparent") && (stroke === "none" || stroke === "transparent")) continue;
    if (a.opacity === "0" || a.visibility === "hidden" || a.display === "none") continue;
    const lines = shapeLines(m[1]!.toLowerCase(), a);
    if (!lines) return undefined;
    const t = a.transform ? matrix(a.transform) : undefined;
    for (const l of lines) polys.push(t ? apply(t, l) : l);
    if (stroke !== "none" && stroke !== "transparent") stroked = true;
    if (fill !== "none" && fill !== "transparent" && !/^(line|polyline)$/i.test(m[1]!)) filled = true;
  }
  // Even spacing along all lines, so long and short segments weigh by length.
  const pts: number[] = [];
  let len = 0;
  for (const l of polys) for (let i = 2; i < l.length; i += 2) len += Math.hypot(l[i]! - l[i - 2]!, l[i + 1]! - l[i - 1]!);
  if (!len) return undefined;
  const step = Math.max(STEP * size, len / MAX_POINTS);
  for (const l of polys) {
    pts.push(l[0]!, l[1]!);
    let carry = 0;
    for (let i = 2; i < l.length; i += 2) {
      const x0 = l[i - 2]!, y0 = l[i - 1]!, x1 = l[i]!, y1 = l[i + 1]!;
      const seg = Math.hypot(x1 - x0, y1 - y0);
      let s = step - carry;
      for (; s <= seg; s += step) pts.push(x0 + ((x1 - x0) * s) / seg, y0 + ((y1 - y0) * s) / seg);
      carry = seg - (s - step);
    }
    // The end of each line counts too, wherever the spacing left off.
    if (carry > 0) pts.push(l[l.length - 2]!, l[l.length - 1]!);
  }
  const xy = new Float64Array(pts.length);
  const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pts.length; i += 2) {
    const x = (pts[i]! - vx) / size;
    const y = (pts[i + 1]! - vy) / size;
    xy[i] = x;
    xy[i + 1] = y;
    box[0] = Math.min(box[0], x);
    box[1] = Math.min(box[1], y);
    box[2] = Math.max(box[2], x);
    box[3] = Math.max(box[3], y);
  }
  return { xy, box, kind: stroked && filled ? "mixed" : stroked ? "stroke" : "fill", len: len / size };
}

function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([\w:-]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) out[m[1]!] = m[3] ?? m[4] ?? "";
  for (const d of (out.style ?? "").split(";")) {
    const [k, v] = d.split(":").map((s) => s?.trim());
    if (k && v) out[k] = v;
  }
  return out;
}

/** A shape as polylines (flat [x, y, x, y…] arrays). */
function shapeLines(tag: string, a: Record<string, string>): number[][] | undefined {
  const f = (k: string) => parseFloat(a[k] ?? "0") || 0;
  switch (tag) {
    case "path":
      return a.d ? pathLines(a.d) : undefined;
    case "rect": {
      const x = f("x"), y = f("y"), w = f("width"), h = f("height");
      const r = Math.min(f("rx") || f("ry"), w / 2, h / 2);
      if (!r) return [[x, y, x + w, y, x + w, y + h, x, y + h, x, y]];
      return pathLines(`M${x + r} ${y}H${x + w - r}A${r} ${r} 0 0 1 ${x + w} ${y + r}V${y + h - r}A${r} ${r} 0 0 1 ${x + w - r} ${y + h}H${x + r}A${r} ${r} 0 0 1 ${x} ${y + h - r}V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`);
    }
    case "circle":
    case "ellipse": {
      const cx = f("cx"), cy = f("cy");
      const rx = tag === "circle" ? f("r") : f("rx");
      const ry = tag === "circle" ? f("r") : f("ry");
      const l: number[] = [];
      for (let k = 0; k <= 48; k++) l.push(cx + rx * Math.cos((k / 48) * 2 * Math.PI), cy + ry * Math.sin((k / 48) * 2 * Math.PI));
      return [l];
    }
    case "line":
      return [[f("x1"), f("y1"), f("x2"), f("y2")]];
    default: {
      const pts = (a.points ?? "").trim().split(/[\s,]+/).map(Number);
      if (pts.length < 4 || pts.some(Number.isNaN)) return undefined;
      return [tag === "polygon" ? [...pts, pts[0]!, pts[1]!] : pts];
    }
  }
}

const ARGS: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };

/** Path data as polylines, curves and arcs flattened. */
function pathLines(d: string): number[][] | undefined {
  const NUM = /[\s,]*([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/y;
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
  const out: number[][] = [];
  let cur: number[] = [];
  let x = 0, y = 0, sx = 0, sy = 0;
  let cx = 0, cy = 0; // last control point, for S and T
  let prev = "";
  let cmd = "";
  const num = () => {
    const t = read(NUM);
    if (t === undefined) throw new Error("bad path");
    return parseFloat(t);
  };
  // Arc flags are single digits, often written without separators ("a2 2 0 011 1").
  const flag = () => {
    const t = read(FLAG);
    if (t === undefined) throw new Error("bad path");
    return Number(t);
  };
  const lineTo = (nx: number, ny: number) => {
    cur.push(nx, ny);
    x = nx;
    y = ny;
  };
  const curve = (pts: number[]) => {
    // Bezier of any degree through de Casteljau, 12 segments.
    const n = pts.length / 2;
    for (let k = 1; k <= 12; k++) {
      const t = k / 12;
      const p = pts.slice();
      for (let r = n - 1; r > 0; r--) for (let j = 0; j < r; j++) {
        p[2 * j] = p[2 * j]! + (p[2 * j + 2]! - p[2 * j]!) * t;
        p[2 * j + 1] = p[2 * j + 1]! + (p[2 * j + 3]! - p[2 * j + 1]!) * t;
      }
      cur.push(p[0]!, p[1]!);
    }
    x = pts[pts.length - 2]!;
    y = pts[pts.length - 1]!;
  };
  try {
    while (!/^[\s,]*$/.test(d.slice(i))) {
      const c = read(CMD);
      if (c) cmd = c;
      else if (!cmd || /z/i.test(cmd)) return undefined;
      const up = cmd.toUpperCase();
      const rel = cmd !== up;
      const ox = rel ? x : 0;
      const oy = rel ? y : 0;
      if (up === "Z") {
        if (cur.length) cur.push(sx, sy);
        x = sx;
        y = sy;
        prev = "Z";
        continue;
      }
      if (ARGS[up] === undefined) return undefined;
      if (up === "M") {
        if (cur.length > 2) out.push(cur);
        x = num() + ox;
        y = num() + oy;
        sx = x;
        sy = y;
        cur = [x, y];
        cmd = rel ? "l" : "L";
      } else if (up === "L") lineTo(num() + ox, num() + oy);
      else if (up === "H") lineTo(num() + ox, y);
      else if (up === "V") lineTo(x, num() + oy);
      else if (up === "C") {
        const p = [num() + ox, num() + oy, num() + ox, num() + oy, num() + ox, num() + oy];
        curve([x, y, ...p]);
        cx = p[2]!;
        cy = p[3]!;
      } else if (up === "S") {
        const [rx, ry] = /[CS]/.test(prev) ? [2 * x - cx, 2 * y - cy] : [x, y];
        const p = [num() + ox, num() + oy, num() + ox, num() + oy];
        curve([x, y, rx, ry, ...p]);
        cx = p[0]!;
        cy = p[1]!;
      } else if (up === "Q") {
        const p = [num() + ox, num() + oy, num() + ox, num() + oy];
        curve([x, y, ...p]);
        cx = p[0]!;
        cy = p[1]!;
      } else if (up === "T") {
        const [rx, ry] = /[QT]/.test(prev) ? [2 * x - cx, 2 * y - cy] : [x, y];
        curve([x, y, rx, ry, num() + ox, num() + oy]);
        cx = rx;
        cy = ry;
      } else if (up === "A") {
        const rx = num(), ry = num(), rot = num(), large = flag(), sweep = flag();
        arc(x, y, rx, ry, rot, large, sweep, num() + ox, num() + oy, lineTo);
      }
      prev = up;
    }
  } catch {
    return undefined;
  }
  if (cur.length > 2) out.push(cur);
  return out;
}

/** An SVG arc flattened through `lineTo` (endpoint to centre parametrisation, SVG 1.1 F.6.5). */
function arc(x1: number, y1: number, rx: number, ry: number, rotDeg: number, large: number, sweep: number, x2: number, y2: number, lineTo: (x: number, y: number) => void) {
  rx = Math.abs(rx);
  ry = Math.abs(ry);
  if (!rx || !ry || (x1 === x2 && y1 === y2)) return lineTo(x2, y2);
  const phi = (rotDeg * Math.PI) / 180;
  const cos = Math.cos(phi), sin = Math.sin(phi);
  const dx = (x1 - x2) / 2, dy = (y1 - y2) / 2;
  const x1p = cos * dx + sin * dy, y1p = -sin * dx + cos * dy;
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    rx *= Math.sqrt(lambda);
    ry *= Math.sqrt(lambda);
  }
  const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  let k = Math.sqrt(Math.max(0, num / den));
  if (large === sweep) k = -k;
  const cxp = (k * rx * y1p) / ry, cyp = (-k * ry * x1p) / rx;
  const cx = cos * cxp - sin * cyp + (x1 + x2) / 2;
  const cy = sin * cxp + cos * cyp + (y1 + y2) / 2;
  const ang = (ux: number, uy: number, vx: number, vy: number) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  const t1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let dt = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!sweep && dt > 0) dt -= 2 * Math.PI;
  else if (sweep && dt < 0) dt += 2 * Math.PI;
  const n = Math.max(4, Math.ceil(Math.abs(dt) / (Math.PI / 12)));
  for (let s = 1; s <= n; s++) {
    const t = t1 + (dt * s) / n;
    const ex = rx * Math.cos(t), ey = ry * Math.sin(t);
    lineTo(cos * ex - sin * ey + cx, sin * ex + cos * ey + cy);
  }
}

type Matrix = [number, number, number, number, number, number];

/** An SVG transform list as one matrix. */
function matrix(t: string): Matrix {
  let m: Matrix = [1, 0, 0, 1, 0, 0];
  const mul = (a: Matrix, b: Matrix): Matrix => [
    a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5],
  ];
  for (const f of t.matchAll(/(matrix|translate|scale|rotate)\s*\(([^)]*)\)/g)) {
    const v = f[2]!.split(/[\s,]+/).filter(Boolean).map(Number);
    let n: Matrix;
    if (f[1] === "matrix") n = v as Matrix;
    else if (f[1] === "translate") n = [1, 0, 0, 1, v[0] ?? 0, v[1] ?? 0];
    else if (f[1] === "scale") n = [v[0] ?? 1, 0, 0, v[1] ?? v[0] ?? 1, 0, 0];
    else {
      const r = ((v[0] ?? 0) * Math.PI) / 180;
      const [c, s, px, py] = [Math.cos(r), Math.sin(r), v[1] ?? 0, v[2] ?? 0];
      n = [c, s, -s, c, px - c * px + s * py, py - s * px - c * py];
    }
    m = mul(m, n);
  }
  return m;
}

function apply(m: Matrix, l: number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < l.length; i += 2) out.push(m[0] * l[i]! + m[2] * l[i + 1]! + m[4], m[1] * l[i]! + m[3] * l[i + 1]! + m[5]);
  return out;
}
