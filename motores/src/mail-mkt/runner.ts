import type {
  DependenciasDoNucleo,
  EstadoThrottle,
  LeadNurture,
  ResultadoDaRodada,
  RunnerDeMotor,
} from "@mymailmkt/nucleo";
import { enviarComOutbox, podeReceber, aplicarEnvio, avaliarCopy } from "@mymailmkt/nucleo";
import type { IntegracaoDeTracking } from "@mymailmkt/integracoes";
import { embrulharLinksDoHtml, hashCurtoDestino } from "@mymailmkt/integracoes";
import { estaAtivaNaHora, ocorrenciaId, candidatos, type CampanhaDeMarketing } from "./cadencia";


export interface ConteudoDeEmail {
  subject: string;
  corpo: string;
  ctaUrl: string;
}

export function criarRunnerMailMkt(opts: {
  lerCampanhasAtivas(): Promise<CampanhaDeMarketing[]>;
  lerConteudo(emailType: string): Promise<ConteudoDeEmail | null>;
  tracking: IntegracaoDeTracking;
  siteUrl: string;
  montarUrlDescadastro(email: string): string;
}): RunnerDeMotor {
  return async (deps: DependenciasDoNucleo, ctx): Promise<ResultadoDaRodada> => {
    const resultado: ResultadoDaRodada = {
      motor: "mail_mkt",
      candidatos: 0,
      enviados: 0,
      pulados: [],
      falhas: [],
    };

    const agora = deps.relogio.agoraIso();
    const hora = deps.relogio.horaLocalHH();
    const dia = deps.relogio.diaDaSemanaLocal();
    const diaLocalISO = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Sao_Paulo",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(agora));

    const campanhas = (await opts.lerCampanhasAtivas()).filter((c) =>
      estaAtivaNaHora(c, hora, dia, diaLocalISO),
    );

    const supressoes = await deps.repo.lerSupressoes();
    const leadsPorFiltro = new Map<string, LeadNurture[]>();

    for (const campanha of campanhas) {
      if (!ctx.dry && ctx.fusivel.esgotado()) break;

      const chaveFiltro = JSON.stringify(campanha.audienceFilter ?? null);
      let leads = leadsPorFiltro.get(chaveFiltro);
      if (!leads) {
        try {
          leads = await lerLeadsDaCampanha(deps, campanha, agora);
        } catch {
          deps.log("[mail-mkt] leitura de leads falhou — campanha pulada", {
            campanha: campanha.slug,
          });
          resultado.falhas.push({ email: campanha.slug, erro: "leitura de leads falhou" });
          continue;
        }
        leadsPorFiltro.set(chaveFiltro, leads);
      }
      const alvos = candidatos(campanha, leads, agora);
      if (alvos.length === 0) continue;

      if (!ctx.dry) {
        const bloqueados: ResultadoDaRodada["pulados"] = [];
        for (const lead of alvos) {
          const email = lead.email.trim().toLowerCase();
          if (supressoes.has(email)) {
            bloqueados.push({ email, motivo: "suprimido" });
            continue;
          }
          if (campanha.throttleExempt !== true) {
            const veredicto = podeReceber(ctx.throttle, email, ctx.config.throttle, agora);
            if (!veredicto.permitido) {
              bloqueados.push({ email, motivo: `throttle:${veredicto.motivo}` });
              continue;
            }
          }
          break;
        }
        if (bloqueados.length === alvos.length) {
          resultado.candidatos += alvos.length;
          resultado.pulados = resultado.pulados.concat(bloqueados);
          continue;
        }
      }

      const occId = ocorrenciaId(campanha, hora, diaLocalISO);
      const emailType = `mail_mkt_${campanha.slug}_${occId}`;

      const content = await opts.lerConteudo(emailType);
      if (!content) continue;

      const piso = avaliarCopy({ subject: content.subject, corpo: content.corpo });
      if (!piso.aprovado) {
        deps.log("[mail-mkt] copy reprovada no piso — campanha pulada", {
          campanha: campanha.slug,
          achados: piso.achados,
        });
        continue;
      }

      resultado.candidatos += alvos.length;

      if (ctx.dry) {
        resultado.pulados.push({
          email: campanha.slug,
          motivo: `dry:${alvos.length}_candidatos`,
        });
        continue;
      }

      const destinoCta = content.ctaUrl.startsWith("http")
        ? content.ctaUrl
        : `${opts.siteUrl}${content.ctaUrl}`;
      let ctaUrl: string;
      try {
        ctaUrl = await opts.tracking.obterOuCriarLink({
          campanhaSlug: campanha.slug,
          campanhaNome: campanha.name,
          destino: destinoCta,
        });
      } catch {
        ctaUrl = destinoCta;
        deps.log("[mail-mkt] tracking falhou — envio segue com URL crua", {
          campanha: campanha.slug,
        });
      }

      const urlsDoCorpo = coletarHrefs(content.corpo);
      const mapaDoCorpo = new Map<string, string>();
      for (const url of urlsDoCorpo) {
        try {
          const trackada = await opts.tracking.obterOuCriarLink({
            campanhaSlug: `${campanha.slug}-corpo-${hashCurtoDestino(url)}`,
            campanhaNome: campanha.name,
            destino: url,
          });
          mapaDoCorpo.set(url, trackada);
        } catch {
          mapaDoCorpo.set(url, url);
        }
      }

      for (const lead of alvos) {
        if (ctx.fusivel.esgotado()) break;

        const email = lead.email.trim().toLowerCase();

        if (supressoes.has(email)) {
          resultado.pulados.push({ email, motivo: "suprimido" });
          continue;
        }

        if (campanha.throttleExempt !== true) {
          const veredicto = podeReceber(ctx.throttle, email, ctx.config.throttle, agora);
          if (!veredicto.permitido) {
            resultado.pulados.push({ email, motivo: `throttle:${veredicto.motivo}` });
            continue;
          }
        }

        if (ctx.fusivel.esgotado()) break;

        const idempotencyKey = `mail-mkt/${campanha.id}/${lead.id}/${occId}`;

        const reserva = await deps.repo.reservarNoLog({
          leadId: lead.id,
          email,
          emailType,
          sentAt: agora,
        });
        if (reserva === "duplicado") {
          resultado.pulados.push({ email, motivo: "reserva_conflito" });
          continue;
        }
        if (reserva === "erro") {
          resultado.falhas.push({ email, erro: "reserva falhou" });
          continue;
        }

        if (!ctx.fusivel.consumir()) break;

        const html = renderEmail(
          content,
          lead.name.trim().split(/\s+/)[0] ?? "",
          ctaUrl,
          mapaDoCorpo,
          opts.montarUrlDescadastro(email),
        );
        const saida = await enviarComOutbox(deps, {
          to: email,
          subject: content.subject
            .replaceAll("{{lead.firstName}}", lead.name.trim().split(/\s+/)[0] ?? "")
            .replaceAll("{{lead.nome}}", lead.name.trim().split(/\s+/)[0] ?? ""),
          html,
          emailType,
          idempotencyKey,
        });

        if (saida.resultado === "enviado") {
          resultado.enviados += 1;
          aplicarEnvio(ctx.throttle, email, agora);
        } else {
          resultado.falhas.push({ email, erro: saida.detalhe ?? saida.resultado });
        }
      }
    }

    return resultado;
  };
}

