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

const AGORA = "2026-08-18T10:00:00-03:00";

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

describe("intervalo da campanha", () => {
  function cenario(campanhas: CampanhaDeMarketing[], historico: string[]) {
    const { deps, estado } = criarAdaptersMemoria();
    estado.logDeEnvio = historico.map((emailType) => ({
      email: "antigo@empresa.com.br",
      emailType,
      sentAt: "2026-01-01T10:00:00-03:00",
    }));
    const mensagens: string[] = [];
    deps.log = (m) => mensagens.push(m);
    const runner = criarRunnerMailMkt({
      lerCampanhasAtivas: async () => campanhas,
      lerConteudo: async () => conteudo,
      tracking: trackingOk,
      siteUrl: "https://exemplo.com.br",
      montarUrlDescadastro: (email: string) => `https://exemplo.com.br/unsubscribe?token=${email}`,
    });
    async function rodar(agoraIso: string, hora: string, dia: number, limite = Infinity) {
      deps.relogio = { agoraIso: () => agoraIso, horaLocalHH: () => hora, diaDaSemanaLocal: () => dia };
      let usados = 0;
      const throttle = carregarEstadoThrottle([], CONFIG_PADRAO.throttle, agoraIso);
      const r = await runner(deps, {
        ...ctx(throttle),
        fusivel: { esgotado: () => usados >= limite, consumir: () => ++usados <= limite },
      });
      return r.enviados;
    }
    return { deps, estado, mensagens, rodar };
  }

  it.each([
    ["7 dias", 7, "2026-08-11", "2026-08-12"],
    ["14 dias", 14, "2026-08-04", "2026-08-05"],
    ["30 dias", 30, "2026-07-19", "2026-07-20"],
  ])("%s: roda no prazo e não roda um dia antes", async (_nome, intervalDays, noPrazo, cedo) => {
    const c = campanhaAtiva({ intervalDays });
    expect(await cenario([c], [`mail_mkt_marketing-4-0_${noPrazo}`]).rodar(AGORA, "10", 2)).toBe(3);
    expect(await cenario([c], [`mail_mkt_marketing-4-0_${cedo}`]).rodar(AGORA, "10", 2)).toBe(0);
  });

  it("segunda e quarta com intervalo 7 sai uma vez por semana", async () => {
    const c = cenario([campanhaAtiva({ cadence: "weekly", weekdays: [1, 3], intervalDays: 7 })], []);
    expect(await c.rodar("2026-08-17T10:00:00-03:00", "10", 1)).toBe(3);
    expect(await c.rodar("2026-08-19T10:00:00-03:00", "10", 3)).toBe(0);
    expect(await c.rodar("2026-08-24T10:00:00-03:00", "10", 1)).toBe(3);
    expect(await c.rodar("2026-08-26T10:00:00-03:00", "10", 3)).toBe(0);
  });

  it("dia da semana continua valendo depois de cumprido o intervalo", async () => {
    const c = cenario([campanhaAtiva({ weekdays: [1], intervalDays: 7 })], ["mail_mkt_marketing-4-0_2026-08-01"]);
    expect(await c.rodar(AGORA, "10", 2)).toBe(0);
  });

  it("conta o dia de São Paulo, não o dia UTC", async () => {
    const c = campanhaAtiva({ intervalDays: 7, sendHour: "22:00" });
    const noite = "2026-08-19T01:30:00Z";
    expect(await cenario([c], ["mail_mkt_marketing-4-0_2026-08-11"]).rodar(noite, "22", 2)).toBe(3);
    expect(await cenario([c], ["mail_mkt_marketing-4-0_2026-08-12"]).rodar(noite, "22", 2)).toBe(0);
  });

  it("rodada parcial continua no mesmo dia e bloqueia só os dias seguintes", async () => {
    const c = cenario([campanhaAtiva({ intervalDays: 7 })], ["mail_mkt_marketing-4-0_2026-08-11"]);
    expect(await c.rodar(AGORA, "10", 2, 1)).toBe(1);
    expect(await c.rodar("2026-08-18T10:30:00-03:00", "10", 2)).toBe(2);
    expect(await c.rodar("2026-08-19T10:00:00-03:00", "10", 3)).toBe(0);
  });

  it("falha na leitura: só a campanha com intervalo para, e o erro é registrado", async () => {
    const c = cenario(
      [campanhaAtiva({ intervalDays: 7 }), campanhaAtiva({ id: "c2", slug: "diaria", intervalDays: 1 })],
      [],
    );
    c.deps.repo.lerUltimaOcorrencia = async () => {
      throw new Error("banco fora");
    };
    expect(await c.rodar(AGORA, "10", 2)).toBe(3);
    expect(c.estado.logDeEnvio.every((l) => l.emailType.startsWith("mail_mkt_diaria_"))).toBe(true);
    expect(c.mensagens.filter((m) => m.includes("leitura do último envio falhou"))).toHaveLength(1);
  });

  it("duas campanhas juntas: o envio de uma não conta para a outra", async () => {
    const c = cenario(
      [campanhaAtiva({ slug: "oferta", intervalDays: 7 }), campanhaAtiva({ id: "c2", slug: "oferta-2", intervalDays: 7 })],
      ["mail_mkt_oferta-2_2026-08-17", "mail_mkt_oferta_extra_2026-08-17", "mail_mkt_oferta_2026-08-10"],
    );
    expect(await c.rodar(AGORA, "10", 2)).toBe(3);
    const novos = c.estado.logDeEnvio.slice(3).map((l) => l.emailType);
    expect([...new Set(novos)]).toEqual(["mail_mkt_oferta_2026-08-18"]);
  });

  it.each([
    ["1", 1],
    ["ausente", undefined as unknown as number],
  ])("intervalo %s: roda todo dia e nem consulta o último envio", async (_nome, intervalDays) => {
    const c = cenario([campanhaAtiva({ intervalDays })], ["mail_mkt_marketing-4-0_2026-08-17"]);
    const leitura = vi.fn(async () => null);
    c.deps.repo.lerUltimaOcorrencia = leitura;
    expect(await c.rodar(AGORA, "10", 2)).toBe(3);
    expect(leitura).toHaveBeenCalledTimes(0);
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
