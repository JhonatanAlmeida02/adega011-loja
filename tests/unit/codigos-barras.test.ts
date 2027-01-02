import { test } from "node:test";
import assert from "node:assert/strict";
import {
  adicionarCodigo, chaveCodigo, codigosPorProduto, conflitoNoCadastro, erroCodigoBarras,
  indiceCodigos, MAX_CODIGOS_POR_PRODUTO, pareceCodigo, produtoDoCodigo, type CodigoPdv,
} from "../../src/lib/codigos-barras";

test("valida o código digitado", () => {
  assert.equal(erroCodigoBarras(" 7891234567895 "), null);
  assert.equal(erroCodigoBarras("ABC-123"), null);
  assert.match(erroCodigoBarras("   ")!, /Informe/);
  assert.match(erroCodigoBarras("789 123")!, /espaços/);
  assert.match(erroCodigoBarras("9".repeat(101))!, /100/);
  assert.equal(chaveCodigo("  Abc-1 "), "abc-1");
});

test("acrescenta códigos sem repetir (sem diferenciar maiúsculas)", () => {
  let r = adicionarCodigo([], " 7891234567895 ");
  assert.deepEqual(r, { lista: ["7891234567895"], erro: null });
  r = adicionarCodigo(r.lista, "7890000000011");
  assert.deepEqual(r.lista, ["7891234567895", "7890000000011"]);
  const repetido = adicionarCodigo(["abc-1"], "ABC-1");
  assert.deepEqual(repetido.lista, ["abc-1"]);
  assert.match(repetido.erro!, /já está na lista/);
  const cheio = adicionarCodigo(Array.from({ length: MAX_CODIGOS_POR_PRODUTO }, (_, i) => `c${i}`), "novo");
  assert.match(cheio.erro!, /no máximo/);
  assert.match(adicionarCodigo([], "12 34").erro!, /espaços/);
});

test("confere conflitos entre os itens do mesmo cadastro", () => {
  const mel = { id: "a", nome: "Melancia", sku: "EN-MEL", codigos: ["111", "EN-MEL"] };
  const tro = { id: "b", nome: "Tropical", sku: "EN-TRO", codigos: ["222"] };
  assert.equal(conflitoNoCadastro([mel, tro]), null); // SKU igual a um código do próprio item é aceito
  assert.match(conflitoNoCadastro([mel, { ...tro, codigos: ["111"] }])!, /"Melancia" e em "Tropical"/);
  assert.match(conflitoNoCadastro([mel, { ...tro, sku: "111" }])!, /SKU 111 de "Tropical" é código de barras de "Melancia"/);
  assert.equal(conflitoNoCadastro([{ ...tro, sku: "" }]), null);
});

test("PDV acha o produto pelo código de barras ou pelo SKU", () => {
  const linhas: CodigoPdv[] = [
    { produto_id: "cerveja", codigo: "7891234567895", tipo: "barras" },
    { produto_id: "cerveja", codigo: "7891234567000", tipo: "barras" },
    { produto_id: "cerveja", codigo: "CERV-350", tipo: "sku" },
    { produto_id: "vodka", codigo: "VODKA-1L", tipo: "sku" },
  ];
  const indice = indiceCodigos(linhas);
  assert.equal(produtoDoCodigo(indice, "7891234567895"), "cerveja");
  assert.equal(produtoDoCodigo(indice, " 7891234567000\n"), "cerveja");
  assert.equal(produtoDoCodigo(indice, "cerv-350"), "cerveja");
  assert.equal(produtoDoCodigo(indice, "VODKA-1L"), "vodka");
  assert.equal(produtoDoCodigo(indice, "789123456789"), null); // só código exato
  assert.equal(produtoDoCodigo(indice, ""), null);
});

test("código de barras vale antes do SKU de outro produto (dados antigos)", () => {
  const indice = indiceCodigos([
    { produto_id: "sku-dono", codigo: "123456", tipo: "sku" },
    { produto_id: "barras-dono", codigo: "123456", tipo: "barras" },
  ]);
  assert.equal(produtoDoCodigo(indice, "123456"), "barras-dono");
});

test("códigos entram na busca por texto e o aviso de não encontrado só vale para códigos", () => {
  const mapa = codigosPorProduto([
    { produto_id: "cerveja", codigo: "789", tipo: "barras" },
    { produto_id: "cerveja", codigo: "CERV", tipo: "sku" },
  ]);
  assert.equal(mapa.get("cerveja"), "789 CERV");
  assert.equal(pareceCodigo("7891234567895"), true);
  assert.equal(pareceCodigo("CERV-350"), true);
  assert.equal(pareceCodigo("heineken"), false);
  assert.equal(pareceCodigo("coca 2l"), false);
});
