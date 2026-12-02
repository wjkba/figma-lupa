/** Turning what the agent passes (URL, ids, nothing) into node ids. */

export interface Target {
  ids: string[];
  fileKey?: string;
  /** The file name in the link's path, as Figma writes it (spaces as dashes). */
  fileName?: string;
}

const ID = /^I?\d+[:-]\d+(;I?\d+[:-]\d+)*$/;

/** `12-34` (URL form) → `12:34`. Instance paths keep their `;` separators. */
export function normalizeId(id: string): string {
  const t = id.trim().replace(/^#/, "");
  if (!ID.test(t)) throw new Error(`"${id}" is not a Figma node id (expected something like 12:34)`);
  return t.replace(/(\d+)-(\d+)/g, "$1:$2");
}

/**
 * Accepts Figma links (design/file/proto/board, with or without node-id), node ids, or a mix,
 * separated by spaces (ids also by commas). Links must all point into the same file.
 */
export function parseTarget(input: string | undefined): Target {
  const ids: string[] = [];
  let fileKey: string | undefined;
  let fileName: string | undefined;
  for (const part of (input ?? "").trim().split(/\s+/).filter(Boolean)) {
    if (!/^https?:\/\//i.test(part)) {
      ids.push(...part.split(",").filter(Boolean).map(normalizeId));
      continue;
    }
    const t = parseUrl(part);
    if (fileKey && t.fileKey && t.fileKey !== fileKey) throw new Error("The links point into different Figma files: read them one at a time.");
    fileKey ??= t.fileKey;
    fileName ??= t.fileName;
    ids.push(...t.ids);
  }
  return { ids, fileKey, fileName };
}

function parseUrl(s: string): Target {
  let url: URL;
  try {
    url = new URL(s);
  } catch {
    throw new Error(`Could not parse the URL "${s}"`);
  }
  if (!/(^|\.)figma\.com$/i.test(url.hostname)) throw new Error(`Not a Figma URL: ${url.hostname}`);
  const parts = url.pathname.split("/").filter(Boolean);
  // /design/<key>/<name>, /design/<key>/branch/<branchKey>/<name>, /file/…, /proto/…, /board/…
  let fileKey: string | undefined;
  let name: string | undefined;
  const kind = parts[0];
  if (kind && ["design", "file", "proto", "board", "slides", "make"].includes(kind)) {
    fileKey = parts[1];
    name = parts[2];
    if (parts[2] === "branch" && parts[3]) [fileKey, name] = [parts[3], parts[4]];
  }
  const nodeId = url.searchParams.get("node-id") ?? url.searchParams.get("starting-point-node-id");
  const ids = nodeId ? [normalizeId(decodeURIComponent(nodeId))] : [];
  return { ids, fileKey, fileName: name && safeDecode(name) };
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
