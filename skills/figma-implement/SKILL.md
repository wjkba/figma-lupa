---
name: figma-implement
description: Implement a Figma frame or component faithfully in code with the `lupa` CLI (design, screenshot, assets, compare). Use when the user shares a Figma link, mentions the selected frame in Figma, or asks to build or match UI from a Figma design.
---

# Implementing a Figma design with Lupa

`lupa` reads the live Figma file through the Lupa plugin, and it is read-only. `[target]` is a Figma URL (in quotes, because it contains `&`), node ids like `12:34`, or nothing for the current selection. When a session also has the Lupa MCP tools (`get_design`, …), they take the same options.

- **`lupa` is not installed:** ask the user to run `npm install -g figma-lupa && lupa setup`.
- **No Figma file is connected:** ask the user to do what the error says, and wait for them.
- **A line starting with `lupa:`** (a newer Lupa, or a plugin on another version): pass it on in your report. Updating is up to the user.

## 1. Read

1. Run `lupa format` and read it before the first `lupa design`. It is the legend for the layer tree (sizing, `→`, `src:`, `+N more`, `//` lines), and `lupa design` doesn't repeat it.
2. From the project's root, run `lupa design [target] -d <the project's asset folder> --screenshot` and read the whole output before writing code.
   - When the task names several frames or components (a screen and its component set, say), pass every link in this one call. Components and tokens they share are then printed once.
   - `-d` writes the icons the project doesn't have yet as SVG, and the images as their original files. Use each layer's `src:` path; you don't need to open the files. Add `--current-color` for monochrome icons that should inherit the text colour, and follow the project's icon conventions (sprite, components). If the project keeps its icons as components rather than files, point `-d` at a scratch folder outside the project and turn the icons you need into components, so no unused SVG files are left behind.
   - Open the `image:` file under `## screenshot` to see the intent: hierarchy, alignment, what is decorative.
   - `--components names` gives a smaller output when the codebase already has most of the components.
   - Before building a part marked `… +N layers not shown`, do what the marker says: `lupa design <id> -d <same folder>`, or a bigger `--budget` when the target itself was cut.
3. Look up what has no `→` in the project's theme object (styled-components, MUI, Chakra…) or tokens file, which Lupa doesn't read.

## 2. Build

- **Components:** use the ones the codebase already has and map the Figma variants onto their props. `// project has:` marks those Lupa matched by name. Build any other repeated component once.
- **Icons:** use the project's or library's icon named in `src:` as written, with the layer's size and colour.
- **Colours:** for every colour, `$token` or raw, use the project token after `→`, or else one with the same name or the same value (compare across hex/rgb notation; `$token@0.5` is that token at 50% opacity, e.g. `bg-primary/50`). Write a literal colour only when no token matches.
  - Same name, different value: use the project token and mention the difference in your summary.
  - Value merely close: keep the literal and list the near miss in your summary.
- **Typography:** use the project's text style or utilities after `→`, and keep the exact line-height and letter-spacing.
- **Layout:** on responsive containers, prefer the `fill`/`hug` behaviour over hard-coding the frame width.
- **Notes:** follow `// note:` and `// on click → …`. They come from the designer.

## 3. Verify

1. Start the page that shows your implementation (dev server, Storybook). A static page needs no server: pass its `file://` URL.
2. Run `lupa compare [target] --url <page url> --selector <css selector of the element>`, then open the design | implementation | diff image it writes. If the page can't be rendered here, pass a PNG screenshot of the element with `--image <png>` instead of `--url`.
3. Fix the layers it names. Compare against that layer's line in `lupa design`, not by eye. Repeat until the remaining mismatch is font anti-aliasing or intended (dynamic data, a responsive width).
4. Search your changes for literal colours (`#`, `rgb(`, `hsl(`, arbitrary Tailwind values like `bg-[#…]`) and check each one against the **Colours** rule.
5. When the design itself is unclear, `lupa css <id>` shows Figma's own Dev Mode CSS as a cross-check.

`lupa help` lists every command and option. When the user names a screen but gives no link, find it with `lupa outline` (pages and top-level frames) or `lupa find <text>` (layer names; `--text` for text content). To bootstrap a theme, use `lupa tokens --format css`. To export the target layers themselves rather than the icons and images inside them, use `lupa assets --as svg|png`.
