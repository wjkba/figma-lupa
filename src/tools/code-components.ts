/**
 * The props a project's components take, read from source: React components with cva/tv
 * variants or string-union props, and Phoenix function components with `attr … values:` and
 * slots. `lupa design` prints them next to the Figma component of the same name, so the agent
 * maps Figma variants onto the existing component's props instead of writing a new one.
 */

export interface CodeComponent {
  /** "Button", "CardHeader", "simple_form" */
  name: string;
  /** `<Button variant="default*|outline" size="sm|lg">`, `<.button variant="primary"> <:actions>` */
  api: string;
}

const MAX_VALUES = 8;

function values(list: string[], def?: string): string {
  const shown = list.slice(0, MAX_VALUES).map((v) => (v === def ? `${v}*` : v));
  return shown.join("|") + (list.length > MAX_VALUES ? "|…" : "");
}

/* ------------------------------------------------------------------ */
/* React                                                               */
/* ------------------------------------------------------------------ */

/** Index just past the brace that closes the one at `open`, skipping strings and comments. */
function closing(src: string, open: number): number {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i]!;
    if (c === '"' || c === "'" || c === "`") {
      for (i++; i < src.length && src[i] !== c; i++) if (src[i] === "\\") i++;
    } else if (c === "/" && src[i + 1] === "/") i = src.indexOf("\n", i) < 0 ? src.length : src.indexOf("\n", i);
    else if (c === "/" && src[i + 1] === "*") i = src.indexOf("*/", i) < 0 ? src.length : src.indexOf("*/", i) + 1;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return i + 1;
  }
  return src.length;
}

