import type { Produto } from "./tipos";

export interface ValorEstoque {
  /** Custo do que está em estoque (custo cadastrado × quantidade em unidades de venda). */
  custo: number;
  /** Quanto vale vendendo tudo pelo preço atual (com promoção, se houver). */
  venda: number;
  /** venda − custo */
  lucro: number;
  /** Produtos que entraram na conta */
  contados: number;
  /** Com estoque, mas sem custo cadastrado (ficam fora da conta) */
  semCusto: number;
  /** Com estoque, mas com preço pendente (ficam fora da conta) */
  semPreco: number;
  /** Kits e produtos sem controle de estoque (o estoque do kit está nos componentes) */
  semEstoque: number;
}

type Item = Pick<Produto, "id" | "eh_kit" | "controla_estoque" | "estoque" | "volume_unidade" | "preco" | "preco_pendente">;

/**
 * Valor do estoque dos produtos da lista: custo, venda e lucro.
 * A quantidade é o estoque físico em unidades de venda (garrafa, pacote, unidade),
 * com fração quando há garrafa aberta ou pacote incompleto. Estoque negativo conta como zero.
 */
export function valorEstoque(produtos: Item[], custoDe: (id: string) => number | null | undefined): ValorEstoque {
  const r: ValorEstoque = { custo: 0, venda: 0, lucro: 0, contados: 0, semCusto: 0, semPreco: 0, semEstoque: 0 };
  let custo = 0;
  let venda = 0;
  for (const p of produtos) {
    if (p.eh_kit || !p.controla_estoque) { r.semEstoque++; continue; }
    const quantidade = Math.max(p.estoque, 0) / Math.max(p.volume_unidade ?? 1, 1);
    if (quantidade <= 0) continue;
    const c = custoDe(p.id);
    if (c == null) { r.semCusto++; continue; }
    if (p.preco_pendente) { r.semPreco++; continue; }
    custo += c * quantidade;
    venda += p.preco * quantidade;
    r.contados++;
  }
  r.custo = Math.round(custo);
  r.venda = Math.round(venda);
  r.lucro = r.venda - r.custo;
  return r;
}
