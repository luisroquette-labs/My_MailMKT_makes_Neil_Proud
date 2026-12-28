
export const SLUG_PREFIX = "mailmkt-";
export const CAMPAIGN_PREFIX = "mailmkt_";
export const UTM_SOURCE = "mailmkt";
export const UTM_MEDIUM = "email";
const SLUG_MAX_LENGTH = 80;
const UTM_CAMPAIGN_MAX_LENGTH = 120;
const URL_MAX_LENGTH = 4096;

function normalizar(v: string): string {
  return v
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function montarSlug(slugDaCampanha: string): string {
  const completo = `${SLUG_PREFIX}${normalizar(slugDaCampanha)}`;
  if (completo.length <= SLUG_MAX_LENGTH) return completo;
  const cabeca = completo.slice(0, 55);
  const cauda = completo.slice(-24);
  return `${cabeca}-${cauda}`.replace(/-+$/g, "");
}

export function hashCurto(value: string): string {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

export function hashCurtoDestino(url: string): string {
  return `${hashCurto(url)}-${normalizar(url).slice(0, 8)}`;
}

export function montarUtmCampaign(slugDaCampanha: string): string {
  return `${CAMPAIGN_PREFIX}${normalizar(slugDaCampanha)}`.slice(0, UTM_CAMPAIGN_MAX_LENGTH);
}

export function montarUrlComUtms(
  destino: string,
  u: { source: string; medium: string; campaign: string },
): string {
  try {
    const url = new URL(destino);
    url.searchParams.set("utm_source", u.source);
    url.searchParams.set("utm_medium", u.medium);
    url.searchParams.set("utm_campaign", u.campaign);
    const final = url.toString();
    if (final.length > URL_MAX_LENGTH) return destino;
    return final;
  } catch {
    return destino;
  }
}

interface LinkDoHtml {
  url: string;
  inicio: number;
  fim: number;
}

const ELEMENTOS_DE_TEXTO = new Set(["script", "style", "textarea", "title"]);
const ESPACOS = "\t\n\f\r ";
const ESPACOS_E_BARRA = `${ESPACOS}/`;
const FIM_DO_NOME = `${ESPACOS_E_BARRA}>=`;
const FIM_DO_VALOR = `${ESPACOS}>`;
const ENTIDADES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decodificarAtributo(valor: string): string {
  return valor.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(amp|lt|gt|quot|apos));/gi, (original, hex, decimal, nome) => {
    if (nome) return ENTIDADES[nome.toLowerCase()] ?? original;
    const codigo = hex ? parseInt(hex, 16) : parseInt(decimal, 10);
    return codigo > 0 && codigo <= 0x10ffff ? String.fromCodePoint(codigo) : original;
  });
}

function codificarAtributo(valor: string): string {
  return valor
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function ehRastreavel(url: string): boolean {
  return url !== "" && !/^(?:mailto:|tel:|#)/i.test(url) && !/\/unsubscribe/i.test(url);
}

function posicaoApos(html: string, padrao: RegExp, desde: number): number {
  padrao.lastIndex = desde;
  return padrao.test(html) ? padrao.lastIndex : html.length;
}

function pular(html: string, desde: number, caracteres: string): number {
  let posicao = desde;
  while (posicao < html.length && caracteres.includes(html[posicao]!)) posicao += 1;
  return posicao;
}

function ate(html: string, desde: number, caracteres: string): number {
  let posicao = desde;
  while (posicao < html.length && !caracteres.includes(html[posicao]!)) posicao += 1;
  return posicao;
}

function fimDoValor(html: string, inicio: number): number {
  const aspas = html[inicio];
  if (aspas !== '"' && aspas !== "'") return ate(html, inicio, FIM_DO_VALOR);
  const fim = html.indexOf(aspas, inicio + 1);
  return fim === -1 ? html.length : fim + 1;
}

function localizarLinks(html: string): LinkDoHtml[] {
  const links: LinkDoHtml[] = [];
  const abertura = /<!--\[if\b[^\]]*\]>|<!--|<(\/?[a-z][^\t\n\f\r />]*)/gi;

  for (let m = abertura.exec(html); m; m = abertura.exec(html)) {
    const elemento = m[1]?.toLowerCase();
    if (!elemento) {
      if (m[0] === "<!--") abertura.lastIndex = posicaoApos(html, /--!?>/g, m.index + 2);
      continue;
    }

    let posicao = abertura.lastIndex;
    let href: LinkDoHtml | null = null;
    for (;;) {
      const inicioNome = pular(html, posicao, ESPACOS_E_BARRA);
      const fimNome = ate(html, html[inicioNome] === "=" ? inicioNome + 1 : inicioNome, FIM_DO_NOME);
      posicao = fimNome;
      const igual = pular(html, fimNome, ESPACOS);
      let valor = "";
      if (html[igual] === "=") {
        const inicioValor = pular(html, igual + 1, ESPACOS);
        posicao = fimDoValor(html, inicioValor);
        valor = html.slice(inicioValor, posicao);
      }
      if (inicioNome === fimNome) break;
      if (href || html.slice(inicioNome, fimNome).toLowerCase() !== "href") continue;
      const cru = /^["']/.test(valor) ? valor.slice(1, -1) : valor;
      href = { url: decodificarAtributo(cru).trim(), inicio: posicao - valor.length, fim: posicao };
    }
    abertura.lastIndex = posicao;
    if (html[posicao] !== ">") continue;

    if (elemento === "a" && href && ehRastreavel(href.url)) links.push(href);
    if (ELEMENTOS_DE_TEXTO.has(elemento)) {
      abertura.lastIndex = posicaoApos(html, new RegExp(`</${elemento}(?=[\\t\\n\\f\\r />])`, "gi"), posicao);
    }
  }
  return links;
}

export function coletarLinksDoHtml(html: string): string[] {
  return [...new Set(localizarLinks(html).map((link) => link.url))];
}

export function embrulharLinksDoHtml(html: string, mapeamento: (url: string) => string): string {
  let saida = "";
  let posicao = 0;
  for (const link of localizarLinks(html)) {
    const novo = mapeamento(link.url);
    if (novo === link.url) continue;
    const aspas = html[link.inicio] === "'" ? "'" : '"';
    saida += html.slice(posicao, link.inicio) + aspas + codificarAtributo(novo) + aspas;
    posicao = link.fim;
  }
  return saida + html.slice(posicao);
}
