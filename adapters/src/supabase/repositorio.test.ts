import { describe, it, expect, vi } from "vitest";
import { criarAdapterSupabase, type ClienteSupabase } from "./repositorio";

function clientFake(comportamento: {
  range?: (inicio: number, fim: number) => unknown;
  insertError?: { code?: string; message: string } | null;
}) {
  const range = vi.fn(comportamento.range ?? (() => ({ data: [], error: null })));
  const consulta = {
    range,
    gte: vi.fn(() => consulta),
    in: vi.fn(() => consulta),
    lte: vi.fn(() => consulta),
  };
  const select = vi.fn(() => consulta);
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
  return { client, range, select, consulta };
}

describe("adapter supabase", () => {
  it("projeta os campos dos leads e aplica o público antes de paginar", async () => {
    const { client, select, consulta, range } = clientFake({});
    const { repo } = criarAdapterSupabase(client);
    const filtro = {
      segmentos: ["empresa"], fontes: ["lp-kit"], criadoAte: "2026-08-15T13:00:00.000Z",
    };
    for (const offset of [0, 1000]) {
      await repo.lerLeads({ offset, limite: 1000, filtro });
    }
    expect(select).toHaveBeenNthCalledWith(1, "id,email,name,segment,source,createdAt:created_at");
    expect(consulta.in.mock.calls).toEqual([
      ["segment", ["empresa"]], ["source", ["lp-kit"]],
      ["segment", ["empresa"]], ["source", ["lp-kit"]],
    ]);
    expect(consulta.lte).toHaveBeenCalledTimes(2);
    expect(consulta.lte).toHaveBeenLastCalledWith("created_at", filtro.criadoAte);
    expect(consulta.lte.mock.invocationCallOrder[0]).toBeLessThan(range.mock.invocationCallOrder[0]!);
    expect(range).toHaveBeenLastCalledWith(1000, 1999);
  });

  it("listas de público vazias não restringem a consulta", async () => {
    const { client, consulta } = clientFake({});
    await criarAdapterSupabase(client).repo.lerLeads({
      offset: 0, limite: 10, filtro: { segmentos: [], fontes: [] },
    });
    expect(consulta.in).not.toHaveBeenCalled();
    expect(consulta.lte).not.toHaveBeenCalled();
  });

  it("histórico projeta só o contrato e mantém data, paginação e mapeamento", async () => {
    const linha = { to_email: "", email_type: "teste", sent_at: "2026-08-18T13:00:00Z" };
    const { client, select, consulta, range } = clientFake({
      range: (inicio) => ({ data: Array.from({ length: inicio === 0 ? 1000 : 1 }, () => linha), error: null }),
    });
    const desde = "2026-08-17T13:00:00Z";
    const log = await criarAdapterSupabase(client).repo.lerLogDeEnvio({ desde });
    expect(select.mock.calls).toEqual([["to_email,email_type,sent_at"], ["to_email,email_type,sent_at"]]);
    expect(consulta.gte).toHaveBeenCalledWith("sent_at", desde);
    expect(range.mock.calls).toEqual([[0, 999], [1000, 1999]]);
    expect(log).toHaveLength(1001);
    expect(log[1000]).toEqual({ email: linha.to_email, emailType: linha.email_type, sentAt: linha.sent_at });
  });

  it("lerLeads usa range() paginado — nunca select cru", async () => {
    const { client, range } = clientFake({});
    const { repo } = criarAdapterSupabase(client);
    await repo.lerLeads({ offset: 0, limite: 1000 });
    expect(range).toHaveBeenCalledWith(0, 999);
    await repo.lerLeads({ offset: 1000, limite: 1000 });
    expect(range).toHaveBeenLastCalledWith(1000, 1999);
  });

  it("lerLeads entrega a data do cadastro no campo createdAt", async () => {
    const linha = {
      id: "l1", email: "a@x.com", name: "Ana", segment: "empresa", source: "lp-kit",
      createdAt: "2026-08-01T10:00:00+00:00",
    };
    const { client } = clientFake({ range: () => ({ data: [linha], error: null }) });
    const { itens } = await criarAdapterSupabase(client).repo.lerLeads({ offset: 0, limite: 1000 });
    expect(itens).toEqual([linha]);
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
});
