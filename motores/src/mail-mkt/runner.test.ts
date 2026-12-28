import { describe, it, expect, vi } from "vitest";
import { criarRunnerMailMkt, type ConteudoDeEmail } from "./runner";
import { criarAdaptersMemoria } from "@mymailmkt/adapters";
import {
  carregarEstadoThrottle,
  CONFIG_PADRAO,
  type DependenciasDoNucleo,
  type EstadoThrottle,
} from "@mymailmkt/nucleo";
import type { CampanhaDeMarketing } from "./cadencia";
import type { IntegracaoDeTracking } from "@mymailmkt/integracoes";
import { criarIntegracaoDeTracking } from "@mymailmkt/integracoes";

const AGORA = "2026-08-18T10:00:00-03:00";

describe("regressões de leitura e preparação por campanha", () => {
  function preparar(campanhas: CampanhaDeMarketing[]) {
    const salvarLink = vi.fn(async () => ({ ok: true as const }));
    const atualizarLink = vi.fn(async () => {});
    const lerConteudo = vi.fn(async () => ({
      ...conteudo,
      corpo: '<p>Leia <a href="https://example.invalid/artigo">o artigo</a>.</p>',
    }));
    const runner = criarRunnerMailMkt({
      lerCampanhasAtivas: async () => campanhas,
      lerConteudo,
      tracking: criarIntegracaoDeTracking({ siteUrl: "https://example.invalid", salvarLink, atualizarLink }, () => {}),
      siteUrl: "https://example.invalid",
      montarUrlDescadastro: () => "https://example.invalid/sair",
    });
    return { runner, lerConteudo, salvarLink, atualizarLink };
  }

  it("zero candidatos não lê conteúdo nem grava links", async () => {
    const { deps, estado } = criarAdaptersMemoria();
    const { runner, lerConteudo, salvarLink, atualizarLink } = preparar([
      campanhaAtiva({ audienceFilter: { segmentos: ["ausente"] } }),
    ]);
    const r = await runner(deps, ctx(carregarEstadoThrottle([], CONFIG_PADRAO.throttle, AGORA)));
    expect(r.candidatos).toBe(0);
    expect(lerConteudo).not.toHaveBeenCalled();
    expect(salvarLink).not.toHaveBeenCalled();
    expect(atualizarLink).not.toHaveBeenCalled();
    expect(estado.enviados).toEqual([]);
  });

  it.each([null, { segmentos: ["empresa"] }])("reutiliza público repetido %j somente dentro da rodada", async (filtro) => {
    const { deps, estado } = criarAdaptersMemoria();
    estado.leads = estado.leads.map((lead) => ({ ...lead, segment: "empresa" }));
    const lerLeads = vi.spyOn(deps.repo, "lerLeads");
    const { runner } = preparar([
      campanhaAtiva({ audienceFilter: filtro }),
      campanhaAtiva({ id: "c2", slug: "segunda", audienceFilter: filtro, throttleExempt: true }),
    ]);
    const contexto = { ...ctx(carregarEstadoThrottle([], CONFIG_PADRAO.throttle, AGORA)), dry: true };
    const r = await runner(deps, contexto);
    expect(r.candidatos).toBe(estado.leads.length * 2);
    expect(lerLeads).toHaveBeenCalledTimes(1);
    estado.leads = [];
    const seguinte = await runner(deps, contexto);
    expect(seguinte.candidatos).toBe(0);
    expect(lerLeads).toHaveBeenCalledTimes(2);
  });

  it.each(["suprimido", "limite_por_dia", "intervalo_minimo", "misto"])("todos bloqueados por %s não preparam conteúdo nem links", async (motivo) => {
    const { deps, estado } = criarAdaptersMemoria();
    const emails = estado.leads.map((lead) => lead.email.trim().toLowerCase());
    if (motivo === "suprimido" || motivo === "misto") {
      estado.supressoes = new Set(motivo === "misto" ? emails.slice(0, 1) : emails);
      estado.leads = estado.leads.map((lead) => ({ ...lead, email: ` ${lead.email.toUpperCase()} ` }));
    }
    const throttle = carregarEstadoThrottle(emails.map((email) => ({ email, emailType: "anterior", sentAt: AGORA })), CONFIG_PADRAO.throttle, AGORA);
    const contexto = ctx(throttle);
    contexto.config = {
      ...CONFIG_PADRAO,
      throttle: { ...CONFIG_PADRAO.throttle, maxPorLeadPorDia: motivo === "intervalo_minimo" ? 2 : 1 },
    };
    const { runner, lerConteudo, salvarLink, atualizarLink } = preparar([
      campanhaAtiva({ throttleExempt: motivo === "suprimido" }),
    ]);
    const r = await runner(deps, contexto);
    expect(r.candidatos).toBe(emails.length);
    expect(r.pulados).toEqual(emails.map((email, i) => ({
      email,
      motivo: motivo === "suprimido" || (motivo === "misto" && i === 0)
        ? "suprimido" : `throttle:${motivo === "intervalo_minimo" ? motivo : "limite_por_dia"}`,
    })));
    expect(r.enviados).toBe(0);
    expect(estado.enviados).toEqual([]);
    expect(estado.logDeEnvio).toEqual([]);
    expect(lerConteudo).not.toHaveBeenCalled();
    expect(salvarLink).not.toHaveBeenCalled();
    expect(atualizarLink).not.toHaveBeenCalled();
  });

  it("throttle atualizado pela primeira campanha impede preparar a segunda", async () => {
    const { deps, estado } = criarAdaptersMemoria();
    const { runner, lerConteudo, salvarLink, atualizarLink } = preparar([
      campanhaAtiva(), campanhaAtiva({ id: "c2", slug: "segunda" }),
    ]);
    const r = await runner(deps, ctx(carregarEstadoThrottle([], CONFIG_PADRAO.throttle, AGORA)));
    expect(r.candidatos).toBe(estado.leads.length * 2);
    expect(r.enviados).toBe(estado.leads.length);
    expect(r.pulados).toHaveLength(estado.leads.length);
    expect(r.pulados.every((p) => p.motivo.startsWith("throttle:"))).toBe(true);
    expect(lerConteudo).toHaveBeenCalledTimes(1);
    expect(salvarLink).toHaveBeenCalledTimes(2);
    expect(atualizarLink).not.toHaveBeenCalled();
  });

  it("falha ao ler os leads pula só aquela campanha", async () => {
    const { deps, estado } = criarAdaptersMemoria();
    estado.leads = estado.leads.map((lead) => ({ ...lead, segment: "empresa" }));
    const lerOriginal = deps.repo.lerLeads;
    vi.spyOn(deps.repo, "lerLeads").mockImplementation(async (opcoes) => {
      if (opcoes.filtro?.segmentos?.includes("falha")) throw new Error("texto da resposta");
      return lerOriginal(opcoes);
    });
    const { runner } = preparar([
      campanhaAtiva({ throttleExempt: true }),
      campanhaAtiva({ id: "c2", slug: "segunda", audienceFilter: { segmentos: ["falha"] } }),
      campanhaAtiva({ id: "c3", slug: "terceira", audienceFilter: { segmentos: ["empresa"] }, throttleExempt: true }),
    ]);
    const r = await runner(deps, ctx(carregarEstadoThrottle([], CONFIG_PADRAO.throttle, AGORA)));
    expect(r.enviados).toBe(estado.leads.length * 2);
    expect(r.falhas).toEqual([{ email: "segunda", erro: "leitura de leads falhou" }]);
  });

  it("falha ao ler os descadastros para a rodada sem enviar", async () => {
    const { deps, estado } = criarAdaptersMemoria();
    vi.spyOn(deps.repo, "lerSupressoes").mockRejectedValue(new Error("falha"));
    const { runner } = preparar([campanhaAtiva()]);
    await expect(runner(deps, ctx(carregarEstadoThrottle([], CONFIG_PADRAO.throttle, AGORA)))).rejects.toThrow("falha");
    expect(estado.enviados).toEqual([]);
  });

  it("fusível já esgotado não lê conteúdo nem grava links", async () => {
    const { deps } = criarAdaptersMemoria();
    const { runner, lerConteudo, salvarLink } = preparar([campanhaAtiva()]);
    await runner(deps, {
      ...ctx(carregarEstadoThrottle([], CONFIG_PADRAO.throttle, AGORA)),
      fusivel: { esgotado: () => true, consumir: () => false },
    });
    expect(lerConteudo).not.toHaveBeenCalled();
    expect(salvarLink).not.toHaveBeenCalled();
  });

  it("fusível consumido pela primeira campanha impede preparar a segunda", async () => {
    const { deps, estado } = criarAdaptersMemoria();
    const { runner, lerConteudo, salvarLink } = preparar([
      campanhaAtiva(), campanhaAtiva({ id: "c2", slug: "segunda" }),
    ]);
    let restante = 1;
    const r = await runner(deps, {
      ...ctx(carregarEstadoThrottle([], CONFIG_PADRAO.throttle, AGORA)),
      fusivel: { esgotado: () => restante === 0, consumir: () => restante-- > 0 },
    });
    expect(r.enviados).toBe(1);
    expect(estado.enviados).toHaveLength(1);
    expect(lerConteudo).toHaveBeenCalledTimes(1);
    expect(salvarLink).toHaveBeenCalledTimes(2);
  });

  it("preserva públicos distintos, sobrepostos e sem filtro em todas as páginas", async () => {
    const { deps, estado } = criarAdaptersMemoria();
    const modelo = estado.leads[0]!;
    estado.leads = Array.from({ length: 1001 }, (_, i) => ({
      ...modelo, id: `teste-${i}`, email: [`teste-${i}`, "example.invalid"].join("@"),
    }));
    estado.leads.push({ ...modelo, id: "outro", email: ["outro", "example.invalid"].join("@"), segment: "outro" });
    const lerLeads = vi.spyOn(deps.repo, "lerLeads");
    const filtro = { segmentos: ["empresa"], fontes: ["lp-kit"], idadeMinimaDias: 2 };
    const { runner } = preparar([
      campanhaAtiva({ audienceFilter: filtro }),
      campanhaAtiva({ id: "c2", slug: "segunda", audienceFilter: { segmentos: ["outro"] } }),
      campanhaAtiva({ id: "c3", slug: "terceira", throttleExempt: true }),
    ]);
    const r = await runner(deps, ctx(carregarEstadoThrottle([], CONFIG_PADRAO.throttle, AGORA)));
    expect(r.enviados).toBe(2004);
    expect(estado.enviados).toHaveLength(2004);
    expect(lerLeads.mock.calls.map(([opcoes]) => opcoes)).toEqual([
      { offset: 0, limite: 1000, filtro: { segmentos: ["empresa"], fontes: ["lp-kit"], criadoAte: "2026-08-16T13:00:00.000Z" } },
      { offset: 1000, limite: 1000, filtro: { segmentos: ["empresa"], fontes: ["lp-kit"], criadoAte: "2026-08-16T13:00:00.000Z" } },
      { offset: 0, limite: 1000, filtro: { segmentos: ["outro"] } },
      { offset: 0, limite: 1000, filtro: undefined },
      { offset: 1000, limite: 1000, filtro: undefined },
    ]);
  });
});

