import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  detectBinaryMagic,
  findExactDigestMatches,
  inspectBufferForIpViolations,
} from "./verify-assets.js";

describe("verify-assets IP-firewall content checks", () => {
  it("blocks renamed media, archive, and Unity container bytes inside allowed extensions", () => {
    const samples: Array<[string, Buffer]> = [
      ["src/fake_sprite.ts", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])],
      ["src/fake_audio.json", Buffer.from("RIFF\x24\x00\x00\x00WAVEfmt ", "binary")],
      ["dist/assets/fake_bank.js", Buffer.from("FSB5\x01\x00\x00\x00payload", "binary")],
      ["src/fake_bundle.ts", Buffer.from("UnityFS\x00\x00\x00\x00\x08", "binary")],
      ["src/fake_meta.json", Buffer.from([0xaf, 0x1b, 0xb1, 0xfa, 0x1f, 0x00, 0x00, 0x00])],
      ["src/fake_ogg.js", Buffer.from("OggS\x00\x02\x00\x00", "binary")],
    ];

    for (const [rel, buf] of samples) {
      const scope = rel.startsWith("dist/") ? "dist" : "git";
      expect(detectBinaryMagic(buf)).not.toBeNull();
      expect(inspectBufferForIpViolations(rel, buf, scope).length).toBeGreaterThan(0);
    }
  });

  it("blocks disallowed image and audio extensions outside the text-source allowlist", () => {
    expect(inspectBufferForIpViolations("src/fish.png", Buffer.from("not png"), "git")).not.toEqual([]);
    expect(inspectBufferForIpViolations("public/bgm.wav", Buffer.from("not wav"), "git")).not.toEqual([]);
    expect(inspectBufferForIpViolations("dist/sprite.webp", Buffer.from("not webp"), "dist")).not.toEqual([]);
  });

  it("blocks NUL bytes and invalid UTF-8 sequences disguised as TypeScript or JSON", () => {
    expect(inspectBufferForIpViolations("src/blob.json", Buffer.from([0x7b, 0x00, 0x7d]), "git")).not.toEqual([]);
    expect(inspectBufferForIpViolations("src/bad_utf8.ts", Buffer.from([0xc3, 0x28]), "git")).not.toEqual([]);
  });

  it("blocks embedded base64 media data URIs and oversized raw base64 payloads", () => {
    const dataUri = `export const img = "data:image/png;base64,${"A".repeat(80)}";`;
    expect(inspectBufferForIpViolations("src/embedded.ts", Buffer.from(dataUri, "utf-8"), "git")).not.toEqual([]);

    const rawBlob = `export const raw = "${"Q".repeat(8200)}";`;
    expect(inspectBufferForIpViolations("dist/assets/index.js", Buffer.from(rawBlob, "utf-8"), "dist")).not.toEqual([]);
  });

  it("blocks retail identifiers and serialized GameDataSheet delimiters in shipping code and dist", () => {
    const leaked = Buffer.from('export const title = "DaveTheDiver";', "utf-8");
    expect(inspectBufferForIpViolations("src/title.ts", leaked, "git")).not.toEqual([]);
    expect(inspectBufferForIpViolations("dist/assets/index.js", leaked, "dist")).not.toEqual([]);
    expect(inspectBufferForIpViolations("README.md", leaked, "git")).not.toEqual([]);

    const tableLeak = Buffer.from('SomeTable@/{"TID":1}@/', "utf-8");
    expect(inspectBufferForIpViolations("src/data.json", tableLeak, "git")).not.toEqual([]);
    // Read-only local recon tooling may legitimately reference retail container markers.
    expect(inspectBufferForIpViolations("tools/oracle-dump.ts", leaked, "git")).toEqual([]);
  });

  it("detects exact SHA-256 matches against files copied and renamed from a reference root", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "krunked-verify-assets-"));
    try {
      const payload = Buffer.from('{"copied": true, "value": 42}\n', "utf-8");
      fs.writeFileSync(path.join(tmpDir, "retail-table.txt"), payload);

      const hit = findExactDigestMatches(
        [{ label: "git-index:src/renamed.json", buf: payload }],
        [{ name: "mock-retail", dir: tmpDir }],
      );
      expect(hit.matches.length).toBe(1);
      expect(hit.scannedRoots[0]).toEqual({ name: "mock-retail", fileCount: 1, hashedCount: 1 });

      const clean = findExactDigestMatches(
        [{ label: "git-index:src/original.json", buf: Buffer.from('{"original": true}\n', "utf-8") }],
        [{ name: "mock-retail", dir: tmpDir }],
      );
      expect(clean.matches).toEqual([]);
      expect(clean.scannedRoots[0]).toEqual({ name: "mock-retail", fileCount: 1, hashedCount: 0 });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("accepts clean original source modules and dist bundles", () => {
    const tsBuf = Buffer.from("export const SIM_TICK_HZ = 50 as const;\n", "utf-8");
    expect(inspectBufferForIpViolations("src/sim/config.ts", tsBuf, "git")).toEqual([]);
    expect(inspectBufferForIpViolations("dist/assets/index.js", tsBuf, "dist")).toEqual([]);
    expect(inspectBufferForIpViolations(".gitignore", Buffer.from("*.md\n!README.md\n", "utf-8"), "git")).toEqual([]);
  });
});
