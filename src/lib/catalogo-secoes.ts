import { ordenarProdutos, type OrdemProdutos } from "./ordenar-produtos";
import { emPromocao, type Categoria, type Produto } from "./tipos";
import { produtoVisivel } from "./visibilidade";

/** Subcategoria dentro da seção (nome null = produtos da própria categoria principal). */
export interface GrupoSecao {
  id: string;
  nome: string | null;
  produtos: Produto[];
}

/** A vitrine exibe cada SKU de variação em seu próprio cartão. */
export interface Secao {
  id: string;
  nome: string;
  /** Todos os produtos da seção, na ordem em que aparecem (principal e depois cada subcategoria). */
  produtos: Produto[];
  grupos: GrupoSecao[];
}

/**
 * Normaliza a identidade comercial do produto para aproximar SKUs semelhantes.
 * Remove marcadores de variação e medidas (ex.: Zero, 269 ml, 2 litros),
 * sem remover sabores ou marcas.
 */
function normalizarFamilia(nome: string): string {
  return nome
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("pt-BR")
    .replace(/\b(zero|normal|original|tradicional)\b/g, " ")
    .replace(/\b\d+(?:[.,]\d+)?\s*(?:ml|mL|l|lt|litro|litros|g|gr|kg)\b/gi, " ")
    .replace(/\b(?:com|c\/)?\s*\d+\s*(?:un|und|unidades)\b/gi, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

/**
 * Mantém a ordem dos grupos conforme a primeira ocorrência no cadastro.
 * Dentro de cada grupo, ordena do menor para o maior preço.
 */
function agruparSemelhantes(produtos: Produto[]): Produto[] {
  const blocos = new Map<string, Produto[]>();
  const ordemBlocos: string[] = [];

  for (const produto of produtos) {
    const nomeFamilia = produto.familia_nome
      ? normalizarFamilia(produto.familia_nome)
      : "";
    const nomeBase = normalizarFamilia(produto.nome);
    const chave = nomeFamilia
      ? `familia-nome:${nomeFamilia}`
      : `nome:${nomeBase}`;

    if (!blocos.has(chave)) {
      blocos.set(chave, []);
      ordemBlocos.push(chave);
    }
    blocos.get(chave)!.push(produto);
  }

  return ordemBlocos.flatMap((chave) =>
    blocos.get(chave)!.sort((a, b) => a.preco - b.preco || a.ordem - b.ordem),
  );
}

/** Mesma regra no site e no catálogo (cada SKU no seu cartão). */
export function ordenarProdutosLoja(produtos: Produto[], modo?: OrdemProdutos): Produto[] {
  return ordenarProdutos(produtos, modo, {
    preco: (p) => p.preco,
    nome: (p) => p.nome,
    familia: (p) => p.familia_id ?? p.id,
    nomeBase: (p) => p.familia_nome || p.nome,
    marca: (p) => p.marca,
  });
}

/** Promoções no topo (mantém a ordem entre elas e entre as demais). */
export function promocoesPrimeiro(produtos: Produto[]): Produto[] {
  return [...produtos.filter(emPromocao), ...produtos.filter((p) => !emPromocao(p))];
}

export function montarSecoes(categorias: Categoria[], produtos: Produto[], ordem?: OrdemProdutos, opcoes: { promocoesPrimeiro?: boolean } = {}): Secao[] {
  const visiveis = produtos.filter(produtoVisivel).sort((a, b) => a.ordem - b.ordem);
  const ids = new Set(categorias.map((c) => c.id));
  const ehSub = (c: Categoria) => !!c.pai_id && c.pai_id !== c.id && ids.has(c.pai_id);
  const ativas = categorias.filter((c) => c.ativa).sort((a, b) => a.ordem - b.ordem);
  // Padrão ("loja"): variações juntas, como sempre. As outras ordens vêm do painel (Loja → Ordem dos produtos).
  const ordenar = (lista: Produto[]) => {
    const ordenada = ordem && ordem !== "loja" ? ordenarProdutosLoja(lista, ordem) : agruparSemelhantes(lista);
    return opcoes.promocoesPrimeiro ? promocoesPrimeiro(ordenada) : ordenada;
  };
  const daCategoria = (id: string) => ordenar(visiveis.filter((p) => p.categoria_id === id));

  const secoes: Secao[] = ativas
    .filter((c) => !ehSub(c))
    .map((c) => {
      const grupos: GrupoSecao[] = [
        { id: c.slug, nome: null, produtos: daCategoria(c.id) },
        // Subcategoria oculta esconde os seus produtos, como uma categoria oculta
        ...ativas.filter((s) => ehSub(s) && s.pai_id === c.id).map((s) => ({ id: s.slug, nome: s.nome, produtos: daCategoria(s.id) })),
      ].filter((g) => g.produtos.length > 0);
      return { id: c.slug, nome: c.nome, grupos, produtos: grupos.flatMap((g) => g.produtos) };
    })
    .filter((s) => s.produtos.length > 0);
  // Produtos de categorias inativas somem; os sem categoria vão para "Outros".
  const orfaos = ordenar(visiveis.filter((p) => !p.categoria_id));
  if (orfaos.length) secoes.push({ id: "outros", nome: "Outros", produtos: orfaos, grupos: [{ id: "outros", nome: null, produtos: orfaos }] });
  return secoes;
}
