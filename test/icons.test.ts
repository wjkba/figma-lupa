import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { matchLibraryIcon, pointsOf } from "../src/tools/icons";
import { scanProject } from "../src/tools/project";

async function project(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "lupa-icons-"));
  for (const [f, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, f)), { recursive: true });
    await writeFile(path.join(root, f), text);
  }
  return root;
}

const lucideModule = (name: string, nodes: string) =>
  `import createLucideIcon from '../createLucideIcon.js';\nconst __iconNode = ${nodes};\nconst X = createLucideIcon("${name}", __iconNode);\nexport { __iconNode, X as default };\n`;

const heroSvg = (d: string, size = 24, stroke = true) =>
  `<svg xmlns="http://www.w3.org/2000/svg" ${stroke ? 'fill="none" stroke="currentColor" stroke-width="1.5"' : 'fill="currentColor"'} viewBox="0 0 ${size} ${size}"><path d="${d}"/></svg>`;

describe("icon libraries", () => {
  it("finds a Lucide icon in a React project, also when Figma outlined its stroke", async () => {
    const root = await project({
      "package.json": JSON.stringify({ dependencies: { "lucide-react": "^1.0.0", react: "^19.0.0" } }),
      "node_modules/lucide-react/dist/esm/icons/chevron-up.js": lucideModule("chevron-up", '[["path", { d: "m18 15-6-6-6 6", key: "a" }]]'),
      "node_modules/lucide-react/dist/esm/icons/chevron-down.js": lucideModule("chevron-down", '[["path", { d: "m6 9 6 6 6-6", key: "a" }]]'),
      "node_modules/lucide-react/dist/esm/icons/circle-alert.js": lucideModule(
        "circle-alert",
        '[["circle", { cx: "12", cy: "12", r: "10", key: "a" }], ["line", { x1: "12", x2: "12", y1: "8", y2: "12", key: "b" }], ["line", { x1: "12", x2: "12.01", y1: "16", y2: "16", key: "c" }]]',
      ),
    });
    const libs = (await scanProject(root))!.iconLibs!;
    expect(libs.map((l) => l.name)).toEqual(["lucide-react"]);

    // A 1.5px stroke exported as its outline, in a 20px frame.
    const outlined = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none"><path d="M6.53 15.53L12 10.06L17.47 15.53L18.53 14.47L12 7.94L5.47 14.47Z" fill="#111"/></svg>`;
    expect((await matchLibraryIcon(libs, outlined, "Icon"))?.usage).toBe("<ChevronUp /> from lucide-react");
    // Absolute commands and the circle as two arcs.
    const alert = `<svg viewBox="0 0 24 24" fill="none" stroke="#555" stroke-width="2"><path d="M22 12A10 10 0 1 1 2 12A10 10 0 1 1 22 12Z"/><path d="M12 8L12 12M12 16L12.01 16"/></svg>`;
    expect((await matchLibraryIcon(libs, alert))?.usage).toBe("<CircleAlert /> from lucide-react");
    // A different drawing matches nothing.
    const plus = `<svg viewBox="0 0 24 24" fill="none" stroke="#000"><path d="M5 12h14M12 5v14"/></svg>`;
    expect(await matchLibraryIcon(libs, plus)).toBeUndefined();
  });

  it("finds react-icons from the sets the code imports, and not a solid shape for a stroked line", async () => {
    const gen = (name: string, tree: object) => `export function ${name} (props) {\n  return GenIcon(${JSON.stringify(tree)})(props);\n};\n`;
    const heart = "M21 8.25c0-2.485-2.099-4.5-4.688-4.5-1.935 0-3.597 1.126-4.312 2.733-.715-1.607-2.377-2.733-4.313-2.733C5.1 3.75 3 5.765 3 8.25c0 7.22 9 12 9 12s9-4.78 9-12Z";
    const stroke = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round" };
    const root = await project({
      "package.json": JSON.stringify({ dependencies: { "react-icons": "^5.5.0", react: "^19.0.0" } }),
      "src/App.tsx": `import { LuMail } from "react-icons/lu";\nimport { PiHeartFill } from "react-icons/pi";\nexport function App() { return <><LuMail /><PiHeartFill /></>; }\n`,
      "node_modules/react-icons/lu/index.mjs": gen("LuMail", {
        tag: "svg",
        attr: stroke,
        child: [
          { tag: "rect", attr: { width: "20", height: "16", x: "2", y: "4", rx: "2" }, child: [] },
          { tag: "path", attr: { d: "m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" }, child: [] },
        ],
      }),
      "node_modules/react-icons/pi/index.mjs": gen("PiHeartFill", { tag: "svg", attr: { viewBox: "0 0 24 24" }, child: [{ tag: "path", attr: { d: heart }, child: [] }] }),
      // Installed but not imported: not loaded.
      "node_modules/react-icons/fa/index.mjs": gen("FaMail", { tag: "svg", attr: { viewBox: "0 0 24 24" }, child: [] }),
    });
    const libs = (await scanProject(root))?.iconLibs ?? [];
    expect(libs.map((l) => l.name)).toEqual(["react-icons/lu", "react-icons/pi"]);
    const mail = `<svg width="20" height="20" viewBox="0 0 20 20" fill="none"><rect x="1.667" y="3.333" width="16.667" height="13.333" rx="1.667" stroke="#000" stroke-width="1.667"/><path d="M18.333 5.833 10.858 10.583a1.617 1.617 0 0 1-1.716 0L1.667 5.833" stroke="#000" stroke-width="1.667"/></svg>`;
    expect((await matchLibraryIcon(libs, mail, "mail"))?.usage).toBe("<LuMail /> from react-icons/lu");
    // An outline heart is not the solid one, though their edges coincide.
    const outlineHeart = `<svg viewBox="0 0 24 24" fill="none"><path d="${heart}" stroke="#000" stroke-width="1.5"/></svg>`;
    expect(await matchLibraryIcon(libs, outlineHeart)).toBeUndefined();
  });

  it("finds Heroicons in a Phoenix project as hero- classes", async () => {
    const x = "M6 18 18 6M6 6l12 12";
    const root = await project({
      "mix.exs": `defp deps do\n  [{:heroicons, github: "tailwindlabs/heroicons", tag: "v2.2.0", sparse: "optimized", app: false, compile: false}]\nend`,
      "deps/heroicons/optimized/24/outline/x-mark.svg": heroSvg(x),
      "deps/heroicons/optimized/24/outline/plus.svg": heroSvg("M12 4.5v15m7.5-7.5h-15"),
      "deps/heroicons/optimized/20/solid/x-mark.svg": heroSvg("M6.28 5.22a.75.75 0 00-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 101.06 1.06L10 11.06l3.72 3.72a.75.75 0 101.06-1.06L11.06 10l3.72-3.72a.75.75 0 00-1.06-1.06L10 8.94 6.28 5.22z", 20, false),
    });
    const libs = (await scanProject(root))!.iconLibs!;
    expect(libs.map((l) => l.name)).toEqual(["heroicons (Phoenix)"]);
    const lines = `<svg viewBox="0 0 16 16" fill="none"><line x1="4" y1="12" x2="12" y2="4" stroke="#000"/><line x1="4" y1="4" x2="12" y2="12" stroke="#000"/></svg>`;
    expect((await matchLibraryIcon(libs, lines))?.usage).toBe('<.icon name="hero-x-mark" />');
  });

  it("samples arcs with packed flags", () => {
    const p = pointsOf('<svg viewBox="0 0 24 24"><path d="M10.5 2a34.5 34.5 0 000 20" stroke="#000"/></svg>');
    expect(p).toBeDefined();
    expect(p!.box[1]).toBeCloseTo(2 / 24, 3);
    expect(p!.box[3]).toBeCloseTo(22 / 24, 3);
  });
});

