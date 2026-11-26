/**
 * Tailwind v3 theme read from `tailwind.config.{js,cjs,mjs,ts}` as text, never by running it: a tolerant reader
 * of the config's object literal. The result uses the variable names of Tailwind v4's theme (--color-grey-200,
 * --text-sm, --text-sm--line-height, --font-weight-medium, --tracking-wide, --font-sans), so the project scan
 * treats both versions alike.
 */
import { TAILWIND_V3_THEME } from "./tailwind-v3-theme";

type Node =
  | { t: "obj"; props: Map<string, Node> }
  | { t: "arr"; items: Node[] }
  | { t: "str"; v: string }
  | { t: "ref"; path: string[] }
  | { t: "other" };

const OTHER: Node = { t: "other" };
const IDENT = /[\w$]/;

class Reader {
  constructor(readonly s: string, public i = 0) {}

  ws(): void {
    const s = this.s;
    for (;;) {
      while (this.i < s.length && /\s/.test(s[this.i]!)) this.i++;
      if (s[this.i] === "/" && s[this.i + 1] === "/") {
        const nl = s.indexOf("\n", this.i);
        this.i = nl < 0 ? s.length : nl;
      } else if (s[this.i] === "/" && s[this.i + 1] === "*") {
        const end = s.indexOf("*/", this.i + 2);
        this.i = end < 0 ? s.length : end + 2;
      } else return;
    }
  }

  quoted(): string {
    const s = this.s;
    const q = s[this.i++]!;
    let out = "";
    for (; this.i < s.length && s[this.i] !== q; this.i++) {
      if (s[this.i] === "\\") this.i++;
      out += s[this.i] ?? "";
    }
    this.i++;
    return out;
  }

  /** Moves to the next `,` or closing bracket at this depth, without consuming it. */
  skipExpr(): void {
    const s = this.s;
    let depth = 0;
    for (; this.i < s.length; this.i++) {
      const c = s[this.i]!;
      if (c === '"' || c === "'" || c === "`") this.quoted(), this.i--;
      else if (c === "/" && (s[this.i + 1] === "/" || s[this.i + 1] === "*")) this.ws(), this.i--;
      else if (c === "{" || c === "[" || c === "(") depth++;
      else if (c === "}" || c === "]" || c === ")") {
        if (depth === 0) return;
        depth--;
      } else if (c === "," && depth === 0) return;
    }
  }

