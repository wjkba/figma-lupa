# `get_design` output format

The output has up to three sections. **## tokens** resolves the `$name`, `T<n>` and `E<n>` references used below it. **## components** holds each repeated component's definition. **## design** is the tree itself. A short header comes first: breadcrumb, fonts, asset counts and warnings.

## Layer lines

```
<kind> ["layer name"] #<id> <W>×<H> <prop>; <prop>; …; ["text content"]
```

- **kind** is one of `frame group section component set instance text svg img rect ellipse line`. Instances read `instance Card{Size=lg}` (component and variant).
- **Layer name** is omitted when it is a Figma default (`Frame 12`), when it equals the text content, or when it equals the component name.
- **#id** is the Figma node id. Pass it to any tool as `target`.
- **W×H** is the size in px (unrotated).
- Children are indented two spaces. Lines starting with `//` are notes that belong to the layer above.

## Props

| Prop | Meaning (CSS equivalent) |
|---|---|
| `w:fill` `h:hug` `fill` `hug` | Sizing on that axis. `fill` = stretch (`flex: 1` / `align-self: stretch`), `hug` = fit content. A bare `fill`/`hug` means both axes. No prop means fixed `W×H`. An instance prints `w:fixed`/`h:fixed` (bare `fixed` for both) where its component would hug. `h:fixed(content 40)` marks a fixed box smaller than its auto-layout content: Figma keeps the size and lets the content spill over, so the CSS needs the size even though the content is taller. |
| `minw` `maxw` `minh` `maxh` | min/max width/height. |
| `row` `col` `grid` | Auto layout: `display:flex` row/column, or CSS grid. |
| `gap` `rowgap` `wrap` | `gap` / `row-gap` / `flex-wrap: wrap`. |
| `p:t,r,b,l` | Padding, CSS shorthand order with commas (`p:8,16` = 8px 16px). |
| `justify:center\|end\|between` `align:center\|end\|baseline` | `justify-content` / `align-items` (start is the default and is omitted). |
| `cols:` `rows:` `cell:c,r` `span:CxR` | Grid tracks (`1fr`, px, `auto`) and child placement. |
| `abs` | `position: absolute` inside an auto layout parent. |
| `at:x,y` | `left`/`top` inside the parent, for layers not positioned by auto layout. Computed from the unrotated box. |
| `pin:right,bottom` `left+right` `center-x` `scale-x` | Figma constraints: how the layer follows when its parent resizes. |
| `rotate:-15deg` | CSS rotation (sign already converted). |
| `bg:` | `background`, CSS order (topmost first). Solid colours, exact `linear-/radial-/conic-gradient()`, `img(<hash> cover\|contain\|tile\|crop …)`. |
| `color:` | Text colour; for `svg`, the icon's fill colour(s) (`colors:` when several). |
| `border:1 #e4e7ec` | Width (per side `0,0,1,0` when they differ), optional `dashed(4,2)`, colour, and `outside`/`center` when not the default inside alignment. Figma draws an inside border over the padding without moving the content, so with one, `p:` and the children's `at:` are already reduced by its width: `box-sizing: border-box` then puts everything where Figma does. |
| `radius:8` `radius:8,8,0,0` `radius:full` `smooth:60%` | `border-radius` (tl,tr,br,bl). `full` = pill/circle. `smooth` = Figma corner smoothing. |
| `shadow:` `text-shadow:` | `box-shadow` / `text-shadow`, 1:1. |
| `blur:` `backdrop:` | `filter: blur()` / `backdrop-filter: blur()`, already halved from Figma's radius. |
| `opacity` `blend` `clip` `mask:alpha` | `opacity`, `mix-blend-mode`, `overflow: hidden`, mask layer. |
| `src:<hash> cover` | `img` layer (an image-filled rectangle/ellipse). The file comes from `export_assets`. |
| `hidden` | The layer is hidden (only shown with `include_hidden`, or toggled by a component property). |

## Text

```
text #15:1 312×28 w:fill; h:hug; font:$Heading/H3; color:$text/primary; text-align:center; "Wireless headphones"
  ~ "Terms" font:T2; color:#4f46e5; href:https://example.com/terms
```

- `font:` is always a token. Typography values read `Family weight [italic] size/line-height [ls:…em|px] [uppercase…] [underline…] [para:N]`. `line-height` is px, `%` or `normal`. `normal≈17` adds the height Figma renders that auto line height at, measured on texts that hug their height; `135%≈19` does the same where Figma rounds a percent line height per line (14px × 135% = 18.9). Write `line-height: 17px` (or `19px`) for an exact match.
- `~ "run" …` lines list styled runs that differ from the layer's base style. `@<offset>` is added when the same run text appears more than once.
- `ellipsis` / `ellipsis:2lines` means truncation. `valign`: vertical alignment inside a fixed-height box. `trim:cap` means leading-trim.

## Tokens

- `$color/brand/500` is a Figma variable or style name. Its value and `var(--…)` code syntax are in `## tokens`. Map it onto the codebase's existing tokens where one exists.
- `$name@0.5` means the token at 50% opacity (paint opacity). `$name@Collection` qualifies a name that exists in several variable collections.
- `$name=#123456` means the layer is bound to the token, but the value here differs (another mode or a local override).
- `T<n>` and `E<n>` are repeated typography and effect values, listed once in the table.

