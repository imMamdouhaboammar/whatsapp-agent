import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { verifyPublicationGate } from "../scripts/changelog-publish-gate";

const HEAD_SHA = "a".repeat(40);

function setupTempGateFixture(opts: {
  entryCount?: number;
  sourceHeadSha?: string;
  jsContent?: string;
}): { dir: string; manifestPath: string; assetsDir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "changelog-gate-"));
  const manifestPath = path.join(dir, "publication-manifest.json");
  const assetsDir = path.join(dir, "assets");
  fs.mkdirSync(assetsDir, { recursive: true });

  fs.writeFileSync(
    manifestPath,
    JSON.stringify({
      schemaVersion: 1,
      sourceHeadSha: opts.sourceHeadSha ?? HEAD_SHA,
      generatedAt: "2026-12-04T11:00:00Z",
      latestRelease: "1.5.0",
      entryCount: opts.entryCount ?? 5,
      contentHash: "b".repeat(64),
    }),
  );
  fs.writeFileSync(path.join(assetsDir, "index.js"), opts.jsContent ?? "console.log('ok');");

  return { dir, manifestPath, assetsDir };
}

describe("changelog publication & freshness gate (PR06)", () => {
  test("passes when manifest is fresh, non-empty, and bundle is within budget", () => {
    const fixture = setupTempGateFixture({});
    const res = verifyPublicationGate({
      manifestPath: fixture.manifestPath,
      assetsDir: fixture.assetsDir,
      expectedHeadSha: HEAD_SHA,
    });
    expect(res.ok).toBe(true);
    expect(res.entryCount).toBe(5);
    fs.rmSync(fixture.dir, { recursive: true, force: true });
  });

  test("blocks empty feed (entryCount === 0) and stale sourceHeadSha", () => {
    const emptyFix = setupTempGateFixture({ entryCount: 0 });
    const emptyRes = verifyPublicationGate({
      manifestPath: emptyFix.manifestPath,
      assetsDir: emptyFix.assetsDir,
    });
    expect(emptyRes.ok).toBe(false);
    expect(emptyRes.errors.some((e) => e.includes("entryCount is 0"))).toBe(true);
    fs.rmSync(emptyFix.dir, { recursive: true, force: true });

    const staleFix = setupTempGateFixture({ sourceHeadSha: "c".repeat(40) });
    const staleRes = verifyPublicationGate({
      manifestPath: staleFix.manifestPath,
      assetsDir: staleFix.assetsDir,
      expectedHeadSha: HEAD_SHA,
    });
    expect(staleRes.ok).toBe(false);
    expect(staleRes.errors.some((e) => e.includes("Stale manifest"))).toBe(true);
    fs.rmSync(staleFix.dir, { recursive: true, force: true });
  });

  test("blocks JS bundle exceeding maxGzipBytes budget", () => {
    const fixture = setupTempGateFixture({ jsContent: "x".repeat(500) });
    const res = verifyPublicationGate({
      manifestPath: fixture.manifestPath,
      assetsDir: fixture.assetsDir,
      maxGzipBytes: 10,
    });
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.includes("Bundle budget exceeded"))).toBe(true);
    fs.rmSync(fixture.dir, { recursive: true, force: true });
  });
});
