export type FormaPagamento = "pix" | "cartao" | "dinheiro";

export const NOMES_ORIGEM = { site: "Site", balcao: "Balcão" } as const;

export const NOMES_PAGAMENTO: Record<FormaPagamento, string> = {
  pix: "Pix",
  cartao: "Cartão na entrega",
  dinheiro: "Dinheiro",
};

/** Faixa de funcionamento. Se `fecha` <= `abre`, a faixa passa da meia-noite. */
export interface FaixaHorario {
  abre: string; // "16:00"
  fecha: string; // "02:00"
}

/** Chave = dia da semana (0 = domingo ... 6 = sábado). */
export type Horarios = Record<string, FaixaHorario[]>;

export type StatusManual = "auto" | "aberta" | "fechada";

export type { OrdemProdutos } from "./ordenar-produtos";
import type { OrdemProdutos } from "./ordenar-produtos";

export interface Configuracoes {
  nome: string;
  slogan: string;
  whatsapp: string; // somente dígitos, com DDI: 5511999999999
  endereco: string;
  instagram: string;
  horarios: Horarios;
  status_manual: StatusManual;
  /** Prazo do modo forçado: depois disso volta ao automático. null = até mudar no painel. */
  status_ate: string | null;
  pedido_minimo: number; // centavos
  aceita_entrega: boolean;
  aceita_retirada: boolean;
  pagamentos: FormaPagamento[];
  chave_pix: string;
  /** Pix automático (Mercado Pago): QR Code no checkout e confirmação sozinha */
  pix_online?: boolean;
  /** Ordem dos produtos em cada categoria do site (ver ordenar-produtos). */
  ordem_produtos?: OrdemProdutos;
  /** No site, os produtos em promoção vêm primeiro em cada categoria. */
  promocoes_primeiro?: boolean;
  tempo_entrega: string;
  banner_titulo: string;
  banner_texto: string;
  banner_botao_texto: string;
  banner_botao_link: string;
  banner_imagem_url: string | null;
  /** 'regioes': taxa fixa por região · 'distancia': taxa_base + taxa_por_km × km */
  modo_frete: "regioes" | "distancia";
  taxa_base: number; // centavos
  taxa_por_km: number; // centavos
  raio_maximo_km: number;
  cidade_padrao: string;
}

export interface Categoria {
  id: string;
  nome: string;
  slug: string;
  ordem: number;
  ativa: boolean;
  /** Categoria principal, quando esta é uma subcategoria (ex.: Vodka dentro de Destilados). */
  pai_id?: string | null;
}

export interface Opcao {
  componente_id?: string | null;
  quantidade_consumo?: number | null;
  saldo?: number;
  /** Foto do produto ligado à escolha (vitrine) */
  foto_url?: string | null;
  id: string;
  grupo_id: string;
  nome: string;
  preco: number; // centavos (acréscimo)
  disponivel: boolean;
  ordem: number;
}

/** Grupo de adicionais de um produto (ex.: "Energético", escolha até 1). */
export interface GrupoOpcoes {
  id: string;
  produto_id: string;
  nome: string;
  minimo: number;
  maximo: number;
  /** Com máximo > 1: a mesma opção pode ser escolhida várias vezes (ex.: 4× gelo de coco). */
  repetir?: boolean;
  ordem: number;
  opcoes: Opcao[];
}

export interface Produto {
  id: string;
  categoria_id: string | null;
  nome: string;
  descricao: string;
  preco: number; // centavos (o que é cobrado; em promoção, o promocional)
  /** Em promoção: o preço normal ("de R$ X por R$ Y"). */
  preco_de?: number | null;
  foto_url: string | null;
  destaque: boolean;
  disponivel: boolean;
  ativo: boolean;
  visibilidade?: "automatico" | "visivel" | "oculto" | "pdv";
  consumo_proprio?: boolean;
  ordem: number;
  controla_estoque: boolean;
  estoque: number;
  grupos?: GrupoOpcoes[];
  eh_kit?: boolean;
  unidade_estoque?: "un" | "ml";
  volume_unidade?: number;
  /** Quantidade de unidades avulsas recebidas em um pacote. Não altera a venda. */
  unidades_pacote?: number;
  /** Venda deste SKU desconta um pacote completo em vez de uma UN. */
  vende_pacote?: boolean;
  preco_pendente?: boolean;
  saldo_venda?: number;
  familia_id?: string | null;
  familia_nome?: string | null;
  /** Marca (a mesma em todas as variações). */
  marca_id?: string | null;
  marca?: string | null;
  variacao_atributo?: string | null;
  variacao_nome?: string | null;
  /** Agrupamento somente para exibição; carrinho e estoque usam os SKUs. */
  variacoes?: Produto[];
  /** O que vem no kit, com foto (vitrine; vem de composicao_vitrine) */
  composicao?: ItemComposicao[];

}

/** "COCO, COCO, MARACUJÁ" → "2× COCO, MARACUJÁ" (mantém a ordem da primeira vez). */
export function resumoOpcoes(nomes: string[]): string {
  const contagem = new Map<string, number>();
  for (const n of nomes) contagem.set(n, (contagem.get(n) ?? 0) + 1);
  return [...contagem].map(([n, q]) => (q > 1 ? `${q}× ${n}` : n)).join(", ");
}

/** Está em promoção? (preço normal guardado e maior que o cobrado) */
export function emPromocao(p: Pick<Produto, "preco" | "preco_de">): boolean {
  return p.preco_de != null && p.preco_de > p.preco;
}

/** Desconto da promoção em % (arredondado), ex.: 20 */
export function descontoPromocao(p: Pick<Produto, "preco" | "preco_de">): number {
  return emPromocao(p) ? Math.round((1 - p.preco / p.preco_de!) * 100) : 0;
}

