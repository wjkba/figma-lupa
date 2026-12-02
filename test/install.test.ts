import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Bridge, SERVER_VERSION } from "../src/bridge/hub";
import { pluginWarnings } from "../src/cli";
import { compareVersions, linkSkill, refreshUpdateInfo, updateNotice } from "../src/install";
import { MIN_PLUGIN_VERSION, PROTOCOL_VERSION, type PluginInfo } from "../src/shared/protocol";

const tmp = (name: string) => mkdtempSync(path.join(tmpdir(), `lupa-${name}-`));

describe("compareVersions", () => {
  it("orders x.y.z versions numerically, a pre-release before its release", () => {
    expect(compareVersions("0.2.1", "0.2.0")).toBe(1);
    expect(compareVersions("0.10.0", "0.9.9")).toBe(1);
    expect(compareVersions("v1.0.0", "1.0.0")).toBe(0);
    expect(compareVersions("1.0.0-beta.1", "1.0.0")).toBe(-1);
    expect(compareVersions("0.2.0", "0.3.0")).toBe(-1);
  });
});

describe("linkSkill", () => {
  const source = () => {
    const dir = tmp("skill-src");
    writeFileSync(path.join(dir, "SKILL.md"), "new");
    return dir;
  };

  it("links the skill, and a second run changes nothing", () => {
    const skills = path.join(tmp("skills"), "nested");
    const src = source();
    expect(linkSkill(skills, src)).toContain("linked");
    const link = path.join(skills, "figma-implement");
    expect(readFileSync(path.join(link, "SKILL.md"), "utf8")).toBe("new");
    expect(linkSkill(skills, src)).toBe(`✓ Claude skill: ${link} → ${src}`);
  });

  it("moves a copied skill aside and re-points a link to an old install", () => {
    const skills = tmp("skills");
    const src = source();
    const link = path.join(skills, "figma-implement");
    mkdirSync(link);
    writeFileSync(path.join(link, "SKILL.md"), "old copy");
    expect(linkSkill(skills, src)).toContain("your copy is now");
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    const backup = `${link}.old-${new Date().toISOString().slice(0, 10)}`;
    expect(readFileSync(path.join(backup, "SKILL.md"), "utf8")).toBe("old copy");

    const other = source();
    expect(linkSkill(skills, other)).toContain(`it pointed at ${src}`);
    expect(readlinkSync(link)).toBe(other);
  });

  it("replaces a dangling link", () => {
    const skills = tmp("skills");
    symlinkSync(path.join(skills, "gone"), path.join(skills, "figma-implement"));
    const src = source();
    linkSkill(skills, src);
    expect(existsSync(path.join(skills, "figma-implement", "SKILL.md"))).toBe(true);
  });
});

describe("update notice", () => {
  const off = process.env.LUPA_NO_UPDATE_CHECK;
  afterEach(() => {
    process.env.LUPA_NO_UPDATE_CHECK = off;
  });

  it("asks npm at most once a day and prints the notice once a day", async () => {
    delete process.env.LUPA_NO_UPDATE_CHECK;
    const dir = tmp("cache");
    let asked = 0;
    const npm = async () => {
      asked++;
      return "9.0.0";
    };
    await refreshUpdateInfo(dir, npm);
    await refreshUpdateInfo(dir, npm);
    expect(asked).toBe(1);
    expect(updateNotice(dir, "0.2.0")).toBe("Lupa 9.0.0 is available (this is 0.2.0). To update, run: lupa update");
    expect(updateNotice(dir, "0.2.0")).toBeUndefined();
    expect(updateNotice(tmp("cache"), "0.2.0")).toBeUndefined();
  });

  it("says nothing when up to date, offline or turned off", async () => {
    delete process.env.LUPA_NO_UPDATE_CHECK;
    const dir = tmp("cache");
    await refreshUpdateInfo(dir, async () => undefined);
    expect(updateNotice(dir, "0.2.0")).toBeUndefined();
    const current = tmp("cache");
    await refreshUpdateInfo(current, async () => "0.2.0");
    expect(updateNotice(current, "0.2.0")).toBeUndefined();

    process.env.LUPA_NO_UPDATE_CHECK = "1";
    const quiet = tmp("cache");
    await refreshUpdateInfo(quiet, async () => "9.0.0");
    expect(existsSync(path.join(quiet, "update.json"))).toBe(false);
  });
});

describe("versions across processes", () => {
  it("warns only about a plugin too old for this lupa, or one with another protocol", () => {
    const plugin = { fileName: "App", pluginVersion: "0.1.0", protocol: PROTOCOL_VERSION } as PluginInfo;
    expect(pluginWarnings([plugin])[0]).toContain(`"App" is version 0.1.0, lupa ${SERVER_VERSION} needs ${MIN_PLUGIN_VERSION} or newer`);
    // The published plugin updates on its own schedule: an older release that is still compatible is fine.
    expect(pluginWarnings([{ ...plugin, pluginVersion: MIN_PLUGIN_VERSION }])).toEqual([]);
    expect(pluginWarnings([{ ...plugin, pluginVersion: "99.0.0" }])).toEqual([]);
    expect(pluginWarnings([{ ...plugin, pluginVersion: "99.0.0", protocol: PROTOCOL_VERSION + 1 }])[0]).toContain("Run lupa update");
  });

  it("a lupa serve hub tells peers its version and stops when asked", async () => {
    const port = 47000 + Math.floor(Math.random() * 2000);
    let stopped = false;
    const hub = new Bridge({ port, role: "hub", version: "0.0.1", onStopRequest: () => (stopped = true) });
    await hub.start();
    const peer = new Bridge({ port, role: "peer" });
    try {
      await peer.start();
      expect(peer.hubVersion).toBe("0.0.1");
      expect(peer.hubCanStop).toBe(true);
      peer.askHubToStop();
      for (let i = 0; i < 50 && !stopped; i++) await new Promise((r) => setTimeout(r, 20));
      expect(stopped).toBe(true);
    } finally {
      await peer.close();
      await hub.close();
    }
  });

  it("a hub without a stop handler (an MCP server's) says so", async () => {
    const port = 49000 + Math.floor(Math.random() * 1000);
    const hub = new Bridge({ port, role: "hub" });
    await hub.start();
    const peer = new Bridge({ port, role: "peer" });
    try {
      await peer.start();
      expect(peer.hubVersion).toBe(SERVER_VERSION);
      expect(peer.hubCanStop).toBe(false);
    } finally {
      await peer.close();
      await hub.close();
    }
  });
});
