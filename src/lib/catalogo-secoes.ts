import type { Categoria, Produto } from "./tipos";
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
 * Mantém a ordem manual como critério principal, mas reúne produtos semelhantes
 * em blocos. Famílias cadastradas usam familia_id; produtos avulsos usam o nome
 * normalizado, ignorando apenas marcadores comuns de variação (ex.: Zero/Normal).
 */
function agruparSemelhantes(produtos: Produto[]): Produto[] {
  const blocos = new Map<string, Produto[]>();
  const ordemBlocos: string[] = [];

  for (const produto of produtos) {
    const nomeBase = produto.nome
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLocaleLowerCase("pt-BR")
      .replace(/\b(zero|normal|original|tradicional)\b/g, " ")
      .replace(/[^a-z0-9]+/g, " ")
      .trim()
      .replace(/\s+/g, " ");
    // familia_nome é a identidade compartilhada entre SKUs da mesma família.
    // familia_id pode variar entre cadastros e, sozinho, separar itens que devem ficar juntos.
    const nomeFamilia = produto.familia_nome
      ?.normalize("NFD")
      .replace(/[\\u0300-\\u036f]/g, "")
      .toLocaleLowerCase("pt-BR")
      .replace(/[^a-z0-9]+/g, " ")
      .trim()
      .replace(/\\s+/g, " ");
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

export function montarSecoes(categorias: Categoria[], produtos: Produto[]): Secao[] {
  const visiveis = produtos.filter(produtoVisivel).sort((a, b) => a.ordem - b.ordem);
  const ids = new Set(categorias.map((c) => c.id));
  const ehSub = (c: Categoria) => !!c.pai_id && c.pai_id !== c.id && ids.has(c.pai_id);
  const ativas = categorias.filter((c) => c.ativa).sort((a, b) => a.ordem - b.ordem);
  const daCategoria = (id: string) => agruparSemelhantes(visiveis.filter((p) => p.categoria_id === id));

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
  const orfaos = agruparSemelhantes(visiveis.filter((p) => !p.categoria_id));
  if (orfaos.length) secoes.push({ id: "outros", nome: "Outros", produtos: orfaos, grupos: [{ id: "outros", nome: null, produtos: orfaos }] });
  return secoes;
}