/** Pode ser vendido agora? (marcado como disponível e com estoque, se controla) */
export function controlaSaldo(p: Pick<Produto, "controla_estoque" | "eh_kit">): boolean {
  return !!p.eh_kit || p.controla_estoque;
}

/** Number of bottles, single units or kits that can actually be sold. */
export function saldoVendavel(p: Pick<Produto, "eh_kit" | "saldo_venda" | "estoque" | "volume_unidade">): number {
  if (p.eh_kit) return Math.max(0, p.saldo_venda ?? 0);
  return Math.max(0, Math.floor(p.estoque / (p.volume_unidade ?? 1)));
}

export function produtoDisponivel(p: Pick<Produto, "disponivel" | "ativo" | "controla_estoque" | "estoque" | "eh_kit" | "saldo_venda" | "volume_unidade" | "preco_pendente">): boolean {
  return !p.preco_pendente && p.disponivel && p.ativo && (!controlaSaldo(p) || saldoVendavel(p) > 0);
}

export function aplicarSaldos(produtos: Produto[], saldos: { produto_id: string; saldo: number }[], saldosOpcoes: { opcao_id: string; saldo: number }[] = []): Produto[] {
  const mapa = new Map(saldos.map((s) => [s.produto_id, s.saldo]));
  const mapaOpcoes = new Map(saldosOpcoes.map((s) => [s.opcao_id, s.saldo]));
  return produtos.map((p) => ({ ...p, saldo_venda: mapa.get(p.id), grupos: p.grupos?.map((g) => ({ ...g,
    opcoes: g.opcoes.map((o) => ({ ...o, saldo: mapaOpcoes.get(o.id), disponivel: o.disponivel && (mapaOpcoes.get(o.id) ?? 1) > 0 })),
  })) }));
}

/** Item do kit mostrado ao cliente: nome e foto (quantidade só em unidades). */
export interface ItemComposicao {
  nome: string;
  foto_url: string | null;
  quantidade: number | null;
}

export interface LinhaComposicao extends ItemComposicao {
  tipo: "kit" | "opcao";
  dono_id: string;
}

/** Junta a composição dos kits e as fotos das escolhas aos produtos da vitrine. */
export function aplicarComposicao(produtos: Produto[], linhas: LinhaComposicao[]): Produto[] {
  if (!linhas.length) return produtos;
  const porKit = new Map<string, ItemComposicao[]>();
  const fotoOpcao = new Map<string, string | null>();
  for (const l of linhas) {
    if (l.tipo === "kit") {
      const lista = porKit.get(l.dono_id) ?? [];
      lista.push({ nome: l.nome, foto_url: l.foto_url, quantidade: l.quantidade });
      porKit.set(l.dono_id, lista);
    } else if (!fotoOpcao.has(l.dono_id)) {
      fotoOpcao.set(l.dono_id, l.foto_url);
    }
  }
  return produtos.map((p) => ({
    ...p,
    composicao: porKit.get(p.id) ?? p.composicao,
    grupos: p.grupos?.map((g) => ({
      ...g,
      opcoes: g.opcoes.map((o) => (fotoOpcao.has(o.id) ? { ...o, foto_url: fotoOpcao.get(o.id) ?? null } : o)),
    })),
  }));
}

export interface RegiaoEntrega {
  id: string;
  nome: string;
  taxa: number; // centavos
  ordem: number;
  ativa: boolean;
}

export type StatusPedido = "novo" | "confirmado" | "em_entrega" | "concluido" | "cancelado";

export const NOMES_STATUS: Record<StatusPedido, string> = {
  novo: "Novo",
  confirmado: "Confirmado",
  em_entrega: "Saiu para entrega",
  concluido: "Concluído",
  cancelado: "Cancelado",
};

/** Vendas em geral (Financeiro, relatórios, cupom): inclui o fiado, que não é forma de pagamento da loja. */
export type PagamentoVenda = FormaPagamento | "fiado";
export const NOMES_PAGAMENTO_VENDA: Record<PagamentoVenda, string> = { ...NOMES_PAGAMENTO, fiado: "Fiado" };
export type StatusVenda = StatusPedido | "fiado";
export const NOMES_STATUS_VENDA: Record<StatusVenda, string> = { ...NOMES_STATUS, fiado: "Fiado" };

export interface ItemPedido {
  produto_id: string;
  nome: string;
  preco: number; // unitário já com adicionais
  preco_base?: number;
  quantidade: number;
  opcoes?: { id?: string; grupo?: string; nome: string; preco: number }[];
}

export interface Pedido {
  id: string;
  numero: number;
  criado_em: string;
  status: StatusPedido;
  cliente_nome: string;
  cliente_telefone: string;
  tipo: "entrega" | "retirada" | "balcao";
  origem: "site" | "balcao";
  desconto: number;
  valor_recebido: number | null;
  distancia_km: number | null;
  caixa_id: string | null;
  regiao_nome: string | null;
  endereco: string | null;
  pagamento: FormaPagamento;
  /** Pix automático: null quando o pedido não usa */
  pagamento_status?: "pendente" | "pago" | "expirado" | "estornado" | null;
  troco_para: number | null;
  observacoes: string | null;
  itens: ItemPedido[];
  subtotal: number;
  taxa: number;
  total: number;
}

export interface DadosLoja {
  config: Configuracoes;
  categorias: Categoria[];
  produtos: Produto[];
  regioes: RegiaoEntrega[];
  /** true quando o Supabase não está configurado e usamos os dados de exemplo. */
  modoDemo: boolean;
  erro?: string;
}
