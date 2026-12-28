import { describe, it, expect } from "vitest";
import { SEQUENCIA_25_DIAS, FORMATOS_PERMITIDOS, passoDadoDiaDesdeCadastro } from "./sequencia";

describe("SEQUENCIA_25_DIAS", () => {
  it("tem passos em dias inteiros, não negativos, únicos e crescentes", () => {
    const dias = SEQUENCIA_25_DIAS.map((p) => p.dia);
    expect(dias.length).toBeGreaterThan(0);
    expect(dias.every((dia) => Number.isInteger(dia) && dia >= 0)).toBe(true);
    expect(new Set(dias).size).toBe(dias.length);
    expect(dias).toEqual([...dias].sort((a, b) => a - b));
  });

  it("dias exatos da tabela D+0..D+25", () => {
    expect(SEQUENCIA_25_DIAS.map((p) => p.dia)).toEqual([0, 1, 3, 5, 7, 9, 12, 14, 18, 25]);
  });

  it("formatos alternam lesson/letter/echo — nunca dez variações do mesmo e-mail de venda", () => {
    const formatos = new Set(SEQUENCIA_25_DIAS.map((p) => p.formato));
    expect(formatos).toEqual(new Set(FORMATOS_PERMITIDOS));
  });
});

describe("FORMATOS_PERMITIDOS", () => {
  it("contém os 3 formatos da referência", () => {
    expect(FORMATOS_PERMITIDOS).toEqual(["lesson", "letter", "echo"]);
  });
});

describe("passoDadoDiaDesdeCadastro", () => {
  it.each(SEQUENCIA_25_DIAS)("devolve o passo configurado para D+$dia", (passo) => {
    expect(passoDadoDiaDesdeCadastro(passo.dia)).toEqual(passo);
  });
  it("dia sem passo devolve null", () => {
    const dias = new Set(SEQUENCIA_25_DIAS.map((p) => p.dia));
    for (let dia = 0; dia <= Math.max(...dias); dia += 1) {
      if (!dias.has(dia)) expect(passoDadoDiaDesdeCadastro(dia)).toBeNull();
    }
  });
  it("depois do último dia configurado a sequência acabou", () => {
    const ultimoDia = Math.max(...SEQUENCIA_25_DIAS.map((p) => p.dia));
    expect(passoDadoDiaDesdeCadastro(ultimoDia + 1)).toBeNull();
  });
  it("dia negativo nunca tem passo", () => {
    expect(passoDadoDiaDesdeCadastro(-1)).toBeNull();
  });
});