function campanhaAtiva(parcial: Partial<CampanhaDeMarketing> = {}): CampanhaDeMarketing {
  return {
    id: "c1",
    slug: "marketing-4-0",
    name: "Marketing 4.0",
    offerName: "Workshop",
    offerUrl: "https://exemplo.com.br/workshop",
    objective: "Vender",
    audience: "Todos",
    status: "active",
    cadence: "daily",
    weekdays: [0, 1, 2, 3, 4, 5, 6],
    timezone: "America/Sao_Paulo",
    startDate: "2026-08-01",
    endDate: null,
    nextSendOn: null,
    sendIndex: 0,
    sentOccurrences: 0,
    lastSentOn: null,
    pausedAt: null,
    throttleExempt: false,
    intervalDays: 1,
    sendHour: "10:30",
    audienceFilter: null,
    ...parcial,
  };
}

const conteudo: ConteudoDeEmail = {
  subject: "Oferta {{lead.nome}}",
  corpo: "Corpo com {{lead.nome}}.",
  ctaUrl: "https://exemplo.com.br/workshop",
};

const trackingOk: IntegracaoDeTracking = {
  obterOuCriarLink: vi.fn(async (opts: { campanhaSlug: string }) =>
    `https://t.exemplo.com/${opts.campanhaSlug}`),
  registrarAbertura: vi.fn(async () => {}),
  registrarClique: vi.fn(async () => {}),
};

