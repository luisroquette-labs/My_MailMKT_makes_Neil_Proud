import { describe, it, expect } from "vitest";
import { criarAdaptersMemoria } from "./index";

describe("adapters memoria", () => {
  it("lerLeads é paginado e preserva ordem do seed", async () => {
    const { deps } = criarAdaptersMemoria();
    const p1 = await deps.repo.lerLeads({ offset: 0, limite: 2 });
    expect(p1.itens.length).toBe(2);
    expect(p1.temMais).toBe(true);
    const p2 = await deps.repo.lerLeads({ offset: 2, limite: 2 });
    expect(p2.temMais).toBe(false);
    const ids = [...p1.itens, ...p2.itens].map((l) => l.id);
    expect(ids).toEqual(["lead-1", "lead-2", "lead-3"]);
  });

  it("fila reservar/concluir/liberar", async () => {
    const { deps, estado } = criarAdaptersMemoria();
    const email = {
      to: "a@x.com", subject: "s", html: "<p>x</p>", emailType: "mail_mkt", idempotencyKey: "k1",
    };
    const ok = await deps.fila.reservar(email);
    expect(ok).toBe(true);
    expect(await deps.fila.reservar(email)).toBe(false);
    expect(estado.fila.reservadas).toEqual(["k1"]);
    await deps.fila.concluir("k1");
    expect(estado.fila.concluidas).toEqual(["k1"]);
    expect(await deps.fila.listarPendentes()).toEqual([]);

    expect(await deps.fila.reservar({ ...email, idempotencyKey: "k2" })).toBe(true);
    await deps.fila.liberar("k2");
    expect(estado.fila.liberadas).toEqual(["k2"]);
    expect(estado.fila.concluidas).toEqual(["k1"]);
    expect((await deps.fila.listarPendentes()).map((item) => item.idempotencyKey)).toEqual(["k2"]);
  });

  it("enviador registra em enviados[]", async () => {
    const { deps, estado } = criarAdaptersMemoria();
    const r = await deps.enviador.enviar({
      to: "a@x.com", subject: "s", html: "<p>x</p>", emailType: "mail_mkt", idempotencyKey: "k3",
    });
    expect(r).toBe("entregue");
    expect(estado.enviados).toEqual(["k3"]);
  });

  it("relógio fixo devolve hora local America/Sao_Paulo e nunca lança", () => {
    const { deps } = criarAdaptersMemoria();
    expect(deps.relogio.agoraIso()).toBe("2026-08-18T10:00:00-03:00");
    expect(deps.relogio.horaLocalHH()).toBe("10");
    expect(deps.relogio.diaDaSemanaLocal()).toBe(2);
  });
});
