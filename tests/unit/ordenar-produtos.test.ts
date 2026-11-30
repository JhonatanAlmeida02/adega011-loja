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
