import { controlaSaldo, saldoVendavel, type Produto } from "./tipos";

/** pdv: some do site e do catálogo, mas continua à venda no PDV. */
export type Visibilidade = "automatico" | "visivel" | "oculto" | "pdv";
export const OPCOES_VISIBILIDADE: [Visibilidade, string][] = [
  ["automatico", "Automático pelo estoque"], ["visivel", "Sempre visível"], ["pdv", "Só no PDV (fora do site e do catálogo)"], ["oculto", "Sempre oculto (nem no PDV)"],
];

export function modoVisibilidade(p: Pick<Produto, "ativo" | "visibilidade">): Visibilidade {
  return !p.ativo ? "oculto" : p.visibilidade ?? "automatico";
}

/** Exibir não autoriza vender sem saldo. A venda continua validada no banco. */
export function produtoVisivel(p: Produto): boolean {
  const modo = modoVisibilidade(p);
  if (modo === "oculto" || modo === "pdv") return false;
  if (modo === "visivel") return true;
  return !p.consumo_proprio && !p.preco_pendente && (!controlaSaldo(p) || saldoVendavel(p) > 0);
}
