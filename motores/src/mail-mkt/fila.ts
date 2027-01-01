import type { DependenciasDoNucleo, LeadNurture } from "@mymailmkt/nucleo";
import type { CampanhaDeMarketing } from "./cadencia";

const DIA_MS = 24 * 60 * 60 * 1000;

function chaveDoEmail(email: string): string {
  return email.trim().toLowerCase();
}

function comparar(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export async function ordenarPorVez(
  repo: DependenciasDoNucleo["repo"],
  campanha: CampanhaDeMarketing,
  alvos: LeadNurture[],
  limite: number,
  agora: string,
): Promise<LeadNurture[]> {
  const prefixo = `mail_mkt_${campanha.slug}_`;
  const fim = Date.parse(agora);
  const inicio = Date.parse(campanha.startDate) - DIA_MS;
  let dias = Math.ceil(alvos.length / Math.max(1, limite)) + 1;

  for (;;) {
    const desde = Math.max(inicio, fim - dias * DIA_MS);
    const envios = (await repo.lerLogDeEnvio({ desde: new Date(desde).toISOString() })).filter(
      (l) => l.emailType.startsWith(prefixo) && /^\d{4}-\d{2}-\d{2}/.test(l.emailType.slice(prefixo.length)),
    );
    if (envios.length < alvos.length && desde > inicio) {
      dias *= 2;
      continue;
    }
    const ultimo = new Map<string, number>();
    for (const l of envios) {
      const email = chaveDoEmail(l.email);
      ultimo.set(email, Math.max(ultimo.get(email) ?? 0, Date.parse(l.sentAt)));
    }
    return [...alvos].sort(
      (a, b) =>
        (ultimo.get(chaveDoEmail(a.email)) ?? 0) - (ultimo.get(chaveDoEmail(b.email)) ?? 0) ||
        comparar(a.createdAt ?? "", b.createdAt ?? "") ||
        comparar(a.id, b.id),
    );
  }
}