## The codebase's own tokens, icons and components

`lupa design` scans the folder it runs in (or `--project DIR`; `--project none` turns this off). It reads CSS, SCSS and Less variables, Tailwind themes (v4 `@theme` blocks, v3 `tailwind.config.*` read as text, never run), SVG files, the icon libraries in `package.json` and `mix.exs`, component files (`.tsx`, `.jsx`, `.vue`, `.svelte`, `.astro`, and Phoenix components in `.ex`) and CSS class names. It skips `node_modules`, build output, hidden folders and the assets folder.

- `$Paper = #ffffff → var(--color-bg)`: the project's variable with that value. Aliases (`--color-bg: var(--white)`) come first. A `project colors for values above:` list does the same for raw colours in the tree. Fonts get it in the header.
- `T4 = Inter 400 14/135%≈19 → .t-paragraph (styles/base.css)`: a class that sets only text properties (font, line-height, letter-spacing, text-transform, colour) with the same family, weight, size, line height, letter spacing and case.
- In a Tailwind project, the theme (v4 variables declared in `@theme` and in plugin theme blocks such as daisyUI's, or v3 colours, fonts and text sizes in `tailwind.config.*`) prints as the utilities they make, ahead of other names, and Tailwind's default theme counts unless the project resets it (`--color-*: initial` in v4, a `theme.colors` without `extend` in v3):
  - `#dddddd → *-grey-200`: use `bg-grey-200`, `text-grey-200`, `border-grey-200` and so on.
  - `fonts: Geist 400/500 → font-sans`.
  - `T4 = Geist 500 14/20 → text-sm font-medium leading-[20px]`: the theme's text size of that size, plus the classes for what differs from it (weight, line height, tracking, case).
- `// project has: .badge (components/badge.css)` under a component: the project defines a component or class by that name. Where Lupa can read a component's props, it prints them, `*` marking the default:
  - React (`.tsx`, `.jsx`): `<Button variant="default*|outline|ghost" size="sm|lg"> (src/components/ui/button.tsx)` from `cva(…)`/`tv(…)` variants, or string-union props (`tone?: "neutral" | "danger"`) when the file has one component. Each exported component of a file counts (`CardHeader` for "Card header").
  - Phoenix (`.ex`): `<.button variant="primary*|ghost" size="big|small" disabled> <:actions>` from the `attr` declarations (`values:` lists, also through module attributes) and `slot`s before `def button(assigns)`.
  - Shared UI folders (`components/ui`, `core_components`, `*_ui/`, `components/`) come first, mail templates last.
- With `-d`, an icon the project already has (the same drawing, in any colour, stroke width or size) is not written again. Its `src:` points at the project's file.
- With `-d`, an icon from an icon library the project declares and has installed is not written either. Its `src:` says how the project uses it: `<ChevronDown /> from lucide-react`, `<XMarkIcon /> from @heroicons/react/24/outline`, `<.icon name="hero-x-mark" />` (Phoenix), `<Lucideicons.chevron_down />` (Elixir `lucide_icons`), `<LuMail /> from react-icons/lu` (react-icons: only the sets the code imports). The project's own icon components (React or Phoenix components that render only an `<svg>`) come first: `<PlusIcon /> (components/icons/plus.tsx)`. A library the project's lint rules forbid importing is skipped. The drawings are compared as points along their lines, so a stroke Figma exported as an outline still matches, and so does the same drawing at another size or in a cropped frame.

## Components

```
## components
  Button{Variant=Primary} #7:1 120×40 hug; row; gap:8; p:10,16; bg:$brand; radius:8
    // props: Variant: Primary*|Secondary; Label: text="Button"; Has icon: bool=false
    text "Label" #8:1 56×20 hug; font:T4; color:#fff; "Button"
      // bound: text←Label

## design
  instance Button{Variant=Primary} #39:1 150×40 Label="Add to cart"; Has icon=true; w:fill
    ~ Icon: color:#000000
```

- A component used two or more times is printed once in `## components` with its property API (`*` marks the default variant). Instances list their props, their own sizing and position, and `~ path: change` lines for real overrides: text, style, `hidden`/`shown`, or `swap→Other`. Layer paths are relative to the instance; `[2]` disambiguates siblings that share a name, and layers with Figma's default names (`Frame 517`), which definition lines hide, appear as their definition id (`#6:958/00`). A definition does not print `fill` on its root: that refers to the variant set's own layout, not to where instances go. Changes that a component property drives are not repeated.
- A component used once is expanded in place.
- `components:"names"` prints instances as single lines (useful when the codebase already has the components). `components:"inline"` expands every instance.

## Folding and budget

- `+N more like ↑` means the next N siblings have the same structure as the layer just printed. `+N more alternating like the 2 above` is the same for a two-layer pattern, such as zebra rows. The lines under it give each sibling's id and its own texts and images.
- `… +N layers not shown → get_design #id` means that subtree was cut by the token budget, which is spent breadth-first. Fetch the subtree, or raise `budget`.
- `… +N layers not loaded` means the subtree was beyond `depth`.
