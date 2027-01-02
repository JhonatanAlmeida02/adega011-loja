/**
 * Códigos de barras e SKU: um produto pode ter vários códigos de barras, e no
 * PDV bipar (ou digitar e dar Enter) acha o produto pelo código de barras ou
 * pelo SKU. As mesmas regras valem no banco (salvar_cadastro_produto).
 */

export const MAX_CODIGOS_POR_PRODUTO = 30;

/** Código como é gravado: sem espaços nas pontas. */
export function normalizarCodigo(texto: string): string {
  return texto.trim();
}

/** Chave de comparação: sem espaços nas pontas e sem diferenciar maiúsculas. */
export function chaveCodigo(texto: string): string {
  return normalizarCodigo(texto).toLocaleLowerCase("pt-BR");
}

/** Mensagem de erro do código digitado, ou null se é válido. */
export function erroCodigoBarras(texto: string): string | null {
  const codigo = normalizarCodigo(texto);
  if (!codigo) return "Informe o código de barras.";
  if (/\s/.test(codigo)) return "O código de barras não pode ter espaços.";
  if (codigo.length > 100) return "O código de barras pode ter até 100 caracteres.";
  return null;
}

/** Acrescenta um código à lista do produto (sem repetir). */
export function adicionarCodigo(lista: string[], texto: string): { lista: string[]; erro: string | null } {
  const erro = erroCodigoBarras(texto);
  if (erro) return { lista, erro };
  const codigo = normalizarCodigo(texto);
  if (lista.some((c) => chaveCodigo(c) === chaveCodigo(codigo))) return { lista, erro: `O código ${codigo} já está na lista.` };
  if (lista.length >= MAX_CODIGOS_POR_PRODUTO) return { lista, erro: `Cadastre no máximo ${MAX_CODIGOS_POR_PRODUTO} códigos por produto.` };
  return { lista: [...lista, codigo], erro: null };
}

/**
 * Confere os códigos dos itens de um mesmo cadastro (produto ou variações):
 * o mesmo código em dois itens, ou o código de um item igual ao SKU de outro,
 * deixaria o bipe ambíguo. O SKU do próprio item pode ser um dos seus códigos.
 */
export function conflitoNoCadastro(itens: { id: string; nome: string; sku: string; codigos: string[] }[]): string | null {
  const donos = new Map<string, { id: string; nome: string }>();
  for (const item of itens) {
    for (const c of item.codigos) {
      const chave = chaveCodigo(c);
      const dono = donos.get(chave);
      if (dono && dono.id !== item.id) return `O código ${normalizarCodigo(c)} está em "${dono.nome}" e em "${item.nome}".`;
      donos.set(chave, { id: item.id, nome: item.nome });
    }
  }
  for (const item of itens) {
    const chave = chaveCodigo(item.sku);
    if (!chave) continue;
    const dono = donos.get(chave);
    if (dono && dono.id !== item.id) return `O SKU ${normalizarCodigo(item.sku)} de "${item.nome}" é código de barras de "${dono.nome}".`;
  }
  return null;
}

export interface CodigoPdv {
  produto_id: string;
  codigo: string;
  tipo: "barras" | "sku";
}

/** Índice para o PDV: chave do código → produto. Código de barras vale antes do SKU. */
export function indiceCodigos(linhas: CodigoPdv[]): Map<string, string> {
  const indice = new Map<string, string>();
  for (const l of linhas) if (l.tipo === "barras") indice.set(chaveCodigo(l.codigo), l.produto_id);
  for (const l of linhas) {
    const chave = chaveCodigo(l.codigo);
    if (l.tipo === "sku" && chave && !indice.has(chave)) indice.set(chave, l.produto_id);
  }
  return indice;
}

/** Produto do código bipado/digitado (comparação exata), ou null. */
export function produtoDoCodigo(indice: Map<string, string>, texto: string): string | null {
  const chave = chaveCodigo(texto);
  return chave ? indice.get(chave) ?? null : null;
}

/** Texto extra da busca por nome: todos os códigos de cada produto. */
export function codigosPorProduto(linhas: CodigoPdv[]): Map<string, string> {
  const mapa = new Map<string, string>();
  for (const l of linhas) mapa.set(l.produto_id, `${mapa.get(l.produto_id) ?? ""} ${l.codigo}`.trim());
  return mapa;
}

/** Parece um código bipado (sem espaços, com algum dígito)? Usado para avisar "não encontrado". */
export function pareceCodigo(texto: string): boolean {
  const t = normalizarCodigo(texto);
  return t.length >= 3 && !/\s/.test(t) && /\d/.test(t);
}
