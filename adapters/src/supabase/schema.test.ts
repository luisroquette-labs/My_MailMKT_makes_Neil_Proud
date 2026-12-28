import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";

const schema = readFileSync(new URL("./schema.sql", import.meta.url), "utf8");

describe("schema supabase", () => {
  it("fila de envio tem índice parcial para pendências e reservas órfãs", () => {
    expect(schema).toMatch(
      /create index if not exists \w+\s+on public\.nurture_email_outbox \(reserved_at\) where sent_at is null;/,
    );
  });
});
