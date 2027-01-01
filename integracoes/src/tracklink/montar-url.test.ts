import { describe, it, expect } from "vitest";
import {
  montarSlug,
  montarUtmCampaign,
  montarUrlComUtms,
  embrulharLinksDoHtml,
  coletarLinksDoHtml,
  SLUG_PREFIX,
  UTM_SOURCE,
  UTM_MEDIUM,
} from "./montar-url";

describe("montarSlug", () => {
  it("normaliza e prefixa (fiel ao normalizarTrackingSlug real: '.' vira '-')", () => {
    expect(montarSlug("Marketing 4.0 · Lançamento")).toBe("mailmkt-marketing-4-0-lancamento");
  });
  it("corta em 80 e remove '-' final", () => {
    const longo = "x".repeat(100);
    const slug = montarSlug(longo);
    expect(slug.length).toBeLessThanOrEqual(80);
    expect(slug.endsWith("-")).toBe(false);
    expect(slug.startsWith(SLUG_PREFIX)).toBe(true);
  });
});

describe("montarUtmCampaign", () => {
  it("prefixa com mailmkt_ e respeita 120 chars", () => {
    const u = montarUtmCampaign("marketing-40");
    expect(u).toBe("mailmkt_marketing-40");
    expect(u.length).toBeLessThanOrEqual(120);
  });
});

describe("montarUrlComUtms", () => {
  it("adiciona utm_source/medium/campaign e preserva query existente", () => {
    const url = montarUrlComUtms("https://exemplo.com.br/workshop?ref=site", {
      source: UTM_SOURCE,
      medium: UTM_MEDIUM,
      campaign: "mailmkt_marketing-40",
    });
    expect(url).toContain("utm_source=mailmkt");
    expect(url).toContain("utm_medium=email");
    expect(url).toContain("utm_campaign=mailmkt_marketing-40");
    expect(url).toContain("ref=site");
  });

  it("destino inválido devolve o cru sem lançar", () => {
    expect(montarUrlComUtms("nao-e-url", { source: "a", medium: "b", campaign: "c" })).toBe("nao-e-url");
  });
});

describe("embrulharLinksDoHtml", () => {
  const html = `<p>Olá</p>
<a href="https://exemplo.com.br/oferta">CTA</a>
<a href="https://exemplo.com.br/unsubscribe?token=x">Descadastrar</a>
<a href="mailto:contato@exemplo.com.br">Fale conosco</a>
<a href="https://exemplo.com.br/a&amp;b">Com entidade</a>`;

  it("troca TODOS os hrefs menos unsubscribe e mailto", () => {
    const out = embrulharLinksDoHtml(html, (u) => `https://t.exemplo.com/r/${u}`);
    expect(out).toContain(`href="https://t.exemplo.com/r/https://exemplo.com.br/oferta"`);
    expect(out).toContain(`href="https://exemplo.com.br/unsubscribe?token=x"`);
    expect(out).toContain(`href="mailto:contato@exemplo.com.br"`);
  });

  it("href com entidade HTML é preservado na troca", () => {
    const out = embrulharLinksDoHtml(html, (u) => u + "?x=1");
    expect(out).toContain(`href="https://exemplo.com.br/a&amp;b?x=1"`);
  });

  it("mapeamento nunca recebe unsubscribe nem mailto", () => {
    const vistos: string[] = [];
    embrulharLinksDoHtml(html, (u) => {
      vistos.push(u);
      return u;
    });
    expect(vistos).toContain("https://exemplo.com.br/oferta");
    expect(vistos.join(" ")).not.toContain("unsubscribe");
    expect(vistos.join(" ")).not.toContain("mailto:");
  });
});

