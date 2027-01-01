import { describe, it, expect, vi } from "vitest";
import { criarAdaptersMemoria } from "@mymailmkt/adapters";
import { CONFIG_PADRAO, rodarDispatcher, type LeadNurture, type RunnerDeMotor } from "@mymailmkt/nucleo";
import type { IntegracaoDeTracking } from "@mymailmkt/integracoes";
import type { CampanhaDeMarketing } from "./cadencia";
import { criarRunnerMailMkt } from "./runner";

const DIA_MS = 24 * 60 * 60 * 1000;
const INICIO = Date.parse("2026-08-03T13:30:00.000Z");
const FORA = "[alerta] fusível esgotado — candidatos ficaram de fora desta rodada";
const SEM_HISTORICO =
  "[alerta] histórico da campanha indisponível — envio segue na ordem padrão, sem rodízio";

const tracking: IntegracaoDeTracking = {
  obterOuCriarLink: async () => "https://t.exemplo.com/x",
  registrarAbertura: async () => {},
  registrarClique: async () => {},
};

const ocioso: RunnerDeMotor = async () => ({
  motor: "esteira", candidatos: 0, enviados: 0, pulados: [], falhas: [],
});

function campanha(parcial: Partial<CampanhaDeMarketing> = {}): CampanhaDeMarketing {
  return {
    id: "c1", slug: "a", name: "A", offerName: "A", offerUrl: "https://exemplo.com.br",
    objective: "x", audience: "x", status: "active", cadence: "daily",
    weekdays: [0, 1, 2, 3, 4, 5, 6], timezone: "America/Sao_Paulo",
    startDate: "2026-08-03", endDate: null, nextSendOn: null, sendIndex: 0,
    sentOccurrences: 0, lastSentOn: null, pausedAt: null, throttleExempt: false,
    intervalDays: 1, sendHour: "10:30", audienceFilter: null, ...parcial,
  };
}

function pessoa(n: number): LeadNurture {
  const id = String(n).padStart(5, "0");
  return {
    id, email: `p${id}@exemplo.com.br`, name: `Pessoa ${id}`, whatsapp: null, company: null,
    segment: "empresa", source: "lp",
    createdAt: new Date(Date.parse("2026-01-01T00:00:00.000Z") + n * 1000).toISOString(),
  } as LeadNurture;
}

function pessoas(total: number): LeadNurture[] {
  return Array.from({ length: total }, (_, i) => pessoa(i));
}

function cenario(leads: LeadNurture[], campanhas: CampanhaDeMarketing[] = [campanha()]) {
  const { deps, estado } = criarAdaptersMemoria({ leads });
  let agora = INICIO;
  const alertas: { mensagem: string; dados: unknown }[] = [];
  deps.relogio = {
    agoraIso: () => new Date(agora).toISOString(),
    horaLocalHH: () => "10",
    diaDaSemanaLocal: () => new Date(agora).getUTCDay(),
  };
  deps.log = (mensagem: string, dados?: unknown) => {
    if (mensagem.startsWith("[alerta]")) alertas.push({ mensagem, dados });
  };
  const runner = criarRunnerMailMkt({
    lerCampanhasAtivas: async () => campanhas,
    lerConteudo: async () => ({
      subject: "Oferta", corpo: "Corpo da oferta.", ctaUrl: "https://exemplo.com.br",
    }),
    tracking,
    siteUrl: "https://exemplo.com.br",
    montarUrlDescadastro: () => "https://exemplo.com.br/unsubscribe",
  });
  const rodar = async (dia: number, minutos = 0, fusivel = 100) => {
    agora = INICIO + dia * DIA_MS + minutos * 60 * 1000;
    const antes = estado.logDeEnvio.length;
    await rodarDispatcher(
      deps,
      { ...CONFIG_PADRAO, fusivel: { email: fusivel } },
      { mail_mkt: runner, esteira: ocioso, lancamento: ocioso, digest: ocioso, video_digest: ocioso },
      { motor: "mail_mkt" },
    );
    return estado.logDeEnvio.slice(antes).map((l) => l.email);
  };
  const vezes = (slug = "a") => {
    const conta = new Map(estado.leads.map((l) => [l.email, 0]));
    for (const l of estado.logDeEnvio) {
      if (l.emailType.startsWith(`mail_mkt_${slug}_2`)) conta.set(l.email, (conta.get(l.email) ?? 0) + 1);
    }
    return [...conta.values()];
  };
  return { deps, estado, alertas, rodar, vezes };
}

