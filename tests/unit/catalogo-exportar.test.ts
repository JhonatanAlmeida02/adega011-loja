import { test } from "node:test";
import assert from "node:assert/strict";
import { chaveSemelhanca, contarItens, montarCatalogo, ordenarSecoes, planilhaCatalogo, precosIguais } from "../../src/lib/catalogo-exportar";
import type { Secao } from "../../src/lib/catalogo-secoes";
import type { Produto } from "../../src/lib/tipos";

const base = { descricao: "", foto_url: null, destaque: false, disponivel: true, ativo: true, ordem: 0, controla_estoque: false, estoque: 0, categoria_id: "c" } as const;
const p = (id: string, nome: string, preco: number, extra: Partial<Produto> = {}): Produto => ({ ...base, id, nome, preco, ...extra }) as Produto;

const secoes: Secao[] = [
  { id: "cervejas", nome: "Cervejas", produtos: [], grupos: [{ id: "cervejas", nome: null, produtos: [
    p("ipa", "IPA 473 ml", 1490, { descricao: 'Lupulada; "gelada"', marca: "Colorado" }),
    p("esg", "Pilsen", 590, { controla_estoque: true, estoque: 0 }),
  ] }] },
  { id: "tabacaria", nome: "Tabacaria", produtos: [], grupos: [{ id: "cigarros", nome: "Cigarros", produtos: [
    p("az", "Rothmans Azul", 1000, { familia_id: "f", familia_nome: "Rothmans", variacao_nome: "Azul", variacao_atributo: "Cor" }),
    p("vm", "Rothmans Vermelho", 1000, { familia_id: "f", familia_nome: "Rothmans", variacao_nome: "Vermelho", variacao_atributo: "Cor", disponivel: false }),
    p("pend", "Sem preço", 0, { preco_pendente: true }),
  ] }] },
];

test("variações viram um item só; só disponíveis tira o esgotado (e a variação esgotada)", () => {
  const tudo = montarCatalogo(secoes, { secoes: null, soDisponiveis: false, separarVariacoes: false });
  assert.equal(contarItens(tudo), 3); // IPA, Pilsen, Rothmans (preço pendente fica de fora)
  const rothmans = tudo[1].grupos[0].itens[0];
  assert.equal(rothmans.nome, "Rothmans");
  assert.deepEqual(rothmans.variacoes.map((v) => v.nome), ["Azul", "Vermelho"]);
  assert.equal(precosIguais(rothmans), true);
  assert.equal(tudo[1].grupos[0].nome, "Cigarros");

  const disponiveis = montarCatalogo(secoes, { secoes: null, soDisponiveis: true, separarVariacoes: false });
  assert.deepEqual(disponiveis[0].grupos[0].itens.map((i) => i.nome), ["IPA 473 ml"]);
  assert.deepEqual(disponiveis[1].grupos[0].itens[0].variacoes.map((v) => v.nome), ["Azul"]);
});

test("escolher categorias", () => {
  const so = montarCatalogo(secoes, { secoes: new Set(["tabacaria"]), soDisponiveis: false });
  assert.deepEqual(so.map((s) => s.nome), ["Tabacaria"]);
  assert.equal(contarItens(montarCatalogo(secoes, { secoes: new Set(), soDisponiveis: false })), 0);
});

test("planilha para Excel: BOM, ponto e vírgula, vírgula decimal, aspas e uma linha por SKU", () => {
  const csv = planilhaCatalogo(montarCatalogo(secoes, { secoes: null, soDisponiveis: false, separarVariacoes: false }), new Map([["ipa", "IPA-473"]]));
  assert.ok(csv.startsWith("﻿Categoria;Subcategoria;Produto;Marca;Variação;SKU;Preço (R$);Disponível;Descrição\r\n"));
  const linhas = csv.trim().split("\r\n");
  assert.equal(linhas.length, 1 + 4);
  assert.equal(linhas[1], 'Cervejas;;IPA 473 ml;Colorado;;IPA-473;14,90;Sim;"Lupulada; ""gelada"""');
  assert.equal(linhas[2], "Cervejas;;Pilsen;;;;5,90;Não;");
  assert.equal(linhas[4], "Tabacaria;Cigarros;Rothmans;;Vermelho;;10,00;Não;");
  // Texto que começa com "=" não vira fórmula
  const perigoso = planilhaCatalogo(montarCatalogo([{ ...secoes[0], grupos: [{ id: "x", nome: null, produtos: [p("x", "=SOMA(1)", 100)] }] }], { secoes: null, soDisponiveis: false, separarVariacoes: false }), new Map());
  assert.ok(perigoso.includes(";'=SOMA(1);"));
});

