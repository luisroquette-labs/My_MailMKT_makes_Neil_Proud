import { describe, it, expect, vi } from "vitest";
import { criarIntegracaoDeTracking } from "./contrato";

const pedido = {
  campanhaSlug: "oferta",
  campanhaNome: "Oferta",
  destino: "https://exemplo.com.br/oferta",
};

describe("criarIntegracaoDeTracking", () => {
  it("oferece só a criação de links, sem prometer registro de eventos", () => {
    const tracking = criarIntegracaoDeTracking(
      { siteUrl: "https://exemplo.com.br", salvarLink: async () => ({ ok: true }), atualizarLink: async () => {} },
      vi.fn(),
    );
    expect(Object.keys(tracking)).toEqual(["obterOuCriarLink"]);
  });

  it("falha ao salvar o link devolve o destino original e registra no log", async () => {
    const log = vi.fn();
    const tracking = criarIntegracaoDeTracking(
      {
        siteUrl: "https://exemplo.com.br",
        salvarLink: async () => {
          throw new Error("banco fora");
        },
        atualizarLink: async () => {},
      },
      log,
    );
    expect(await tracking.obterOuCriarLink(pedido)).toBe(pedido.destino);
    expect(log).toHaveBeenCalledTimes(1);
  });
});
