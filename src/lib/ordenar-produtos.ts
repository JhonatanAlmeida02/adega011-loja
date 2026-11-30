import { normalizar } from "./busca";

/**
 * Ordem dos produtos dentro de cada categoria (site e catálogo):
 * - loja: a ordem manual do painel;
 * - preco: do mais barato para o mais caro;
 * - semelhanca: parecidos juntos (mesmas duas primeiras palavras do nome);
 * - marca: a mesma marca junta (sem marca, junta pela semelhança).
 * Nos modos por grupo, cada grupo começa pelo mais barato e as variações da
 * mesma família ficam juntas.
 */
export type OrdemProdutos = "loja" | "preco" | "semelhanca" | "marca";

export const OPCOES_ORDEM_PRODUTOS: { valor: OrdemProdutos; rotulo: string; dica: string }[] = [
  { valor: "loja", rotulo: "Ordem da loja", dica: "Na ordem em que você arrumou os produtos no painel" },
  { valor: "marca", rotulo: "Marca e preço", dica: "A mesma marca junta (ex.: todos os Baly), cada grupo do mais barato para o mais caro" },
  { valor: "preco", rotulo: "Menor preço primeiro", dica: "Do mais barato para o mais caro, em cada categoria" },
  { valor: "semelhanca", rotulo: "Semelhança", dica: "Parecidos juntos (ex.: copões de vodka, depois de whisky), do mais barato para o mais caro" },
];

export function ordemValida(valor: unknown): OrdemProdutos {
  return OPCOES_ORDEM_PRODUTOS.some((o) => o.valor === valor) ? (valor as OrdemProdutos) : "loja";
}

const PALAVRAS_VAZIAS = new Set(["de", "da", "do", "das", "dos", "e", "com", "c", "ml", "l", "lt", "litro", "litros", "un", "und", "unid", "g", "kg"]);

/**
 * Chave de semelhança: as duas primeiras palavras que dizem o que é o produto
 * (sem tamanhos, números e "de/com"). Ex.: "COPÃO WHISKY RED LABEL" → "copao whisky";
 * "COMBO DE GIN ECO 900ML" → "combo gin"; "FARDO ITAIPAVA 350ML COM 12UN" → "fardo itaipava".
 */
export function chaveSemelhanca(nome: string): string {
  return normalizar(nome)
    .split(/[^a-z0-9]+/)
    .filter((t) => t && !/\d/.test(t) && !PALAVRAS_VAZIAS.has(t))
    .slice(0, 2)
    .join(" ");
}

/** Como ler cada item (produto da loja ou cartão do catálogo). */
export interface LeitorItem<T> {
  preco: (i: T) => number;
  nome: (i: T) => string;
  /** Família das variações (ou o próprio item). */
  familia: (i: T) => string;
  /** Nome sem a variação (ex.: "GIN ASKOV 900ML"). */
  nomeBase: (i: T) => string;
  marca: (i: T) => string | null | undefined;
}

export function ordenarProdutos<T>(itens: T[], modo: OrdemProdutos | undefined, ler: LeitorItem<T>): T[] {
  if (!modo || modo === "loja" || itens.length < 2) return itens;
  const porNome = (a: T, b: T) => ler.nome(a).localeCompare(ler.nome(b), "pt-BR", { numeric: true });
  if (modo === "preco") return [...itens].sort((a, b) => ler.preco(a) - ler.preco(b) || porNome(a, b));
  const semelhanca = (i: T) => chaveSemelhanca(ler.nomeBase(i)) || normalizar(ler.nome(i));
  const bloco = modo === "marca"
    ? (i: T) => { const m = ler.marca(i)?.trim(); return m ? `m:${normalizar(m)}` : `s:${semelhanca(i)}`; }
    : semelhanca;
  const menorDe = (chave: (i: T) => string) => {
    const m = new Map<string, number>();
    for (const i of itens) { const k = chave(i); m.set(k, Math.min(m.get(k) ?? Infinity, ler.preco(i))); }
    return m;
  };
  const menorBloco = menorDe(bloco);
  const menorFamilia = menorDe(ler.familia);
  return [...itens].sort((a, b) =>
    menorBloco.get(bloco(a))! - menorBloco.get(bloco(b))! || bloco(a).localeCompare(bloco(b))
    || menorFamilia.get(ler.familia(a))! - menorFamilia.get(ler.familia(b))! || ler.familia(a).localeCompare(ler.familia(b))
    || ler.preco(a) - ler.preco(b) || porNome(a, b));
}