describe("project icons", () => {
  const plusTsx = `export function PlusIcon({ size = 24, ...props }: { size?: number } & React.SVGProps<SVGSVGElement>) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" {...props}>
      <path d="M4 12H20M12 4V20" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  )
}`;

  it("prefers the project's own icon components, also at another size, and skips libraries its lint rules forbid", async () => {
    const root = await project({
      "package.json": JSON.stringify({ dependencies: { "lucide-react": "^1.0.0" } }),
      "node_modules/lucide-react/dist/esm/icons/plus.js": lucideModule("plus", '[["path", { d: "M5 12h14", key: "a" }], ["path", { d: "M12 5v14", key: "b" }]]'),
      "src/components/icons/plus.tsx": plusTsx,
      "sgconfig.yml": "ruleDirs:\n  - rules\n",
      "rules/no-lucide.yml": "id: forbid-lucide\nmessage: Do not import icons from lucide-react\nrule:\n  pattern: import { $$$I } from 'lucide-react'\n",
    });
    const libs = (await scanProject(root))!.iconLibs!;
    expect(libs.map((l) => l.name)).toEqual(["project"]);
    // Lucide's proportions (5..19 of 24), in a 16px frame: the project's plus spans 4..20.
    const plus = `<svg viewBox="0 0 16 16" fill="none"><path d="M3.33 8H12.67" stroke="#117A3B" stroke-width="1.2"/><path d="M8 3.33V12.67" stroke="#117A3B" stroke-width="1.2"/></svg>`;
    // Paths are shown relative to the current folder.
    expect((await matchLibraryIcon(libs, plus))?.usage).toMatch(/^<PlusIcon \/> \(.*src\/components\/icons\/plus\.tsx\)$/);
  });

  it("does not take a stroked drawing for another stroked one a little apart", async () => {
    const root = await project({
      "package.json": JSON.stringify({ dependencies: { "lucide-react": "^1.0.0" } }),
      "node_modules/lucide-react/dist/esm/icons/monitor-check.js": lucideModule(
        "monitor-check",
        '[["path", { d: "m9 10 2 2 4-4", key: "a" }], ["rect", { width: "20", height: "14", x: "2", y: "3", rx: "2", key: "b" }], ["path", { d: "M12 17v4", key: "c" }], ["path", { d: "M8 21h8", key: "d" }]]',
      ),
    });
    const libs = (await scanProject(root))!.iconLibs!;
    const mail = `<svg viewBox="0 0 16 16" fill="none"><path d="M4.67 6L8 8.33L11.33 6" stroke="#AEB0AF" stroke-width="1.2"/><path d="M1.33 11.33V4.67C1.33 3.93 1.93 3.33 2.67 3.33H13.33C14.07 3.33 14.67 3.93 14.67 4.67V11.33C14.67 12.07 14.07 12.67 13.33 12.67H2.67C1.93 12.67 1.33 12.07 1.33 11.33Z" stroke="#AEB0AF" stroke-width="1.2"/></svg>`;
    expect(await matchLibraryIcon(libs, mail)).toBeUndefined();
  });

  it("reads bans from the options of no-restricted-imports only", async () => {
    const lucide = { "node_modules/lucide-react/dist/esm/icons/plus.js": lucideModule("plus", '[["path", { d: "M5 12h14M12 5v14", key: "a" }]]') };
    const pkg = JSON.stringify({ dependencies: { "lucide-react": "^1.0.0" } });
    const libsOf = async (files: Record<string, string>) => (await scanProject(await project({ "package.json": pkg, ...lucide, ...files })))?.iconLibs?.map((l) => l.name) ?? [];
    // Banned in eslint's flat config.
    expect(await libsOf({ "eslint.config.js": `export default [{ rules: { "no-restricted-imports": ["error", { paths: [{ name: "lucide-react", message: "Use our icons" }] }] } }];` })).toEqual([]);
    // Named elsewhere in a config that restricts something else, or with the rule off.
    expect(await libsOf({ "eslint.config.js": `export default [{ settings: { icons: "lucide-react" }, rules: { "no-restricted-imports": ["error", "lodash"] } }];` })).toEqual(["lucide-react"]);
    expect(await libsOf({ ".oxlintrc.json": `{ "rules": { "no-restricted-imports": ["off", { "paths": ["lucide-react"] }] } }` })).toEqual(["lucide-react"]);
  });
});
