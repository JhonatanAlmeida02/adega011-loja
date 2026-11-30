import { test } from "node:test";
import assert from "node:assert/strict";
import { montarSecoes } from "../../src/lib/catalogo-secoes";
import { ordemValida } from "../../src/lib/ordenar-produtos";
import { produtoVisivel } from "../../src/lib/visibilidade";
import type { Categoria, Produto } from "../../src/lib/tipos";

const cat: Categoria = { id: "c", nome: "Gin", slug: "gin", ordem: 0, ativa: true, pai_id: null } as Categoria;
const base = { descricao: "", foto_url: null, destaque: false, disponivel: true, ativo: true, controla_estoque: false, estoque: 0, categoria_id: "c", visibilidade: "visivel" } as const;
const p = (id: string, nome: string, preco: number, ordem: number, extra: Partial<Produto> = {}): Produto => ({ ...base, id, nome, preco, ordem, ...extra }) as Produto;

const produtos = [
  p("e1", "GIN ECO 900ML · TROPICAL", 2500, 0, { marca: "Eco", familia_id: "eco", familia_nome: "GIN ECO 900ML" }),
  p("a1", "GIN ASKOV 900ML · MORANGO", 2500, 1, { marca: "Askov", familia_id: "ask", familia_nome: "GIN ASKOV 900ML" }),
  p("b1", "GIN BALY 900ML · MELANCIA", 2200, 2, { marca: "Baly", familia_id: "baly", familia_nome: "GIN BALY 900ML" }),
  p("e2", "GIN ECO 900ML · MELANCIA", 2500, 3, { marca: "Eco", familia_id: "eco", familia_nome: "GIN ECO 900ML" }),
  p("pdv", "GIN DO BALCÃO", 1000, 4, { visibilidade: "pdv" }),
];
const nomes = (ordem?: Parameters<typeof montarSecoes>[2]) => montarSecoes([cat], produtos, ordem)[0].grupos[0].produtos.map((x) => x.id);

test("site: ordem da loja, marca e preço, menor preço", () => {
  // Padrão do site: variações da mesma família juntas (como já era)
  assert.deepEqual(nomes(), ["e1", "e2", "a1", "b1"]);
  assert.deepEqual(nomes("loja"), ["e1", "e2", "a1", "b1"]);
  // Preço igual: desempata pelo nome (Melancia antes de Tropical)
  assert.deepEqual(nomes("marca"), ["b1", "a1", "e2", "e1"]);
  assert.deepEqual(nomes("preco"), ["b1", "a1", "e2", "e1"]);
  assert.equal(ordemValida("marca"), "marca");
  assert.equal(ordemValida("qualquer"), "loja");
  assert.equal(ordemValida(undefined), "loja");
});

test("só no PDV: fora do site e do catálogo", () => {
  assert.equal(produtoVisivel(produtos[4]), false);
  assert.ok(!montarSecoes([cat], produtos)[0].produtos.some((x) => x.id === "pdv"));
});

test("promoção: desconto e promoções em primeiro (sem mudar a ordem entre elas)", async () => {
  const { emPromocao, descontoPromocao } = await import("../../src/lib/tipos");
  assert.equal(emPromocao({ preco: 800, preco_de: 1000 }), true);
  assert.equal(emPromocao({ preco: 1000, preco_de: 1000 }), false);
  assert.equal(emPromocao({ preco: 1000, preco_de: null }), false);
  assert.equal(descontoPromocao({ preco: 800, preco_de: 1000 }), 20);
  const lista = [
    p("x1", "GIN X 1", 3000, 0),
    p("x2", "GIN X 2", 2000, 1, { preco_de: 2500 }),
    p("x3", "GIN X 3", 1000, 2),
    p("x4", "GIN X 4", 1500, 3, { preco_de: 1800 }),
  ];
  const ids = (opcoes: { promocoesPrimeiro?: boolean }) => montarSecoes([cat], lista, "preco", opcoes)[0].produtos.map((x) => x.id);
  assert.deepEqual(ids({}), ["x3", "x4", "x2", "x1"]);
  assert.deepEqual(ids({ promocoesPrimeiro: true }), ["x4", "x2", "x3", "x1"]);
});

test("opções repetidas: resumo 2× e quem permite repetir", async () => {
  const { resumoOpcoes } = await import("../../src/lib/tipos");
  const { permiteRepetir } = await import("../../src/components/loja/escolha-opcoes");
  assert.equal(resumoOpcoes(["COCO", "COCO", "MARACUJÁ", "COCO"]), "3× COCO, MARACUJÁ");
  assert.equal(resumoOpcoes([]), "");
  const g = { id: "g", produto_id: "p", nome: "Gelo", minimo: 4, maximo: 4, ordem: 0, opcoes: [] };
  assert.equal(permiteRepetir(g), true);
  assert.equal(permiteRepetir({ ...g, repetir: false }), false);
  assert.equal(permiteRepetir({ ...g, maximo: 1 }), false);
});