test("variações separadas (padrão): cada sabor no seu cartão, com o nome completo e a foto da família", () => {
  const sep = montarCatalogo(secoes, { secoes: null, soDisponiveis: false });
  assert.deepEqual(sep[1].grupos[0].itens.map((i) => i.nome), ["Rothmans Azul", "Rothmans Vermelho"]);
  assert.equal(contarItens(sep), 4);
  // Nome sem a variação ganha "Família · Variação"
  const curto = montarCatalogo([{ id: "x", nome: "X", produtos: [], grupos: [{ id: "x", nome: null, produtos: [
    p("m", "Melancia", 1500, { familia_id: "b", familia_nome: "Baly 2L", variacao_nome: "Melancia", foto_url: null }),
    p("v", "Baly 2L · Maçã Verde", 1500, { familia_id: "b", familia_nome: "Baly 2L", variacao_nome: "Maçã Verde", foto_url: "/f.webp" }),
  ] }] }], { secoes: null, soDisponiveis: false });
  assert.deepEqual(curto[0].grupos[0].itens.map((i) => [i.nome, i.foto]), [["Baly 2L · Melancia", "/f.webp"], ["Baly 2L · Maçã Verde", "/f.webp"]]);
  // Só disponíveis tira o sabor esgotado
  assert.deepEqual(montarCatalogo(secoes, { secoes: null, soDisponiveis: true })[1].grupos[0].itens.map((i) => i.nome), ["Rothmans Azul"]);
});

test("ordem das categorias só do catálogo (as novas vão para o fim)", () => {
  assert.deepEqual(montarCatalogo(secoes, { secoes: null, soDisponiveis: false, ordem: ["tabacaria", "cervejas"] }).map((s) => s.id), ["tabacaria", "cervejas"]);
  const lista = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];
  assert.deepEqual(ordenarSecoes(lista, ["c", "a", "sumiu"]).map((s) => s.id), ["c", "a", "b", "d"]);
  assert.deepEqual(ordenarSecoes(lista, null).map((s) => s.id), ["a", "b", "c", "d"]);
});

test("planilha com variações separadas: produto da família e a variação na coluna própria", () => {
  const csv = planilhaCatalogo(montarCatalogo(secoes, { secoes: null, soDisponiveis: false }), new Map());
  assert.ok(csv.includes("Tabacaria;Cigarros;Rothmans;;Azul;;10,00;Sim;"));
  assert.ok(csv.includes("Tabacaria;Cigarros;Rothmans;;Vermelho;;10,00;Não;"));
});

test("chave de semelhança: as duas palavras que dizem o que é, sem tamanho nem 'de'", () => {
  assert.equal(chaveSemelhanca("COPÃO WHISKY RED LABEL"), "copao whisky");
  assert.equal(chaveSemelhanca("COMBO DE GIN ECO 900ML"), "combo gin");
  assert.equal(chaveSemelhanca("FARDO ITAIPAVA 350ML COM 12UN"), "fardo itaipava");
  assert.equal(chaveSemelhanca("VODKA COROTE PET 1,25 LITROS"), "vodka corote");
});

const copoes: Secao[] = [{ id: "copoes", nome: "Copões", produtos: [], grupos: [{ id: "copoes", nome: null, produtos: [
  p("v1", "COPÃO VODKA", 1000),
  p("w1", "COPÃO WHISKY MASTER GOLD", 1000),
  p("w2", "COPÃO WHISKY RED LABEL", 3000),
  p("v2", "COPÃO VODKA SMIRNOFF", 2000),
  p("b1", "COPÃO BUSCA BRISA", 1500),
  p("w3", "COPÃO WHISKY PASSAPORT", 2000),
  p("v3", "COPÃO VODKA ASKOV", 1000),
] }] }];
const nomes = (s: Secao[], ordenarProdutos: "loja" | "preco" | "semelhanca") =>
  montarCatalogo(s, { secoes: null, soDisponiveis: false, ordenarProdutos })[0].grupos[0].itens.map((i) => i.nome);