async function lerLeadsDaCampanha(
  deps: DependenciasDoNucleo,
  campanha: CampanhaDeMarketing,
  agora: string,
) {
  const publico = campanha.audienceFilter;
  const filtro = publico ? {
    segmentos: publico.segmentos,
    fontes: publico.fontes,
    ...(publico.idadeMinimaDias !== undefined ? {
      criadoAte: new Date(new Date(agora).getTime() - publico.idadeMinimaDias * 24 * 60 * 60 * 1000).toISOString(),
    } : {}),
  } : undefined;
  const todos = [];
  let offset = 0;
  for (;;) {
    const pagina = await deps.repo.lerLeads({ offset, limite: 1000, filtro });
    todos.push(...pagina.itens);
    if (!pagina.temMais) break;
    offset = pagina.offset + pagina.itens.length;
  }
  return todos;
}

function coletarHrefs(html: string): string[] {
  const hrefs = new Set<string>();
  const re = /<a\b[^>]*href=(?:"([^"]*)"|'([^']*)')/gi;
  for (const m of html.matchAll(re)) {
    const url = (m[1] ?? m[2] ?? "").trim();
    if (!url) continue;
    if (!/^mailto:/i.test(url) && !/\/unsubscribe/i.test(url)) hrefs.add(url);
  }
  return [...hrefs];
}

function renderEmail(
  content: ConteudoDeEmail,
  nome: string,
  ctaUrl: string,
  mapaDoCorpo: Map<string, string>,
  urlDescadastro: string,
): string {
  const subject = escapeHtml(content.subject);
  const nomeSeguro = escapeHtml(nome);
  const ctaSeguro = escapeHtml(ctaUrl);
  const descadastroSeguro = escapeHtml(urlDescadastro);
  const corpoRastreado = embrulharLinksDoHtml(
    content.corpo.replaceAll("{{lead.firstName}}", nomeSeguro).replaceAll("{{lead.nome}}", nomeSeguro),
    (url) => mapaDoCorpo.get(url) ?? url,
  );
  return `
<div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;color:#17131F;">
  <h1 style="font:700 22px/1.3 Arial,sans-serif;color:#7B2FBE;">${subject}</h1>
  <p style="font:15px/1.6 Arial,sans-serif;">${corpoRastreado}</p>
  <a href="${ctaSeguro}" style="display:inline-block;background:#7B2FBE;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;">Quero participar</a>
  <p style="margin-top:24px;font:12px/1.5 Arial,sans-serif;color:#6b6478;">
    <a href="${descadastroSeguro}" style="color:#6b6478;">Descadastrar</a>
  </p>
</div>`;
}

function escapeHtml(v: string): string {
  return v
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
