import { describe, it, expect, vi } from "vitest";
import { criarAdapterSupabase, type ClienteSupabase } from "./repositorio";

function clientFake(comportamento: {
  range?: (inicio: number, fim: number) => unknown;
  insertError?: { code?: string; message: string } | null;
}) {
  const range = vi.fn(comportamento.range ?? (() => ({ data: [], error: null })));
  const select = vi.fn(() => ({
    range,
    gte: vi.fn(() => ({ range })),
  }));
  const client = {
    from: vi.fn((tabela: string) => ({
      select: select,
      insert: vi.fn(() => ({
        select: vi.fn(() => ({
          single: vi.fn(async () => ({ data: null, error: comportamento.insertError ?? null })),
        })),
        then: (fn?: (v: { data: unknown | null; error: { code?: string; message: string } | null }) => unknown) =>
          Promise.resolve(fn ? fn({ data: null, error: comportamento.insertError ?? null }) : undefined),
      })),
    })),
    rpc: vi.fn(async () => ({ error: null })),
  } as unknown as ClienteSupabase;
  return { client, range };
}

describe("adapter supabase", () => {
  it("lerLeads usa range() paginado — nunca select cru", async () => {
    const { client, range } = clientFake({});
    const { repo } = criarAdapterSupabase(client);
    await repo.lerLeads({ offset: 0, limite: 1000 });
    expect(range).toHaveBeenCalledWith(0, 999);
    await repo.lerLeads({ offset: 1000, limite: 1000 });
    expect(range).toHaveBeenLastCalledWith(1000, 1999);
  });

  it("23505 vira duplicado", async () => {
    const { client } = clientFake({ insertError: { code: "23505", message: "duplicate" } });
    const { repo } = criarAdapterSupabase(client);
    const r = await repo.reservarNoLog({
      leadId: "l1", email: "a@x.com", emailType: "t", sentAt: "2026-08-18T10:00:00-03:00",
    });
    expect(r).toBe("duplicado");
  });

  it("erro genérico de insert vira erro", async () => {
    const { client } = clientFake({ insertError: { code: "42P01", message: "x" } });
    const { repo } = criarAdapterSupabase(client);
    const r = await repo.reservarNoLog({
      leadId: "l1", email: "a@x.com", emailType: "t", sentAt: "2026-08-18T10:00:00-03:00",
    });
    expect(r).toBe("erro");
  });

  it("fila mapeia os RPCs com os argumentos certos", async () => {
    const { client } = clientFake({});
    const { fila } = criarAdapterSupabase(client);
    const email = {
      to: "a@x.com", subject: "s", html: "<p>x</p>", emailType: "mail_mkt", idempotencyKey: "k",
    };
    await fila.reservar(email);
    expect(client.rpc).toHaveBeenCalledWith("reserve_nurture_email_outbox", {
      p_idempotency_key: "k", p_email_args: email, p_source: "nurture", p_source_ids: [],
    });
    await fila.concluir("k");
    await fila.liberar("k");
    const chamadas = (client.rpc as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]);
    expect(chamadas).toContain("complete_nurture_email_outbox");
    expect(chamadas).toContain("release_nurture_email_outbox");
  });

  const falhaNaSegundaPagina = (linha: unknown) => (inicio: number) =>
    inicio === 0
      ? { data: Array.from({ length: 1000 }, () => linha), error: null }
      : { data: null, error: { message: "queda na segunda página" } };

  it("descadastros: erro na segunda página interrompe, sem lista parcial", async () => {
    const { client, range } = clientFake({ range: falhaNaSegundaPagina({ email: "a@x.com" }) });
    const { repo } = criarAdapterSupabase(client);
    await expect(repo.lerSupressoes()).rejects.toThrow("leitura incompleta de descadastros");
    expect(range).toHaveBeenCalledTimes(2);
  });

  it("histórico de envios: erro na segunda página interrompe", async () => {
    const linha = { to_email: "a@x.com", email_type: "t", sent_at: "2026-08-18T10:00:00Z" };
    const { client } = clientFake({ range: falhaNaSegundaPagina(linha) });
    const { repo } = criarAdapterSupabase(client);
    await expect(repo.lerLogDeEnvio({ desde: "2026-08-17T00:00:00Z" })).rejects.toThrow("leitura incompleta de histórico");
  });

  it("erro de leitura mostra só o código, sem o texto da resposta", async () => {
    const { client } = clientFake({
      range: () => ({ data: null, error: { code: "57014", message: '[{"email":"a@x.com"' } }),
    });
    const { repo } = criarAdapterSupabase(client);
    const leituras = [
      () => repo.lerSupressoes(),
      () => repo.lerLogDeEnvio({ desde: "2026-08-17T00:00:00Z" }),
      () => repo.lerLeads({ offset: 0, limite: 1000 }),
    ];
    for (const ler of leituras) {
      const erro = await ler().then(() => null, (e: Error) => e);
      expect(erro?.message).toContain("57014");
      expect(erro?.message).not.toContain("a@x.com");
    }
  });

  it("leads: erro na segunda página interrompe", async () => {
    const { client } = clientFake({ range: falhaNaSegundaPagina({ id: "l1", email: "a@x.com" }) });
    const { repo } = criarAdapterSupabase(client);
    await repo.lerLeads({ offset: 0, limite: 1000 });
    await expect(repo.lerLeads({ offset: 1000, limite: 1000 })).rejects.toThrow("leitura incompleta de leads");
  });
});
