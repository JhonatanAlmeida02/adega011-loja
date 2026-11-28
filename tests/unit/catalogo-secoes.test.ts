import assert from "node:assert/strict";
import test from "node:test";
import { montarSecoes } from "../../src/lib/catalogo-secoes";
import type { Categoria, Produto } from "../../src/lib/tipos";
import { montarLinhas } from "../../src/lib/pedido";

const categoria: Categoria = { id: "cervejas", nome: "Cervejas", slug: "cervejas", ativa: true, ordem: 0 };
const sku = (id: string, extra: Partial<Produto> = {}): Produto => ({
  id, nome: `Skol · ${id} ml`, familia_id: "skol", familia_nome: "Skol", variacao_atributo: "Tamanho", variacao_nome: id,
  categoria_id: categoria.id, descricao: "", preco: 400, foto_url: `https://example.com/${id}.jpg`,
  estoque: 10, controla_estoque: true, ativo: true, disponivel: true, destaque: false, ordem: 0, ...extra,
});

test("vitrine mantém tamanhos separados com identidade, foto e preço próprios", () => {
  const pequena = sku("269", { ordem: 1 });
  const grande = sku("350", { ordem: 2, preco: 500 });
  const secoes = montarSecoes([categoria], [grande, pequena]);
  assert.deepEqual(secoes[0].produtos, [pequena, grande]);
  assert.equal(secoes[0].produtos[0].variacoes, undefined);
  const linhas = montarLinhas({ tamanho350: { produtoId: grande.id, quantidade: 1, opcoes: [] } }, secoes[0].produtos);
  assert.equal(linhas[0].produto.foto_url, "https://example.com/350.jpg");
  assert.equal(linhas[0].unitario, 500);
});

test("ocultar uma variação não oculta as outras; categoria inativa não aparece", () => {
  const visivel = sku("350");
  const oculto = sku("269", { ativo: false });
  assert.deepEqual(montarSecoes([categoria], [oculto, visivel])[0].produtos, [visivel]);
  assert.deepEqual(montarSecoes([{ ...categoria, ativa: false }], [visivel]), []);
});

test("agrupa produtos semelhantes lado a lado sem alterar a ordem das categorias", () => {
  const outra: Categoria = { id: "refrigerantes", nome: "Refrigerantes", slug: "refrigerantes", ativa: true, ordem: 1 };
  const cocaNormal = sku("coca-normal", { nome: "Coca-Cola 2 Litros", categoria_id: categoria.id, ordem: 1, familia_id: null, familia_nome: null });
  const outro = sku("guarana", { nome: "Guaraná 2 Litros", categoria_id: categoria.id, ordem: 2, familia_id: null, familia_nome: null });
  const cocaZero = sku("coca-zero", { nome: "Coca-Cola Zero 2 Litros", categoria_id: categoria.id, ordem: 3, familia_id: null, familia_nome: null });
  const secoes = montarSecoes([categoria, outra], [cocaNormal, outro, cocaZero]);
  assert.deepEqual(secoes.map((s) => s.id), ["cervejas"]);
  assert.deepEqual(secoes[0].produtos.map((p) => p.id), ["coca-normal", "coca-zero", "guarana"]);
});

test("ordena por menor preço dentro de cada grupo semelhante, preservando a ordem dos grupos", () => {
  const normal = sku("coca-normal", { nome: "Coca-Cola 2 Litros", categoria_id: categoria.id, ordem: 1, familia_id: null, familia_nome: null, preco: 900 });
  const zero = sku("coca-zero", { nome: "Coca-Cola Zero 2 Litros", categoria_id: categoria.id, ordem: 2, familia_id: null, familia_nome: null, preco: 700 });
  const guarana = sku("guarana", { nome: "Guaraná 2 Litros", categoria_id: categoria.id, ordem: 3, familia_id: null, familia_nome: null, preco: 600 });
  const secoes = montarSecoes([categoria], [normal, zero, guarana]);
  assert.deepEqual(secoes[0].produtos.map((p) => p.id), ["coca-zero", "coca-normal", "guarana"]);
});

test("empate de preço mantém a ordem manual dentro do grupo", () => {
  const primeiro = sku("primeiro", { ordem: 2, preco: 500 });
  const segundo = sku("segundo", { ordem: 1, preco: 500 });
  const secoes = montarSecoes([categoria], [primeiro, segundo]);
  assert.deepEqual(secoes[0].produtos.map((p) => p.id), ["segundo", "primeiro"]);
});

test("agrupa variações com nome de família igual mesmo quando familia_id difere", () => {
  const normal = sku("coca-normal", {
    nome: "Coca-Cola 2 Litros", familia_id: "fam-normal", familia_nome: "Coca-Cola 2 Litros",
    categoria_id: categoria.id, ordem: 1, preco: 900,
  });
  const zero = sku("coca-zero", {
    nome: "Coca-Cola Zero 2 Litros", familia_id: "fam-zero", familia_nome: "Coca-Cola 2 Litros",
    categoria_id: categoria.id, ordem: 2, preco: 700,
  });
  const secoes = montarSecoes([categoria], [normal, zero]);
  assert.deepEqual(secoes[0].produtos.map((p) => p.id), ["coca-zero", "coca-normal"]);
});

test("agrupa tamanhos diferentes do mesmo produto e ordena por preço", () => {
  const lata350 = sku("skol-350", {
    nome: "CERVEJA LATA SKOL 350ML", familia_id: null, familia_nome: null,
    categoria_id: categoria.id, ordem: 1, preco: 500,
  });
  const lata269 = sku("skol-269", {
    nome: "CERVEJA LATA SKOL 269ML", familia_id: null, familia_nome: null,
    categoria_id: categoria.id, ordem: 2, preco: 400,
  });
  const secoes = montarSecoes([categoria], [lata350, lata269]);
  assert.deepEqual(secoes[0].produtos.map((p) => p.id), ["skol-269", "skol-350"]);
});