test("ordenar produtos: loja, menor preço e semelhança", () => {
  assert.deepEqual(nomes(copoes, "loja"), copoes[0].grupos[0].produtos.map((x) => x.nome));
  assert.deepEqual(nomes(copoes, "preco"), [
    "COPÃO VODKA", "COPÃO VODKA ASKOV", "COPÃO WHISKY MASTER GOLD", "COPÃO BUSCA BRISA",
    "COPÃO VODKA SMIRNOFF", "COPÃO WHISKY PASSAPORT", "COPÃO WHISKY RED LABEL",
  ]);
  // Vodkas juntas, whiskies juntos; cada bloco pelo preço
  assert.deepEqual(nomes(copoes, "semelhanca"), [
    "COPÃO VODKA", "COPÃO VODKA ASKOV", "COPÃO VODKA SMIRNOFF",
    "COPÃO WHISKY MASTER GOLD", "COPÃO WHISKY PASSAPORT", "COPÃO WHISKY RED LABEL",
    "COPÃO BUSCA BRISA",
  ]);
});

test("semelhança mantém as variações da mesma família juntas", () => {
  const fam = (id: string, familia: string, variacao: string, preco: number) =>
    p(id, `${familia} · ${variacao}`, preco, { familia_id: familia, familia_nome: familia, variacao_nome: variacao });
  const latas: Secao[] = [{ id: "latas", nome: "Latas", produtos: [], grupos: [{ id: "latas", nome: null, produtos: [
    fam("s1", "CERVEJA LATA SKOL", "269ML", 400), fam("s2", "CERVEJA LATA SKOL", "350ML", 450),
    fam("i1", "CERVEJA LATA ITAIPAVA", "269ML", 350), fam("o1", "CERVEJA LATA ORIGINAL", "269ML", 500),
    fam("i2", "CERVEJA LATA ITAIPAVA", "350ML", 400),
  ] }] }];
  assert.deepEqual(nomes(latas, "semelhanca"), [
    "CERVEJA LATA ITAIPAVA · 269ML", "CERVEJA LATA ITAIPAVA · 350ML",
    "CERVEJA LATA SKOL · 269ML", "CERVEJA LATA SKOL · 350ML", "CERVEJA LATA ORIGINAL · 269ML",
  ]);
  // Menor preço puro mistura as marcas
  assert.deepEqual(nomes(latas, "preco").slice(0, 3), ["CERVEJA LATA ITAIPAVA · 269ML", "CERVEJA LATA ITAIPAVA · 350ML", "CERVEJA LATA SKOL · 269ML"]);
});

test("marca e preço: a mesma marca junta, cada grupo do mais barato; sem marca junta pela semelhança", () => {
  const prod = (id: string, nome: string, preco: number, marca?: string) => p(id, nome, preco, { marca: marca ?? null });
  const secao: Secao[] = [{ id: "e", nome: "Energéticos", produtos: [], grupos: [{ id: "e", nome: null, produtos: [
    prod("r1", "RED BULL 269ML", 1300, "Red Bull"),
    prod("b1", "BALY 2L MELANCIA", 1500, "Baly"),
    prod("m1", "MONSTER 473ML", 1200, "Monster"),
    prod("b2", "BALY 473ML", 800, "Baly"),
    prod("r2", "RED BULL 473ML", 1800, "Red Bull"),
    prod("x1", "COPO DESCARTAVEL 300ML", 100),
    prod("x2", "COPO DESCARTAVEL 500ML", 150),
  ] }] }];
  assert.deepEqual(nomes(secao, "marca" as never), [
    "COPO DESCARTAVEL 300ML", "COPO DESCARTAVEL 500ML",
    "BALY 473ML", "BALY 2L MELANCIA",
    "MONSTER 473ML",
    "RED BULL 269ML", "RED BULL 473ML",
  ]);
});
