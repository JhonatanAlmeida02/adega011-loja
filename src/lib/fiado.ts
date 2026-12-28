import type { FormaPagamento, ItemPedido } from "./tipos";
import { apenasDigitos, formatarPreco } from "./utils";

export interface PagamentoFiado {
  id: string;
  valor: number;
  forma: FormaPagamento;
  tarifa: number;
  maquininha_nome: string | null;
  criado_em: string;
  estornado_em: string | null;
  estorno_motivo: string | null;
}

export interface Fiado {
  id: string;
  numero: number;
  criado_em: string;
  cliente_nome: string;
  cliente_telefone: string;
  itens: ItemPedido[];
  subtotal: number;
  desconto: number;
  total: number;
  status: "fiado" | "cancelado";
  vencimento: string; // AAAA-MM-DD
  observacoes: string;
  quitado_em: string | null;
  pago: number;
  saldo: number;
  pagamentos: PagamentoFiado[];
}

export type SituacaoFiado = "vencido" | "hoje" | "em_dia" | "pago" | "cancelado";

/** Data de hoje em São Paulo (AAAA-MM-DD). */
export function hojeSP(agora = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(agora);
}

/** Dias entre duas datas AAAA-MM-DD (positivo quando `ate` vem depois). */
export function diasEntre(de: string, ate: string): number {
  return Math.round((Date.parse(`${ate}T12:00:00Z`) - Date.parse(`${de}T12:00:00Z`)) / 86_400_000);
}

export function situacaoFiado(f: Pick<Fiado, "status" | "saldo" | "vencimento">, hoje = hojeSP()): SituacaoFiado {
  if (f.status === "cancelado") return "cancelado";
  if (f.saldo <= 0) return "pago";
  if (f.vencimento < hoje) return "vencido";
  if (f.vencimento === hoje) return "hoje";
  return "em_dia";
}

export const dataBR = (iso: string) => iso.slice(0, 10).split("-").reverse().join("/");

/** Quem deve quanto: soma o que falta de cada pessoa (mesmo nome, sem diferenciar maiúsculas e acentos). */
export function devedores(fiados: Fiado[], hoje = hojeSP()): { nome: string; saldo: number; fiados: number; vencido: number }[] {
  const chave = (nome: string) => nome.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase().replace(/\s+/g, " ");
  const mapa = new Map<string, { nome: string; saldo: number; fiados: number; vencido: number }>();
  for (const f of fiados) {
    if (f.status !== "fiado" || f.saldo <= 0) continue;
    const k = chave(f.cliente_nome);
    const linha = mapa.get(k) ?? { nome: f.cliente_nome.trim(), saldo: 0, fiados: 0, vencido: 0 };
    linha.saldo += f.saldo;
    linha.fiados += 1;
    if (f.vencimento < hoje) linha.vencido += f.saldo;
    mapa.set(k, linha);
  }
  return [...mapa.values()].sort((a, b) => b.vencido - a.vencido || b.saldo - a.saldo || a.nome.localeCompare(b.nome, "pt-BR"));
}

/** Telefone com DDI 55 para o wa.me (aceita com ou sem DDI). Vazio se não der para usar. */
export function telefoneWhatsapp(telefone: string): string {
  const d = apenasDigitos(telefone);
  if (d.length === 10 || d.length === 11) return `55${d}`;
  if ((d.length === 12 || d.length === 13) && d.startsWith("55")) return d;
  return "";
}

/** Link do WhatsApp com a mensagem de cobrança pronta (a pessoa da loja ainda revisa e envia). */
export function linkCobranca(f: Fiado, loja: string, hoje = hojeSP()): string | null {
  const numero = telefoneWhatsapp(f.cliente_telefone);
  if (!numero || f.saldo <= 0) return null;
  const primeiroNome = f.cliente_nome.trim().split(/\s+/)[0];
  const quando = f.vencimento < hoje ? `venceu em ${dataBR(f.vencimento)}` : f.vencimento === hoje ? "vence hoje" : `vence em ${dataBR(f.vencimento)}`;
  const mensagem = `Oi, ${primeiroNome}! Aqui é da ${loja}. Passando para lembrar do fiado #${f.numero}, que ${quando}. Falta ${formatarPreco(f.saldo)}. Pode pagar aqui na loja, no Pix ou no cartão. Obrigado!`;
  return `https://wa.me/${numero}?text=${encodeURIComponent(mensagem)}`;
}
