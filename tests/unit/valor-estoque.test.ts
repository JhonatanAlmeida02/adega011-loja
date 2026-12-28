import { test } from "node:test";
import assert from "node:assert/strict";
import { valorEstoque } from "../../src/lib/valor-estoque";

const p = (id: string, dados: Partial<Parameters<typeof valorEstoque>[0][number]> = {}) => ({
  id, eh_kit: false, controla_estoque: true, estoque: 10, volume_unidade: 1, preco: 1000, preco_pendente: false, ...dados,
});

test("custo, venda e lucro do estoque da lista", () => {
  const custos: Record<string, number> = { a: 600, b: 3000, c: 500 };
  const r = valorEstoque([
    p("a"), // 10 un: custo 6000, venda 10000
    p("b", { estoque: 1500, volume_unidade: 1000, preco: 5000 }), // 1,5 garrafa: custo 4500, venda 7500
    p("c", { estoque: -3 }), // negativo: fora
    p("d"), // sem custo
    p("e", { eh_kit: true }), // kit: estoque nos componentes
    p("f", { controla_estoque: false }),
  ], (id) => custos[id]);
  assert.deepEqual(r, { custo: 10500, venda: 17500, lucro: 7000, contados: 2, semCusto: 1, semPreco: 0, semEstoque: 2 });
});

test("preço pendente fica fora", () => {
  const r = valorEstoque([p("a", { preco_pendente: true })], () => 500);
  assert.equal(r.contados, 0);
  assert.equal(r.semPreco, 1);
  assert.equal(r.lucro, 0);
});
