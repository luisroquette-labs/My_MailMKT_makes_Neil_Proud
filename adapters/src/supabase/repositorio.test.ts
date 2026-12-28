import { describe, it, expect, vi } from "vitest";
import { criarAdapterSupabase, type ClienteSupabase } from "./repositorio";

function clientFake(comportamento: {
  range?: (inicio: number, fim: number) => unknown;
  insertError?: { code?: string; message: string } | null;
}) {
  const range = vi.fn(comportamento.range ?? (() => ({ data: [], error: null })));
  const gte = vi.fn(() => ({ range }));
  const select = vi.fn(() => ({
    range,
    gte,
  }));
  const single = vi.fn(async () => ({ data: null, error: comportamento.insertError ?? null }));
  const selectInsert = vi.fn(() => ({ single }));
  const insert = vi.fn(() => ({
    select: selectInsert,
    then: (fn?: (v: { data: unknown | null; error: { code?: string; message: string } | null }) => unknown) =>
      Promise.resolve(fn ? fn({ data: null, error: comportamento.insertError ?? null }) : undefined),
  }));
  const rpc = vi.fn<ClienteSupabase["rpc"]>(async () => ({ error: null }));
  const client = {
    from: vi.fn(() => ({ select, insert })),
    rpc,
  } as unknown as ClienteSupabase;
  return { client, range, select, gte, insert, selectInsert, single, rpc };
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
    expect(client.rpc).toHaveBeenLastCalledWith("complete_nurture_email_outbox", {
      p_idempotency_key: "k", p_resend_id: null,
    });
    await fila.liberar("k-retry");
    expect(client.rpc).toHaveBeenLastCalledWith("release_nurture_email_outbox", {
      p_idempotency_key: "k-retry", p_last_error: "falha definitiva — liberado para retry",
    });
  });

  it("fila encaminha reivindicação, listagem, remoção e descarte", async () => {
    const { client, rpc } = clientFake({});
    const { fila } = criarAdapterSupabase(client);
    const email = { to: "", subject: "s", html: "<p>x</p>", emailType: "mail_mkt", idempotencyKey: "pendente" };
    rpc.mockResolvedValueOnce({ data: email, error: null });
    expect(await fila.reivindicar("pendente")).toEqual(email);
    expect(rpc).toHaveBeenLastCalledWith("claim_nurture_email_outbox", { p_idempotency_key: "pendente" });

    const criadoEm = "2026-08-18T10:00:00-03:00";
    rpc.mockResolvedValueOnce({ data: [{
      idempotency_key: "pendente", email_args: email, created_at: criadoEm, last_attempt_at: null,
    }], error: null });
    expect(await fila.listarPendentes()).toEqual([{
      idempotencyKey: "pendente", email, criadoEm, ultimaTentativaEm: null,
    }]);
    expect(rpc).toHaveBeenLastCalledWith("list_nurture_email_outbox_pending", {});

    rpc.mockResolvedValueOnce({ data: 2, error: null });
    expect(await fila.removerOrfas(criadoEm)).toBe(2);
    expect(rpc).toHaveBeenLastCalledWith("remove_nurture_email_outbox_orfas", { p_older_than: criadoEm });
    await fila.descartar("descartada");
    expect(rpc).toHaveBeenLastCalledWith("discard_nurture_email_outbox", { p_idempotency_key: "descartada" });
  });

  it("fila preserva retornos de reserva e trata respostas vazias e erros", async () => {
    const { client, rpc } = clientFake({});
    const { fila } = criarAdapterSupabase(client);
    const email = { to: "", subject: "s", html: "", emailType: "mail_mkt", idempotencyKey: "k" };
    rpc.mockResolvedValueOnce({ data: true, error: null });
    expect(await fila.reservar(email)).toBe(true);
    rpc.mockResolvedValueOnce({ data: false, error: null });
    expect(await fila.reservar(email)).toBe(false);
    rpc.mockResolvedValue({ data: null, error: { message: "indisponível" } });
    expect(await fila.reservar(email)).toBe(false);
    expect(await fila.reivindicar("k")).toBeNull();
    expect(await fila.listarPendentes()).toEqual([]);
    expect(await fila.removerOrfas("2026-08-18")).toBe(0);
    rpc.mockResolvedValue({ data: null, error: null });
    expect(await fila.reivindicar("k")).toBeNull();
    expect(await fila.listarPendentes()).toEqual([]);
    expect(await fila.removerOrfas("2026-08-18")).toBe(0);
  });

  it("lerSupressoes pagina, normaliza e elimina duplicatas", async () => {
    const { client, range, select } = clientFake({});
    range.mockReturnValueOnce({ data: Array.from({ length: 1000 }, () => ({ email: "DESTINATARIO" })), error: null });
    range.mockReturnValueOnce({ data: [{ email: "outro" }], error: null });
    expect(await criarAdapterSupabase(client).repo.lerSupressoes()).toEqual(new Set(["destinatario", "outro"]));
    expect(client.from).toHaveBeenCalledWith("nurture_suppressions");
    expect(select).toHaveBeenCalledWith("email");
    expect(range.mock.calls).toEqual([[0, 999], [1000, 1999]]);
  });

  it("lerLogDeEnvio filtra, pagina e mapeia as linhas", async () => {
    const { client, range, select, gte } = clientFake({});
    const desde = "2026-08-18T10:00:00-03:00";
    const linha = { to_email: "destinatario", email_type: "mail_mkt", sent_at: desde };
    range.mockReturnValueOnce({ data: Array.from({ length: 1000 }, () => linha), error: null });
    range.mockReturnValueOnce({ data: [{ ...linha, email_type: "outro" }], error: null });
    const log = await criarAdapterSupabase(client).repo.lerLogDeEnvio({ desde });
    expect(log).toEqual([
      ...Array.from({ length: 1000 }, () => ({ email: "destinatario", emailType: "mail_mkt", sentAt: desde })),
      { email: "destinatario", emailType: "outro", sentAt: desde },
    ]);
    expect(client.from).toHaveBeenCalledWith("nurture_email_log");
    expect(select).toHaveBeenCalledWith("*");
    expect(gte.mock.calls).toEqual([["sent_at", desde], ["sent_at", desde]]);
    expect(range.mock.calls).toEqual([[0, 999], [1000, 1999]]);
  });

  it("reservarNoLog mapeia a inserção bem-sucedida", async () => {
    const { client, insert, selectInsert, single } = clientFake({});
    const reserva = { leadId: "l1", email: "destinatario", emailType: "mail_mkt", sentAt: "2026-08-18" };
    expect(await criarAdapterSupabase(client).repo.reservarNoLog(reserva)).toBe("ok");
    expect(client.from).toHaveBeenCalledWith("nurture_email_log");
    expect(insert).toHaveBeenCalledWith({
      lead_id: reserva.leadId, to_email: reserva.email, email_type: reserva.emailType, sent_at: reserva.sentAt,
    });
    expect(selectInsert).toHaveBeenCalledWith("id");
    expect(single).toHaveBeenCalledOnce();
  });

  it("eventos mapeia abertura e clique", async () => {
    const { client, insert } = clientFake({});
    const { eventos } = criarAdapterSupabase(client);
    const base = { email: "destinatario", emailType: "mail_mkt", em: "2026-08-18" };
    await eventos.registrar({ ...base, tipo: "abertura" });
    expect(client.from).toHaveBeenLastCalledWith("nurture_email_events");
    expect(insert).toHaveBeenLastCalledWith({ email: base.email, email_type: base.emailType, opened_at: base.em });
    await eventos.registrar({ ...base, tipo: "clique", url: "https://example.invalid/destino" });
    expect(insert).toHaveBeenLastCalledWith({
      email: base.email, email_type: base.emailType, clicked_at: base.em, last_click_url: "https://example.invalid/destino",
    });
  });
});