  /** A value; anything that isn't a literal, an object, an array or a plain reference is `other`. */
  value(): Node {
    this.ws();
    const s = this.s;
    const c = s[this.i];
    let node: Node = OTHER;
    if (c === "{") node = this.object();
    else if (c === "[") {
      this.i++;
      const items: Node[] = [];
      for (;;) {
        this.ws();
        if (this.i >= s.length || s[this.i] === "]") break;
        if (s[this.i] === ",") {
          this.i++;
          continue;
        }
        const before = this.i;
        items.push(s.startsWith("...", this.i) ? (this.skipExpr(), OTHER) : this.value());
        if (this.i === before) this.i++;
      }
      this.i++;
      node = { t: "arr", items };
    } else if (c === '"' || c === "'") node = { t: "str", v: this.quoted() };
    else if (c === "`") {
      const v = this.quoted();
      node = v.includes("${") ? OTHER : { t: "str", v };
    } else if (c !== undefined && /[\d.-]/.test(c)) {
      const m = /^-?[\d.]+/.exec(s.slice(this.i, this.i + 24));
      if (m) {
        this.i += m[0].length;
        node = { t: "str", v: m[0] };
      }
    } else if (c !== undefined && IDENT.test(c)) {
      const path: string[] = [];
      for (;;) {
        const m = /^[\w$]+/.exec(s.slice(this.i, this.i + 80));
        if (!m) break;
        path.push(m[0]);
        this.i += m[0].length;
        if (s[this.i] === ".") {
          this.i++;
          continue;
        }
        // `colors["brand-x"]`
        const lit = /^\[\s*(["']?)([\w-]+)\1\s*\]/.exec(s.slice(this.i, this.i + 40));
        if (!lit) break;
        path.push(lit[2]!);
        this.i += lit[0].length;
        if (s[this.i] === ".") this.i++;
        else break;
      }
      node = path.length ? { t: "ref", path } : OTHER;
    }
    this.ws();
    // `{…} as const`, `{…} satisfies Config`
    if (node !== OTHER && /^(?:as|satisfies)\s/.test(s.slice(this.i, this.i + 11))) {
      this.skipExpr();
      return node;
    }
    if (this.i < s.length && ![",", "}", "]", ")"].includes(s[this.i]!)) {
      this.skipExpr();
      return OTHER;
    }
    return node;
  }

  object(): Node {
    const s = this.s;
    this.i++; // {
    const props = new Map<string, Node>();
    for (;;) {
      this.ws();
      if (this.i >= s.length || s[this.i] === "}") break;
      if (s[this.i] === ",") {
        this.i++;
        continue;
      }
      const before = this.i;
      let key: string | undefined;
      if (s[this.i] === '"' || s[this.i] === "'") key = this.quoted();
      else {
        const m = /^[\w$-]+/.exec(s.slice(this.i, this.i + 80));
        if (m) {
          key = m[0];
          this.i += m[0].length;
        }
      }
      this.ws();
      if (key !== undefined && s[this.i] === ":") {
        this.i++;
        props.set(key, this.value());
      } else if (key !== undefined && (s[this.i] === "," || s[this.i] === "}")) {
        props.set(key, { t: "ref", path: [key] });
      } else this.skipExpr();
      if (this.i === before) this.i++;
    }
    this.i++;
    return { t: "obj", props };
  }
}

const parseAt = (src: string, open: number): Node => new Reader(src, open).value();

/** The config's top-level object: `module.exports = {…}`, `export default {…}`, `defineConfig({…})`, or a const exported by name. */
function configObject(src: string): Node | undefined {
  const anchor = /(?:module\.exports\s*=|export\s+default)\s*/.exec(src);
  if (!anchor) return undefined;
  let i = anchor.index + anchor[0].length;
  const wrapper = /^[\w$.]+\s*\(\s*/.exec(src.slice(i));
  if (wrapper) i += wrapper[0].length;
  if (src[i] === "{") return parseAt(src, i);
  const name = /^[\w$]+/.exec(src.slice(i))?.[0];
  const decl = name && new RegExp(`(?:const|let|var)\\s+${name}\\s*(?::[^=\\n]+)?=\\s*(?:[\\w$.]+\\s*\\(\\s*)?\\{`).exec(src);
  return decl ? parseAt(src, decl.index + decl[0].length - 1) : undefined;
}

/** A top-level `const name = {…}` in the config (a palette kept in a variable). */
function localObject(src: string, name: string): Node | undefined {
  const m = new RegExp(`(?:const|let|var)\\s+${name}\\s*(?::[^=\\n]+)?=\\s*\\{`).exec(src);
  return m ? parseAt(src, m.index + m[0].length - 1) : undefined;
}

const get = (n: Node | undefined, key: string): Node | undefined => (n?.t === "obj" ? n.props.get(key) : undefined);

/** Names the config gives `tailwindcss/colors`: `const colors = require("tailwindcss/colors")`, `import colors from "tailwindcss/colors"`. */
function paletteNames(src: string): Set<string> {
  const names = new Set<string>();
  for (const m of src.matchAll(/(?:(?:const|let|var)\s+([\w$]+)\s*=\s*require\(|import\s+([\w$]+)\s+from\s+)\s*["']tailwindcss\/colors(?:\.js)?["']/g)) names.add(m[1] ?? m[2]!);
  return names;
}

export interface TailwindConfigTheme {
  /** Variables the config defines, in Tailwind v4's names. */
  vars: [string, string][];
  /** Namespaces (`--color-`, `--text-`, `--font-weight-`, `--tracking-`, `--font-`) the config replaces rather than extends. */
  replaced: Set<string>;
}

const GROUPS: [string, string][] = [
  ["colors", "--color-"],
  ["fontFamily", "--font-"],
  ["fontSize", "--text-"],
  ["fontWeight", "--font-weight-"],
  ["letterSpacing", "--tracking-"],
];

/** `--font-weight-` keys also start with `--font-`; a replaced `--font-` leaves them alone. */
function replacedBy(name: string, replaced: Set<string>): boolean {
  return [...replaced].some((p) => name.startsWith(p) && !(p === "--font-" && name.startsWith("--font-weight-")));
}

/** Tailwind's v3 defaults not in `replaced`. */
export function tailwindV3Defaults(replaced: Set<string>): [string, string][] {
  return Object.entries(TAILWIND_V3_THEME).filter(([k]) => !replacedBy(k, replaced));
}

/**
 * What a config's `theme` and `theme.extend` define. `channel` gives the value of a CSS custom property, for
 * `hsl(var(--primary))` and `rgb(var(--x) / <alpha-value>)`; what can't be read statically is left out.
 */
export function tailwindConfigTheme(src: string, channel: (name: string) => string | undefined): TailwindConfigTheme {
  const out: TailwindConfigTheme = { vars: [], replaced: new Set() };
  const root = configObject(src);
  const theme = get(root, "theme");
  if (theme?.t !== "obj") return out;
  const palettes = paletteNames(src);

  const colorValue = (v: string): string | undefined => {
    const fn = /^(hsl|rgb)a?\(\s*var\(\s*(--[\w-]+)\s*\)\s*(?:\/\s*([^)]*))?\)$/i.exec(v.trim());
    if (fn) {
      const ch = channel(fn[2]!);
      if (!ch) return undefined;
      if (/^(hsl|rgb)a?\(/i.test(ch)) return ch;
      const alpha = fn[3]?.trim();
      return `${fn[1]!.toLowerCase()}(${ch}${alpha && !alpha.includes("<alpha-value>") ? ` / ${alpha}` : ""})`;
    }
    const plain = /^var\(\s*(--[\w-]+)\s*\)$/.exec(v.trim());
    return plain ? channel(plain[1]!) : v;
  };

  /** Colours under the name `prefix` (`--color-brand`): a value, nested keys, or a reference to the default palette. */
  const colors = (prefix: string, n: Node, depth = 0): void => {
    if (depth > 6) return;
    if (n.t === "str") {
      const v = colorValue(n.v);
      if (v) out.vars.push([prefix, v]);
    } else if (n.t === "obj") {
      for (const [k, x] of n.props) colors(k === "DEFAULT" ? prefix : `${prefix}-${k}`, x, depth + 1);
    } else if (n.t === "ref") {
      if (palettes.has(n.path[0]!) && n.path.length > 1) {
        const base = `--color-${n.path.slice(1).join("-")}`;
        for (const [k, v] of Object.entries(TAILWIND_V3_THEME)) {
          if (k === base || k.startsWith(`${base}-`)) out.vars.push([prefix + k.slice(base.length), v]);
        }
      } else if (n.path.length === 1) {
        const local = localObject(src, n.path[0]!);
        if (local) colors(prefix, local, depth + 1);
      }
    }
  };

  const family = (n: Node): string | undefined => {
    if (n.t === "str") return n.v;
    if (n.t !== "arr") return undefined;
    const first = n.items[0];
    const list = first?.t === "arr" ? first.items : n.items;
    const names = list.flatMap((x) => (x.t === "str" ? [/\s/.test(x.v) && !/[",]/.test(x.v) ? `"${x.v}"` : x.v] : []));
    return names.length ? names.join(", ") : undefined;
  };

  const sizes = (key: string, n: Node): void => {
    const size = n.t === "str" ? n : n.t === "arr" ? n.items[0] : undefined;
    if (size?.t !== "str") return;
    out.vars.push([`--text-${key}`, size.v]);
    const spec = n.t === "arr" ? n.items[1] : undefined;
    if (spec?.t === "str") out.vars.push([`--text-${key}--line-height`, spec.v]);
    else if (spec?.t === "obj") {
      for (const [prop, name] of [["lineHeight", "line-height"], ["letterSpacing", "letter-spacing"], ["fontWeight", "font-weight"]] as const) {
        const x = spec.props.get(prop);
        if (x?.t === "str") out.vars.push([`--text-${key}--${name}`, x.v]);
      }
    }
  };

  for (const layer of [theme, get(theme, "extend")]) {
    if (layer?.t !== "obj") continue;
    for (const [group, prefix] of GROUPS) {
      const n = layer.props.get(group);
      if (!n) continue;
      if (layer === theme) out.replaced.add(prefix);
      if (n.t !== "obj") continue;
      for (const [k, x] of n.props) {
        if (group === "colors") colors(`--color-${k}`, x);
        else if (k === "DEFAULT") continue;
        else if (group === "fontSize") sizes(k, x);
        else if (group === "fontFamily") {
          const f = family(x);
          if (f) out.vars.push([`--font-${k}`, f]);
        } else if (x.t === "str") out.vars.push([`${prefix}${k}`, x.v]);
      }
    }
  }
  return out;
}
