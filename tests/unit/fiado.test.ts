import { test } from "node:test";
import assert from "node:assert/strict";
import { devedores, diasEntre, linkCobranca, situacaoFiado, telefoneWhatsapp, type Fiado } from "../../src/lib/fiado";

const fiado = (dados: Partial<Fiado>): Fiado => ({
  id: "1", numero: 10, criado_em: "2026-12-01T12:00:00Z", cliente_nome: "Seu Zé", cliente_telefone: "11988887777",
  itens: [], subtotal: 3000, desconto: 0, total: 3000, status: "fiado", vencimento: "2026-12-28", observacoes: "",
  quitado_em: null, pago: 0, saldo: 3000, pagamentos: [], ...dados,
});

test("situação do fiado pelo vencimento e pelo saldo", () => {
  assert.equal(situacaoFiado(fiado({ vencimento: "2026-12-27" }), "2026-12-28"), "vencido");
  assert.equal(situacaoFiado(fiado({ vencimento: "2026-12-28" }), "2026-12-28"), "hoje");
  assert.equal(situacaoFiado(fiado({ vencimento: "2027-01-05" }), "2026-12-28"), "em_dia");
  assert.equal(situacaoFiado(fiado({ vencimento: "2026-12-01", saldo: 0 }), "2026-12-28"), "pago");
  assert.equal(situacaoFiado(fiado({ status: "cancelado" }), "2026-12-28"), "cancelado");
  assert.equal(diasEntre("2026-12-25", "2026-12-28"), 3);
});

test("quem deve: soma por pessoa, vencidos primeiro, ignora pagos e cancelados", () => {
  const lista = devedores([
    fiado({ id: "a", cliente_nome: "José", saldo: 1000, vencimento: "2027-01-10" }),
    fiado({ id: "b", cliente_nome: " jose ", saldo: 500, vencimento: "2026-12-20" }),
    fiado({ id: "c", cliente_nome: "Ana", saldo: 4000, vencimento: "2027-01-10" }),
    fiado({ id: "d", cliente_nome: "Bia", saldo: 0 }),
    fiado({ id: "e", cliente_nome: "Caio", status: "cancelado" }),
  ], "2026-12-28");
  assert.deepEqual(lista.map((l) => [l.nome, l.saldo, l.fiados, l.vencido]), [["José", 1500, 2, 500], ["Ana", 4000, 1, 0]]);
});

test("cobrança pelo WhatsApp: só com telefone válido e saldo", () => {
  assert.equal(telefoneWhatsapp("(11) 98888-7777"), "5511988887777");
  assert.equal(telefoneWhatsapp("5511988887777"), "5511988887777");
  assert.equal(telefoneWhatsapp("1234"), "");
  const link = linkCobranca(fiado({ vencimento: "2026-12-20", saldo: 1500 }), "Adega011", "2026-12-28");
  assert.ok(link?.startsWith("https://wa.me/5511988887777?text="));
  const texto = decodeURIComponent(link!.split("text=")[1]);
  assert.match(texto, /Oi, Seu!/);
  assert.match(texto, /fiado #10, que venceu em 20\/12\/2026/);
  assert.match(texto, /15,00/);
  assert.equal(linkCobranca(fiado({ cliente_telefone: "" }), "Adega011"), null);
  assert.equal(linkCobranca(fiado({ saldo: 0 }), "Adega011"), null);
});