/** Top-level keys of the object literal whose `{` is at `open`, with the start of each value. */
function keys(src: string, open: number): { key: string; at: number }[] {
  const end = closing(src, open);
  const out: { key: string; at: number }[] = [];
  let i = open + 1;
  while (i < end - 1) {
    const m = /^\s*(?:(["'])([^"']*)\1|([\w$-]+))\s*:\s*/.exec(src.slice(i, end));
    if (!m) break;
    out.push({ key: m[2] ?? m[3]!, at: i + m[0].length });
    // Skip the value: up to the next comma at this depth.
    let j = i + m[0].length;
    for (; j < end - 1; j++) {
      const c = src[j]!;
      if (c === "{" || c === "[" || c === "(") {
        const close = c === "{" ? "}" : c === "[" ? "]" : ")";
        let d = 0;
        for (; j < end; j++) {
          const x: string = src[j]!;
          if (x === '"' || x === "'" || x === "`") {
            for (j++; j < end && src[j] !== x; j++) if (src[j] === "\\") j++;
          } else if (x === c) d++;
          else if (x === close && --d === 0) break;
        }
      } else if (c === '"' || c === "'" || c === "`") {
        for (j++; j < end && src[j] !== c; j++) if (src[j] === "\\") j++;
      } else if (c === ",") break;
    }
    i = j + 1;
  }
  return out;
}

/** `variants` (and `defaultVariants`) of each cva(…) / tv(…) call, by the name it's assigned to. */
function variantCalls(src: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const m of src.matchAll(/(?:const|let)\s+(\w+)\s*=\s*(?:cva|tv)\s*\(/g)) {
    const v = /\bvariants\s*:\s*\{/.exec(src.slice(m.index!));
    if (!v) continue;
    const open = m.index! + v.index + v[0].length - 1;
    const defaults = new Map<string, string>();
    const dv = /\bdefaultVariants\s*:\s*\{/.exec(src.slice(m.index!));
    if (dv) {
      const at = m.index! + dv.index + dv[0].length - 1;
      for (const k of keys(src, at)) {
        const val = /^\s*(["'])([^"']*)\1/.exec(src.slice(k.at))?.[2] ?? /^\s*(true|false)\b/.exec(src.slice(k.at))?.[1];
        if (val) defaults.set(k.key, val);
      }
    }
    const props: string[] = [];
    for (const k of keys(src, open)) {
      if (src[k.at] !== "{") continue;
      const opts = keys(src, k.at).map((o) => o.key);
      if (!opts.length) continue;
      props.push(opts.every((o) => o === "true" || o === "false") ? k.key : `${k.key}="${values(opts, defaults.get(k.key))}"`);
    }
    if (props.length) out.set(m[1]!, props);
  }
  return out;
}

/** Exported PascalCase components of a .tsx/.jsx file and their variant props. */
export function reactComponents(src: string): CodeComponent[] {
  const exported = new Set<string>();
  for (const m of src.matchAll(/export\s+(?:default\s+)?(?:async\s+)?(?:function|const|let|class)\s+([A-Z]\w*)/g)) exported.add(m[1]!);
  for (const m of src.matchAll(/export\s*\{([^}]*)\}/g)) {
    for (const part of m[1]!.split(",")) {
      const name = part.trim().split(/\s+as\s+/)[0]!.trim();
      if (/^[A-Z]\w*$/.test(name)) exported.add(name);
    }
  }
  const defined: { name: string; at: number }[] = [];
  for (const m of src.matchAll(/(?:^|\n)\s*(?:export\s+)?(?:default\s+)?(?:function\s+([A-Z]\w*)\s*[(<]|(?:const|let)\s+([A-Z]\w*)\s*(?::[^=]+)?=\s*(?:React\.)?(?:forwardRef|memo|\(|function|<))/g)) {
    const name = m[1] ?? m[2]!;
    if (exported.has(name)) defined.push({ name, at: m.index! });
  }
  if (!defined.length) return [];
  const calls = variantCalls(src);
  // String unions in the file's props types: `variant?: "primary" | "secondary"`.
  const unions: string[] = [];
  for (const m of src.matchAll(/\b(\w+)\??\s*:\s*((?:["'][\w-]+["']\s*\|\s*)+["'][\w-]+["'])/g)) {
    const opts = [...m[2]!.matchAll(/["']([\w-]+)["']/g)].map((x) => x[1]!);
    unions.push(`${m[1]}="${values(opts)}"`);
  }
  return defined.map(({ name, at }, i) => {
    const body = src.slice(at, defined[i + 1]?.at ?? src.length);
    const props = [...calls].filter(([fn]) => new RegExp(`\\b${fn}\\s*\\(`).test(body)).flatMap(([, p]) => p);
    // Unions can't be told apart between several components in one file.
    if (!props.length && defined.length === 1) props.push(...unions);
    return { name, api: `<${name}${props.length ? ` ${[...new Set(props)].join(" ")}` : ""}>` };
  });
}

/* ------------------------------------------------------------------ */
/* Phoenix                                                             */
/* ------------------------------------------------------------------ */

/** A list literal as Elixir writes it: ~w(a b), ["a", "b"], [:a, :b], [nil | …]. */
function elixirList(v: string): string[] | undefined {
  const w = /^~w[([{<]([^)\]}>]*)[)\]}>]/.exec(v);
  if (w) return w[1]!.trim().split(/\s+/).filter(Boolean);
  const l = /^\[([^\]]*)\]/.exec(v);
  if (!l) return undefined;
  const out = [...l[1]!.matchAll(/(?:"([^"]*)"|:(\w+))/g)].map((m) => m[1] ?? m[2]!);
  return out.length ? out : undefined;
}

/** Phoenix function components (`attr`/`slot` declarations before a public `def name(assigns)`). */
export function phoenixComponents(src: string): CodeComponent[] {
  // Module attributes used as value lists: @tones ~w(neutral danger), @colors %{sales: …}.
  const attrs = new Map<string, string[]>();
  for (const m of src.matchAll(/^\s*@(\w+)\s+(.+)$/gm)) {
    const list = elixirList(m[2]!.trim());
    if (list) attrs.set(m[1]!, list);
    else if (m[2]!.trim().startsWith("%{")) {
      const ks = [...m[2]!.matchAll(/(?:^%\{|,)\s*(?:(\w+):|"([^"]+)"\s*=>|:(\w+)\s*=>)/g)].map((k) => k[1] ?? k[2] ?? k[3]!);
      if (ks.length) attrs.set(m[1]!, ks);
    }
  }
  const resolve = (v: string): string[] | undefined => {
    v = v.trim();
    const direct = elixirList(v);
    if (direct) return direct.filter((x) => x !== "nil");
    const a = /^(?:Map\.keys\()?@(\w+)\)?/.exec(v);
    if (a) return attrs.get(a[1]!);
    const withNil = /^\[nil\s*\|\s*(.+)\]$/.exec(v);
    return withNil ? resolve(withNil[1]!) : undefined;
  };
  const out: CodeComponent[] = [];
  let props: string[] = [];
  let slots: string[] = [];
  let any = false;
  // Declarations continued on the next line (after a comma or an opening bracket) read as one line.
  const joined = src.replace(/([,[(])[ \t]*\r?\n\s*/g, (_, c: string) => (c === "," ? ", " : c)).replace(/\r?\n\s*(?=[\])])/g, "");
  for (const line of joined.split("\n")) {
    const a = /^\s*attr\s+:(\w+)\s*,\s*:(\w+)(.*)$/.exec(line);
    if (a) {
      any = true;
      const [, name, type, rest] = a as unknown as [string, string, string, string];
      const vals = /\bvalues:\s*(.+?)(?:,\s*\w+:|\s*$)/.exec(rest)?.[1];
      const def = /\bdefault:\s*(?:"([^"]*)"|:(\w+))/.exec(rest);
      const list = vals ? resolve(vals) : undefined;
      if (list?.length) props.push(`${name}="${values(list, def?.[1] ?? def?.[2])}"`);
      else if (type === "boolean") props.push(name);
      continue;
    }
    const s = /^\s*slot\s+:(\w+)/.exec(line);
    if (s) {
      any = true;
      if (s[1] !== "inner_block") slots.push(`<:${s[1]}>`);
      continue;
    }
    const d = /^\s*(defp?)\s+(\w+)\s*\(/.exec(line);
    if (d) {
      // Clauses of one component repeat `def name(`: the declarations belong to the first.
      if (d[1] === "def" && any && !out.some((c) => c.name === d[2])) {
        out.push({ name: d[2]!, api: [`<.${d[2]}${props.length ? ` ${props.join(" ")}` : ""}>`, ...slots].join(" ") });
      }
      if (d[1] === "defp" || any) {
        props = [];
        slots = [];
        any = false;
      }
    }
  }
  return out;
}
