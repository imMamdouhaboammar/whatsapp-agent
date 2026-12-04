import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { parsePublicationManifest } from "../src/changelog/schema";

export const MAX_BUNDLE_GZIP_BYTES = 120 * 1024;

export interface GateCheckResult {
  ok: boolean;
  errors: string[];
  totalGzipBytes: number;
  entryCount: number;
}

export function verifyPublicationGate(input: {
  manifestPath: string;
  assetsDir: string;
  expectedHeadSha?: string;
  maxGzipBytes?: number;
}): GateCheckResult {
  const errors: string[] = [];
  const maxBytes = input.maxGzipBytes ?? MAX_BUNDLE_GZIP_BYTES;
  let entryCount = 0;

  try {
    const raw = JSON.parse(fs.readFileSync(input.manifestPath, "utf8")) as unknown;
    const parsed = parsePublicationManifest(raw);
    if (!parsed.ok) {
      errors.push(`Invalid publication manifest: ${parsed.error}`);
    } else {
      entryCount = parsed.value.entryCount;
      if (parsed.value.entryCount === 0) {
        errors.push("Publication blocked: entryCount is 0 (empty feed guard)");
      }
      if (input.expectedHeadSha && parsed.value.sourceHeadSha !== input.expectedHeadSha) {
        errors.push(
          `Stale manifest: sourceHeadSha ${parsed.value.sourceHeadSha} !== expected ${input.expectedHeadSha}`,
        );
      }
    }
  } catch (err: unknown) {
    errors.push(`Cannot read manifest at ${input.manifestPath}: ${String(err)}`);
  }

  let totalGzipBytes = 0;
  try {
    const files = fs.readdirSync(input.assetsDir).filter((f) => f.endsWith(".js"));
    if (files.length === 0) {
      errors.push(`No JS assets found in ${input.assetsDir}`);
    }
    for (const file of files) {
      const content = fs.readFileSync(path.join(input.assetsDir, file));
      totalGzipBytes += zlib.gzipSync(content).byteLength;
    }
    if (totalGzipBytes > maxBytes) {
      errors.push(
        `Bundle budget exceeded: ${totalGzipBytes} gzipped bytes > ${maxBytes} limit`,
      );
    }
  } catch (err: unknown) {
    errors.push(`Cannot inspect JS assets in ${input.assetsDir}: ${String(err)}`);
  }

  return {
    ok: errors.length === 0,
    errors,
    totalGzipBytes,
    entryCount,
  };
}

if (import.meta.main) {
  const repoRoot = path.resolve(import.meta.dir, "..");
  const headArgIdx = process.argv.indexOf("--head-sha");
  const expectedHeadSha = headArgIdx >= 0 ? process.argv[headArgIdx + 1] : undefined;

  const result = verifyPublicationGate({
    manifestPath: path.join(
      repoRoot,
      "changelog-site",
      "public",
      "data",
      "publication-manifest.json",
    ),
    assetsDir: path.join(repoRoot, "changelog-site", "dist", "assets"),
    expectedHeadSha,
  });

  if (!result.ok) {
    for (const err of result.errors) {
      console.error(`[changelog:gate] FAIL: ${err}`);
    }
    process.exit(1);
  }

  console.log(
    `[changelog:gate] PASS: ${result.entryCount} entries, ${(result.totalGzipBytes / 1024).toFixed(2)} KB gzipped JS`,
  );
}