describe("rodízio da campanha maior que o fusível", () => {
  it("250 pessoas e fusível 100: em 10 dias, ninguém espera mais de 3 rodadas", async () => {
    const c = cenario(pessoas(250));
    const dias: string[][] = [];
    for (let dia = 0; dia < 10; dia += 1) dias.push(await c.rodar(dia));
    expect(dias.map((d) => d.length)).toEqual(Array(10).fill(100));
    for (let dia = 2; dia < 10; dia += 1) {
      expect(new Set(dias.slice(dia - 2, dia + 1).flat()).size).toBe(250);
    }
    expect(Math.min(...c.vezes())).toBe(3);
  });

  it("gente nova entrando todo dia não deixa ninguém para trás", async () => {
    const c = cenario(pessoas(250));
    for (let dia = 0; dia < 20; dia += 1) {
      for (let n = 0; n < 10; n += 1) c.estado.leads.unshift(pessoa(1000 + dia * 10 + n));
      await c.rodar(dia);
    }
    const antigas = c.estado.leads.filter((l) => Number(l.id) < 1190).map((l) => l.email);
    const recebidas = new Set(c.estado.logDeEnvio.map((l) => l.email));
    expect(antigas.filter((email) => !recebidas.has(email))).toEqual([]);
    expect(Math.min(...c.vezes().slice(-250))).toBeGreaterThan(3);
  });

  it("campanha semanal também reveza, com o histórico fora da janela de 24 horas", async () => {
    const c = cenario(pessoas(250), [campanha({ cadence: "weekly", weekdays: [1] })]);
    const semanas: string[][] = [];
    for (let semana = 0; semana < 6; semana += 1) semanas.push(await c.rodar(semana * 7));
    expect(new Set(semanas.slice(0, 3).flat()).size).toBe(250);
    expect(new Set(semanas.slice(3).flat()).size).toBe(250);
  });

  it("o alerta diz quantas pessoas ficaram de fora, sem contar descadastradas", async () => {
    const c = cenario(pessoas(250));
    c.estado.supressoes.add(pessoa(249).email);
    await c.rodar(0);
    expect(c.alertas).toEqual([{ mensagem: FORA, dados: { campanha: "a", deFora: 149 } }]);
  });

  it("ocorrência única: as primeiras 100 recebem e o alerta aponta as 150 restantes", async () => {
    const c = cenario(pessoas(250), [campanha({ endDate: "2026-08-03" })]);
    expect(await c.rodar(0)).toHaveLength(100);
    expect(await c.rodar(1)).toHaveLength(0);
    expect(c.alertas).toEqual([{ mensagem: FORA, dados: { campanha: "a", deFora: 150 } }]);
  });

  it("nova rodada no mesmo dia atende quem faltou, sem repetir", async () => {
    const c = cenario(pessoas(250));
    const primeira = await c.rodar(0);
    const segunda = await c.rodar(0, 10);
    const terceira = await c.rodar(0, 20);
    expect(new Set([...primeira, ...segunda, ...terceira]).size).toBe(250);
    expect(terceira).toHaveLength(50);
    expect(c.alertas.map((a) => (a.dados as { deFora: number }).deFora)).toEqual([150, 50]);
  });

  it("falha ao ler o histórico: envia na ordem padrão e alerta", async () => {
    const c = cenario(pessoas(250));
    const ler = c.deps.repo.lerLogDeEnvio;
    let chamadas = 0;
    c.deps.repo.lerLogDeEnvio = async (opts) => {
      chamadas += 1;
      if (chamadas === 2) throw new Error("banco fora");
      return ler(opts);
    };
    expect(await c.rodar(0)).toEqual(pessoas(100).map((l) => l.email));
    expect(c.alertas[0]).toEqual({
      mensagem: SEM_HISTORICO, dados: { campanha: "a", erro: "banco fora" },
    });
  });

  it("campanha que cabe no fusível não lê o histórico nem muda a ordem", async () => {
    const leads = pessoas(100).reverse();
    const c = cenario(leads);
    const ler = vi.spyOn(c.deps.repo, "lerLogDeEnvio");
    expect(await c.rodar(0)).toEqual(leads.map((l) => l.email));
    expect(ler).toHaveBeenCalledTimes(1);
    expect(c.alertas).toEqual([]);
  });

  it("a segunda campanha reveza com o que sobrou do fusível, sem misturar slugs parecidos", async () => {
    const aluno = pessoas(90).map((l) => ({ ...l, segment: "aluno" as const }));
    const empresa = Array.from({ length: 30 }, (_, i) => pessoa(500 + i));
    const c = cenario([...aluno, ...empresa], [
      campanha({ id: "c2", slug: "a_b", audienceFilter: { segmentos: ["aluno"] } }),
      campanha({ audienceFilter: { segmentos: ["empresa"] } }),
    ]);
    for (let dia = 0; dia < 3; dia += 1) await c.rodar(dia);
    expect(c.vezes("a").slice(90).every((v) => v === 1)).toBe(true);
  });

  it("empate é decidido por cadastro e id, em qualquer ordem de leitura", async () => {
    const direta = await cenario(pessoas(250)).rodar(0);
    const inversa = await cenario(pessoas(250).reverse()).rodar(0);
    expect(inversa).toEqual(direta);
  });
});