describe("formas válidas de href", () => {
  const url = "https://exemplo.com.br/oferta";
  const novo = "https://t.exemplo.com/t/x";
  const trocar = (html: string) => embrulharLinksDoHtml(html, () => novo);

  it.each([
    ["aspas duplas", `<a href="${url}">x</a>`, `<a href="${novo}">x</a>`],
    ["aspas simples", `<a href='${url}'>x</a>`, `<a href='${novo}'>x</a>`],
    ["sem aspas", `<a href=${url}>x</a>`, `<a href="${novo}">x</a>`],
    ["sem aspas com outro atributo", `<a href=${url} class=b>x</a>`, `<a href="${novo}" class=b>x</a>`],
    ["espaços em volta do igual", `<a href = "${url}">x</a>`, `<a href = "${novo}">x</a>`],
    ["quebras em volta do igual", `<a\n\thref\n=\r\n'${url}'\n>x</a>`, `<a\n\thref\n=\r\n'${novo}'\n>x</a>`],
    ["maiúsculas", `<A HREF = ${url}>x</A>`, `<A HREF = "${novo}">x</A>`],
    ["maior-que dentro de outro atributo", `<a title="a > b" href="${url}">x</a>`, `<a title="a > b" href="${novo}">x</a>`],
    ["maior-que dentro do valor", `<a href="${url}?q=a>b">x</a>`, `<a href="${novo}">x</a>`],
    ["mesma URL em outro atributo", `<a title="${url}" href="${url}">x</a>`, `<a title="${url}" href="${novo}">x</a>`],
    ["atributos colados", `<a class="b"href="${url}">x</a>`, `<a class="b"href="${novo}">x</a>`],
    ["primeiro href vale", `<a href="${url}" href="https://outro.com">x</a>`, `<a href="${novo}" href="https://outro.com">x</a>`],
    ["condicional do Outlook", `<!--[if mso]><a href="${url}">x</a><![endif]-->`, `<!--[if mso]><a href="${novo}">x</a><![endif]-->`],
    ["condicional para os demais leitores", `<!--[if !mso]><!--><a href="${url}">x</a><!--<![endif]-->`, `<!--[if !mso]><!--><a href="${novo}">x</a><!--<![endif]-->`],
    ["depois de comentário", `<!-- it's --><a href="${url}">x</a>`, `<!-- it's --><a href="${novo}">x</a>`],
  ])("rastreia: %s", (_nome, html, esperado) => {
    expect(coletarLinksDoHtml(html)).toHaveLength(1);
    expect(trocar(html)).toBe(esperado);
  });

  it.each([
    ["mailto", `<a href = mailto:oi@exemplo.com.br>x</a>`],
    ["mailto com entidade", `<a href="mailto&#58;oi@exemplo.com.br">x</a>`],
    ["tel", `<a href="tel:+551100000000">x</a><a href = TEL:+551100000000>x</a>`],
    ["âncora", `<a href='#topo'>x</a>`],
    ["descadastro", `<a href = https://exemplo.com.br/unsubscribe?token=x&amp;y=1>x</a>`],
    ["href vazio", `<a href="">x</a><a href=>x</a><a href>x</a>`],
    ["data-href", `<a data-href="${url}">x</a>`],
    ["href dentro de outro valor", `<a title='href="${url}"'>x</a>`],
    ["texto solto", `<p>use href = "${url}" no link</p>`],
    ["comentário", `<!-- <a href="${url}">x</a> -->`],
    ["style e script", `<style>a{}<a href="${url}"></style><script>"<a href='${url}'>"</script>`],
    ["outros elementos", `<abbr href="${url}">x</abbr><link href="${url}">`],
    ["tag sem fechamento", `<a href="${url}"`],
  ])("não altera: %s", (_nome, html) => {
    expect(coletarLinksDoHtml(html)).toEqual([]);
    expect(trocar(html)).toBe(html);
  });

  it("entrega a URL real ao mapeamento e escapa o resultado uma única vez", () => {
    const html = `<a href = "${url}?a=1&amp;b=2">x</a>`;
    expect(coletarLinksDoHtml(html)).toEqual([`${url}?a=1&b=2`]);
    expect(embrulharLinksDoHtml(html, (u) => `${u}&c="3"`)).toBe(
      `<a href = "${url}?a=1&amp;b=2&amp;c=&quot;3&quot;">x</a>`,
    );
  });

  it("mapeamento sem mudança mantém o HTML byte a byte", () => {
    const html = `<A HREF = ${url}?a=1&amp;b=2 >x</A>\n<a href=' ${url} '>y</a>`;
    expect(embrulharLinksDoHtml(html, (u) => u)).toBe(html);
  });

  it("coleta a mesma URL uma vez e chama o mapeamento uma vez por link", () => {
    const html = `<a href=${url}>x</a><a href = '${url}'>y</a>`;
    const vistos: string[] = [];
    embrulharLinksDoHtml(html, (u) => {
      vistos.push(u);
      return novo;
    });
    expect(coletarLinksDoHtml(html)).toEqual([url]);
    expect(vistos).toEqual([url, url]);
  });
});
