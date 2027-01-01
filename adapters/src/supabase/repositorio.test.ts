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

  function clienteDeOcorrencia(resposta: { data: unknown[] | null; error: { message: string } | null }) {
    const chamadas: unknown[][] = [];
    const passo = (nome: string, proximo: unknown) => (...args: unknown[]) => {
      chamadas.push([nome, ...args]);
      return proximo;
    };
    const order = { limit: passo("limit", Promise.resolve(resposta)) };
    const lt = { order: passo("order", order) };
    const like = { lt: passo("lt", lt) };
    const select = { like: passo("like", like) };
    const client = { from: passo("from", { select: passo("select", select) }) } as unknown as ClienteSupabase;
    return { repo: criarAdapterSupabase(client).repo, chamadas };
  }

  it("lerUltimaOcorrencia pede uma linha, só desta campanha e antes de hoje", async () => {
    const { repo, chamadas } = clienteDeOcorrencia({ data: [{ email_type: "mail_mkt_a_b_2026-08-11" }], error: null });
    expect(await repo.lerUltimaOcorrencia({ prefixo: "mail_mkt_a_b_", antesDe: "2026-08-18" })).toBe("2026-08-11");
    expect(chamadas).toEqual([
      ["from", "nurture_email_log"],
      ["select", "email_type"],
      ["like", "email_type", "mail\\_mkt\\_a\\_b\\_____-__-__%"],
      ["lt", "email_type", "mail_mkt_a_b_2026-08-18"],
      ["order", "sent_at", { ascending: false }],
      ["limit", 1],
    ]);
  });

  it("lerUltimaOcorrencia: sem envio devolve null e erro do banco lança", async () => {
    const opts = { prefixo: "mail_mkt_a_", antesDe: "2026-08-18" };
    expect(await clienteDeOcorrencia({ data: [], error: null }).repo.lerUltimaOcorrencia(opts)).toBe(null);
    const comErro = clienteDeOcorrencia({ data: null, error: { message: "banco fora" } });
    await expect(comErro.repo.lerUltimaOcorrencia(opts)).rejects.toThrow("banco fora");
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