function ctx(throttle: EstadoThrottle) {
  return {
    config: CONFIG_PADRAO,
    throttle,
    horarioAlvo: "10",
    fusivel: { esgotado: () => false, consumir: () => true },
    dry: false,
  };
}

describe("runner mail mkt", () => {
  it("e2e feliz: 3 leads do seed, 3 enviados, 1 tracking por ocorrência", async () => {
    const { deps, estado } = criarAdaptersMemoria();
    const runner = criarRunnerMailMkt({
      lerCampanhasAtivas: async () => [campanhaAtiva()],
      lerConteudo: async () => conteudo,
      tracking: trackingOk,
      siteUrl: "https://exemplo.com.br",
      montarUrlDescadastro: (email: string) => `https://exemplo.com.br/unsubscribe?token=${email}`,
    });
    const throttle = carregarEstadoThrottle([], CONFIG_PADRAO.throttle, AGORA);
    const r = await runner(deps, ctx(throttle));

    expect(r.motor).toBe("mail_mkt");
    expect(r.enviados).toBe(3);
    expect(estado.logDeEnvio).toHaveLength(3);
    expect(estado.enviados).toHaveLength(3);
    expect(trackingOk.obterOuCriarLink).toHaveBeenCalledTimes(1);
  });

  it("throttle compartilhado: lead que já recebeu hoje é pulado com throttle:*", async () => {
    const { deps, estado } = criarAdaptersMemoria();
    estado.logDeEnvio = [
      { email: "ana@empresa.com.br", emailType: "mail_mkt_marketing-4-0_2026-08-18", sentAt: "2026-08-18T09:00:00-03:00" },
    ];
    const runner = criarRunnerMailMkt({
      lerCampanhasAtivas: async () => [campanhaAtiva()],
      lerConteudo: async () => conteudo,
      tracking: trackingOk,
      siteUrl: "https://exemplo.com.br",
      montarUrlDescadastro: (email: string) => `https://exemplo.com.br/unsubscribe?token=${email}`,
    });
    const throttle = carregarEstadoThrottle(estado.logDeEnvio, CONFIG_PADRAO.throttle, AGORA);
    const r = await runner(deps, ctx(throttle));

    expect(r.enviados).toBe(2);
    const ana = r.pulados.find((p) => p.email === "ana@empresa.com.br");
    expect(ana?.motivo).toMatch(/^throttle:/);
  });

  it("throttleExempt pula o throttle", async () => {
    const { deps, estado } = criarAdaptersMemoria();
    estado.logDeEnvio = [
      { email: "ana@empresa.com.br", emailType: "x", sentAt: "2026-08-18T09:00:00-03:00" },
    ];
    const runner = criarRunnerMailMkt({
      lerCampanhasAtivas: async () => [campanhaAtiva({ throttleExempt: true })],
      lerConteudo: async () => conteudo,
      tracking: trackingOk,
      siteUrl: "https://exemplo.com.br",
      montarUrlDescadastro: (email: string) => `https://exemplo.com.br/unsubscribe?token=${email}`,
    });
    const throttle = carregarEstadoThrottle(estado.logDeEnvio, CONFIG_PADRAO.throttle, AGORA);
    const r = await runner(deps, ctx(throttle));
    expect(r.enviados).toBe(3);
  });

  it("falha do tracking degrada pra URL crua e o envio segue", async () => {
    const { deps } = criarAdaptersMemoria();
    const trackingRuim: IntegracaoDeTracking = {
      obterOuCriarLink: vi.fn(async () => {
        throw new Error("db down");
      }),
      registrarAbertura: vi.fn(async () => {}),
      registrarClique: vi.fn(async () => {}),
    };
    const runner = criarRunnerMailMkt({
      lerCampanhasAtivas: async () => [campanhaAtiva()],
      lerConteudo: async () => conteudo,
      tracking: trackingRuim,
      siteUrl: "https://exemplo.com.br",
      montarUrlDescadastro: (email: string) => `https://exemplo.com.br/unsubscribe?token=${email}`,
    });
    const throttle = carregarEstadoThrottle([], CONFIG_PADRAO.throttle, AGORA);
    const r = await runner(deps, ctx(throttle));
    expect(r.enviados).toBe(3);
  });

  it("reserva duplicada é pulada com reserva_conflito (throttle_exempt + mesma ocorrência)", async () => {
    const { deps, estado } = criarAdaptersMemoria();
    const runner = criarRunnerMailMkt({
      lerCampanhasAtivas: async () => [campanhaAtiva({ throttleExempt: true })],
      lerConteudo: async () => conteudo,
      tracking: trackingOk,
      siteUrl: "https://exemplo.com.br",
      montarUrlDescadastro: (email: string) => `https://exemplo.com.br/unsubscribe?token=${email}`,
    });
    const throttle = carregarEstadoThrottle([], CONFIG_PADRAO.throttle, AGORA);
    await runner(deps, ctx(throttle));
    const r2 = await runner(deps, ctx(throttle));
    expect(r2.enviados).toBe(0);
    expect(r2.pulados).toHaveLength(3);
    expect(r2.pulados.every((p) => p.motivo === "reserva_conflito")).toBe(true);
  });

  it("falha definitiva do enviador conta em falhas e libera a fila", async () => {
    const { deps, estado } = criarAdaptersMemoria();
    const original = deps.enviador.enviar;
    deps.enviador.enviar = async () => "falhaDefinitiva";
    const runner = criarRunnerMailMkt({
      lerCampanhasAtivas: async () => [campanhaAtiva()],
      lerConteudo: async () => conteudo,
      tracking: trackingOk,
      siteUrl: "https://exemplo.com.br",
      montarUrlDescadastro: (email: string) => `https://exemplo.com.br/unsubscribe?token=${email}`,
    });
    const throttle = carregarEstadoThrottle([], CONFIG_PADRAO.throttle, AGORA);
    const r = await runner(deps, ctx(throttle));
    expect(r.falhas).toHaveLength(3);
    expect(estado.fila.liberadas).toHaveLength(3);
    expect(estado.fila.concluidas).toHaveLength(0);
    deps.enviador.enviar = original;
  });

  it("resultado ambíguo preserva reserva (fail-closed)", async () => {
    const { deps, estado } = criarAdaptersMemoria();
    const original = deps.enviador.enviar;
    deps.enviador.enviar = async () => "ambiguo";
    const runner = criarRunnerMailMkt({
      lerCampanhasAtivas: async () => [campanhaAtiva()],
      lerConteudo: async () => conteudo,
      tracking: trackingOk,
      siteUrl: "https://exemplo.com.br",
      montarUrlDescadastro: (email: string) => `https://exemplo.com.br/unsubscribe?token=${email}`,
    });
    const throttle = carregarEstadoThrottle([], CONFIG_PADRAO.throttle, AGORA);
    await runner(deps, ctx(throttle));
    expect(estado.fila.concluidas).toHaveLength(0);
    expect(estado.fila.liberadas).toHaveLength(0);
    expect(estado.fila.reservadas).toHaveLength(3);
    deps.enviador.enviar = original;
  });

  it("sucessos conta SÓ entregas reais — tentativa falha não conta como enviado", async () => {
    const { deps, estado } = criarAdaptersMemoria();
    const original = deps.enviador.enviar;
    deps.enviador.enviar = async (e) => (e.to === "ana@empresa.com.br" ? "entregue" : "falhaDefinitiva");
    const runner = criarRunnerMailMkt({
      lerCampanhasAtivas: async () => [campanhaAtiva()],
      lerConteudo: async () => conteudo,
      tracking: trackingOk,
      siteUrl: "https://exemplo.com.br",
      montarUrlDescadastro: (email: string) => `https://exemplo.com.br/unsubscribe?token=${email}`,
    });
    const throttle = carregarEstadoThrottle([], CONFIG_PADRAO.throttle, AGORA);
    const r = await runner(deps, ctx(throttle));
    expect(r.enviados).toBe(1);
    expect(r.falhas).toHaveLength(2);
    deps.enviador.enviar = original;
  });
});

