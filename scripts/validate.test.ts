import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const raiz = path.resolve(__dirname, "..");
let pasta: string;

beforeEach(() => {
  pasta = mkdtempSync(path.join(tmpdir(), "validate-"));
  cpSync(path.join(raiz, "examples/b2b-ai-training"), pasta, { recursive: true });
});

afterEach(() => rmSync(pasta, { recursive: true, force: true }));

function validar() {
  return spawnSync(process.execPath, [path.join(raiz, "scripts/validate.mjs"), pasta], { encoding: "utf8" });
}

describe("REGRESSÃO: campaign.json com JSON quebrado", () => {
  it("JSON quebrado reprova a pasta", () => {
    writeFileSync(path.join(pasta, "campaign.json"), "{ quebrado");
    const r = validar();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("- campaign.json:");
  });

  it("campaign.json ausente continua opcional", () => {
    expect(validar().status).toBe(0);
  });
});
