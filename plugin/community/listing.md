# Figma Community listing

What to paste into Figma's publish dialog. `icon.png` (128×128) and `cover.png` (1920×960, from `cover.html`) are the images.

**Name:** Lupa

**Tagline:** Let your coding agent read this design and build it faithfully in your codebase.

**Description:**

Lupa connects a Figma file to the coding agent on your computer (Claude Code, Codex, Cursor or any agent with a shell). The agent asks for a frame and gets back a compact description of it: the layout as flex and grid, exact sizes and CSS values, design tokens by name, each repeated component once, and the icons and images as files.

Run in your project, Lupa also matches the design to your code: the CSS or Tailwind variable for each colour and font, the component you already have with its props, and the icon from the library you use. After building, the agent compares its page with the design and gets the differences named by Figma layer.

The plugin is read-only: it never changes the file. It talks only to Lupa on your own computer (localhost), and nothing is sent anywhere else.

Lupa itself is a command-line tool, and the plugin needs it:

1. Install it: `npm install -g figma-lupa && lupa setup` (Node 20 or newer).
2. Open your design, run this plugin, and keep its small window open.
3. Ask your agent to implement the selected frame, or give it a link to the frame.

Docs and source: https://github.com/wjkba/figma-lupa

**Tags (up to 5):** developer handoff, design to code, ai, design tokens, react

**Support contact:** https://github.com/wjkba/figma-lupa/issues

**Network access (asked by the dialog):** The plugin connects only to `ws://localhost:38451`, the Lupa command-line tool on the same machine. It sends the parts of the design the user's agent asks for; nothing leaves the computer.