describe("REGRESSÃO review T20", () => {
  const base = {
    lerCampanhasAtivas: async () => [campanhaAtiva()],
    lerConteudo: async () => conteudo,
    tracking: trackingOk,
    siteUrl: "https://exemplo.com.br",
    montarUrlDescadastro: (email: string) => `https://exemplo.com.br/unsubscribe?token=${email}`,
  };

  it("lead suprimido (opt-out) é pulado com motivo suprimido — LGPD", async () => {
    const { deps, estado } = criarAdaptersMemoria();
    estado.supressoes = new Set(["ana@empresa.com.br"]);
    const runner = criarRunnerMailMkt(base);
    const throttle = carregarEstadoThrottle([], CONFIG_PADRAO.throttle, AGORA);
    const r = await runner(deps, ctx(throttle));
    expect(r.enviados).toBe(2);
    expect(r.pulados.find((p) => p.email === "ana@empresa.com.br")?.motivo).toBe("suprimido");
  });

  it("dry conta candidatos e NUNCA envia", async () => {
    const { deps, estado } = criarAdaptersMemoria();
    const runner = criarRunnerMailMkt(base);
    const throttle = carregarEstadoThrottle([], CONFIG_PADRAO.throttle, AGORA);
    const r = await runner(deps, { ...ctx(throttle), dry: true });
    expect(r.enviados).toBe(0);
    expect(estado.enviados).toHaveLength(0);
    expect(r.pulados[0]?.motivo).toBe("dry:3_candidatos");
  });

  it("links do corpo passam pelo tracking e o descadastro leva token real", async () => {
    const { deps } = criarAdaptersMemoria();
    const conteudoComLinks: ConteudoDeEmail = {
      subject: "S",
      corpo: '<p>Leia <a href="https://exemplo.com.br/artigo-a">aqui</a> e <a href="https://exemplo.com.br/artigo-b">aqui</a>.</p>',
      ctaUrl: "https://exemplo.com.br/workshop",
    };
    const enviador = { enviar: vi.fn(async (e: { html: string }) => { htmls.push(e.html); return "entregue" as const; }) };
    const htmls: string[] = [];
    const runner = criarRunnerMailMkt({ ...base, lerConteudo: async () => conteudoComLinks });
    deps.enviador.enviar = enviador.enviar as never;
    const throttle = carregarEstadoThrottle([], CONFIG_PADRAO.throttle, AGORA);
    await runner(deps, ctx(throttle));
    const html = htmls[0]!;
    expect(html).toContain("https://exemplo.com.br/unsubscribe?token=ana@empresa.com.br");
    const chamadas = (trackingOk.obterOuCriarLink as ReturnType<typeof vi.fn>).mock.calls;
    const urlsPedidas = chamadas.map((c) => (c[0] as { destino: string }).destino);
    expect(urlsPedidas).toContain("https://exemplo.com.br/artigo-a");
    expect(urlsPedidas).toContain("https://exemplo.com.br/artigo-b");
    const trackadasNoHtml = new Set(
      [...html.matchAll(/https:\/\/t\.exemplo\.com\/([^"\s]+)/g)].map((m) => m[0]),
    );
    expect(trackadasNoHtml.size).toBeGreaterThanOrEqual(2);
  });

  it("blackout e dia proibido zeram a rodada no dispatcher", async () => {
    const { rodarDispatcher } = await import("@mymailmkt/nucleo");
    const depsFake = {
      repo: {
        lerLeads: async () => ({ itens: [], temMais: false, offset: 0 }),
        lerSupressoes: async () => new Set<string>(),
        lerLogDeEnvio: async () => [],
        reservarNoLog: async () => "ok" as const,
      },
      fila: {
        reservar: async () => true,
        reivindicar: async () => null,
        concluir: async () => {},
        liberar: async () => {},
        listarPendentes: async () => [],
        removerOrfas: async () => 0,
      },
      enviador: { enviar: vi.fn() },
      eventos: { registrar: vi.fn() },
      relogio: { agoraIso: () => AGORA, horaLocalHH: () => "23", diaDaSemanaLocal: () => 2 },
      log: () => {},
    };
    const espiao = vi.fn(async () => ({ motor: "mail_mkt" as const, candidatos: 0, enviados: 0, pulados: [], falhas: [] }));
    const motores = { mail_mkt: espiao } as never;
    const configComBlackout = { ...CONFIG_PADRAO, janelas: { ...CONFIG_PADRAO.janelas, blackout: [{ inicio: "22:00", fim: "06:00" }] } };
    const r = await rodarDispatcher(depsFake as never, configComBlackout, motores);
    expect(r.resultados).toEqual([]);
    expect(espiao).not.toHaveBeenCalled();

    const configDiaProibido = { ...CONFIG_PADRAO, janelas: { ...CONFIG_PADRAO.janelas, diasPermitidos: [1] } };
    const r2 = await rodarDispatcher(depsFake as never, configDiaProibido, motores);
    expect(r2.resultados).toEqual([]);
    expect(espiao).not.toHaveBeenCalled();
  });
});

  it("dry do dispatcher NÃO toca retomada nem limpeza de órfãos", async () => {
    const { rodarDispatcher } = await import("@mymailmkt/nucleo");
    const chamadas: string[] = [];
    const depsFake = {
      repo: {
        lerLeads: async () => ({ itens: [], temMais: false, offset: 0 }),
        lerSupressoes: async () => new Set<string>(),
        lerLogDeEnvio: async () => [],
        reservarNoLog: async () => "ok" as const,
      },
      fila: {
        reservar: async () => true,
        reivindicar: async () => null,
        concluir: async () => {},
        liberar: async () => {},
        listarPendentes: async () => { chamadas.push("listarPendentes"); return []; },
        removerOrfas: async () => { chamadas.push("removerOrfas"); return 0; },
        descartar: async () => {},
      },
      enviador: { enviar: vi.fn() },
      eventos: { registrar: vi.fn() },
      relogio: { agoraIso: () => AGORA, horaLocalHH: () => "10", diaDaSemanaLocal: () => 2 },
      log: () => {},
    };
    const motores = { mail_mkt: vi.fn(async () => ({ motor: "mail_mkt" as const, candidatos: 0, enviados: 0, pulados: [], falhas: [] })) } as never;
    await rodarDispatcher(depsFake as never, CONFIG_PADRAO, motores, { dry: true });
    expect(chamadas).toEqual([]);
  });

describe("REGRESSÃO lapidação L1", () => {
  const base = {
    lerCampanhasAtivas: async () => [campanhaAtiva()],
    lerConteudo: async () => conteudo,
    tracking: trackingOk,
    siteUrl: "https://exemplo.com.br",
    montarUrlDescadastro: (email: string) => `https://exemplo.com.br/unsubscribe?token=${email}`,
  };

  it("nome de lead com HTML é escapado no e-mail", async () => {
    const { deps } = criarAdaptersMemoria();
    deps.repo.lerLeads = async () => ({
      itens: [
        {
          id: "x1",
          email: "x@x.com",
          name: '<script>alert(1)</script>',
          createdAt: "2026-08-10T00:00:00-03:00",
        },
      ],
      temMais: false,
      offset: 0,
    });
    const htmls: string[] = [];
    deps.enviador.enviar = async (e) => {
      htmls.push(e.html);
      return "entregue";
    };
    const runner = criarRunnerMailMkt(base);
    const throttle = carregarEstadoThrottle([], CONFIG_PADRAO.throttle, AGORA);
    await runner(deps, ctx(throttle));
    expect(htmls.join("")).not.toContain("<script>alert(1)</script>");
    expect(htmls.join("")).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("copy reprovada no piso nunca sai — campanha pulada no envio", async () => {
    const { deps, estado } = criarAdaptersMemoria();
    const runner = criarRunnerMailMkt({
      ...base,
      lerConteudo: async () => ({
        subject: "Ok",
        corpo: "Resultado garantido para você.",
        ctaUrl: "https://exemplo.com.br/workshop",
      }),
    });
    const throttle = carregarEstadoThrottle([], CONFIG_PADRAO.throttle, AGORA);
    const r = await runner(deps, ctx(throttle));
    expect(r.enviados).toBe(0);
    expect(estado.enviados).toHaveLength(0);
  });

  it("token {{lead.firstName}} é substituído (padrão do validator/seed)", async () => {
    const { deps } = criarAdaptersMemoria();
    const subjects: string[] = [];
    deps.enviador.enviar = async (e) => {
      subjects.push(e.subject);
      return "entregue";
    };
    const runner = criarRunnerMailMkt({
      ...base,
      lerConteudo: async () => ({
        subject: "Olá {{lead.firstName}}!",
        corpo: "Corpo.",
        ctaUrl: "https://exemplo.com.br/workshop",
      }),
    });
    const throttle = carregarEstadoThrottle([], CONFIG_PADRAO.throttle, AGORA);
    await runner(deps, ctx(throttle));
    expect(subjects.some((s) => s.startsWith("Olá Ana"))).toBe(true);
    expect(subjects.join("")).not.toContain("{{lead.firstName}}");
  });
});
