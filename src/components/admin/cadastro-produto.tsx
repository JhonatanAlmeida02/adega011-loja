"use client";

import { modoVisibilidade, type Visibilidade } from "@/lib/visibilidade";
import { SeletorVisibilidade } from "./visibilidade-produto";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, Check, ImagePlus, Plus, Trash2 } from "lucide-react";
import { Tabs } from "radix-ui";
import { toast } from "sonner";
import { supabaseNavegador } from "@/lib/supabase/navegador";
import { ordenarArvore, rotuloCategoria } from "@/lib/categorias";
import { fotosAusentes, removerImagem, useUploadsPendentes } from "@/lib/admin/imagens";
import { revalidarLoja } from "@/app/admin/acoes";
import type { Categoria, Produto } from "@/lib/tipos";
import { centavosParaCampo, cn, formatarPreco, paraCentavos } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Campo, Input, Select, Textarea } from "@/components/ui/campos";
import { EditorKit, type ComponenteKit } from "./editor-kit";
import { EditorAdicionais } from "./editor-adicionais";
import { Carregando, UploadImagem } from "./ui";
import { MiniaturaProduto } from "./miniatura-produto";
import { VincularProdutoVariacao } from "./vincular-produto-variacao";
import { EditorCodigosBarras } from "./codigos-barras";
import { conflitoNoCadastro } from "@/lib/codigos-barras";

type Rascunho = Omit<Produto, "preco"> & { preco: string };
interface DadosCadastro { produto: Produto; categorias: Categoria[]; bases: Produto[]; componentes: ComponenteKit[]; variacoes: Produto[]; custos: Record<string, number>; codigos: Record<string, string>; barras: Record<string, string[]>; codigoPai: string; marcas: string[] }

/** Custo cadastrado e margem sobre o preço digitado. */
function resumoCusto(preco: string, custo: number | undefined): { valor: string; detalhe: string; curto: string; prejuizo: boolean } {
  if (custo == null) return { valor: "—", detalhe: "Sem custo cadastrado", curto: "sem custo", prejuizo: false };
  const venda = paraCentavos(preco);
  if (!venda) return { valor: centavosParaCampo(custo), detalhe: "Informe o preço para ver a margem", curto: "sem preço", prejuizo: false };
  const lucro = venda - custo;
  const margem = Math.round((lucro / venda) * 1000) / 10;
  const pct = `${margem.toLocaleString("pt-BR")}%`;
  return {
    valor: centavosParaCampo(custo),
    detalhe: `${lucro >= 0 ? "Lucro" : "Prejuízo"} ${formatarPreco(Math.abs(lucro))} · margem ${pct}`,
    curto: `${lucro >= 0 ? "+" : "−"}${formatarPreco(Math.abs(lucro))} · ${pct}`,
    prejuizo: lucro < 0,
  };
}
interface VariacaoRascunho { foto_url: string | null; id: string; nome: string; codigo: string; barras: string[]; preco: string; promo?: string; volume_unidade: number; unidades_pacote: number; ativo: boolean; visibilidade?: Visibilidade; disponivel: boolean; estoque: number; existente: boolean; vinculadoAgora?: boolean }

function custoInvalido(valor: string): boolean {
  const centavos = paraCentavos(valor);
  return !!valor.trim() && (centavos === null || centavos > 2147483647);
}

export function CadastroProduto({ produtoId }: { produtoId?: string }) {
  const params = useSearchParams();
  const categoriaInicial = params.get("categoria");
  const [dados, setDados] = useState<DadosCadastro | null>(null);
  const [erro, setErro] = useState("");
  const router = useRouter();

  useEffect(() => {
    let ativo = true;
    const sb = supabaseNavegador();
    Promise.all([
      sb.from("categorias").select("*").order("ordem"),
      sb.from("produtos").select("*").eq("eh_kit", false).eq("controla_estoque", true).order("nome"),
      produtoId ? sb.from("produtos").select("*").eq("id", produtoId).maybeSingle() : Promise.resolve({ data: null, error: null }),
      produtoId ? sb.from("kit_componentes").select("componente_id,quantidade").eq("kit_id", produtoId) : Promise.resolve({ data: [], error: null }),
      sb.from("marcas").select("nome").order("nome"),
    ]).then(async ([categorias, bases, produto, componentes, marcas]) => {
      if (!ativo) return;
      const falha = categorias.error ?? bases.error ?? produto.error ?? componentes.error ?? marcas.error;
      if (falha) return setErro(`Não foi possível carregar o cadastro: ${falha.message}`);
      if (produtoId && !produto.data) return setErro("Produto não encontrado.");
      const cats = (categorias.data ?? []) as Categoria[];
      const novo: Produto = {
        id: crypto.randomUUID(), nome: "", descricao: "", preco: 0, foto_url: null,
        categoria_id: cats.find((c) => c.id === categoriaInicial)?.id ?? cats[0]?.id ?? null,
        destaque: false, disponivel: true, ativo: true, ordem: 0, controla_estoque: false,
        estoque: 0, eh_kit: false, unidade_estoque: "un", volume_unidade: 1, unidades_pacote: 1, vende_pacote: false,
      };
      let variacoes: Produto[] = [];
      if (produto.data?.familia_id) {
        const grupo = await sb.from("produtos").select("*").eq("familia_id", produto.data.familia_id).order("ordem").order("nome");
        if (!ativo) return;
        if (grupo.error) return setErro(`Não foi possível carregar as variações: ${grupo.error.message}`);
        variacoes = (grupo.data ?? []) as Produto[];
      }
      // SKU e custo de cada item (planilha importada ou cadastro; só administradores leem)
      const ids = [produtoId, ...variacoes.map((v) => v.id)].filter((x): x is string => !!x);
      const custos: Record<string, number> = {};
      const codigos: Record<string, string> = {};
      const barras: Record<string, string[]> = {};
      let codigoPai = "";
      if (ids.length) {
        const c = await sb.from("produto_importacao").select("produto_id,custo,codigo,codigo_pai").in("produto_id", ids);
        if (!ativo) return;
        if (c.error) return setErro(`Não foi possível carregar os custos: ${c.error.message}`);
        for (const linha of (c.data ?? []) as { produto_id: string; custo: number | null; codigo: string | null; codigo_pai: string | null }[]) {
          if (linha.custo != null) custos[linha.produto_id] = linha.custo;
          if (linha.codigo) codigos[linha.produto_id] = linha.codigo;
          if (linha.codigo_pai && !codigoPai) codigoPai = linha.codigo_pai;
        }
        // Códigos de barras de cada item (vários por produto)
        const b = await sb.from("produto_codigos_barras").select("produto_id,codigo").in("produto_id", ids).order("ordem");
        if (!ativo) return;
        if (b.error) return setErro(`Não foi possível carregar os códigos de barras: ${b.error.message}`);
        for (const linha of (b.data ?? []) as { produto_id: string; codigo: string }[]) (barras[linha.produto_id] ??= []).push(linha.codigo);
      }
      setDados({ variacoes, custos, codigos, barras, codigoPai, marcas: ((marcas.data ?? []) as { nome: string }[]).map((m) => m.nome), produto: (produto.data as Produto | null) ?? novo, categorias: cats,
        bases: ((bases.data ?? []) as Produto[]).filter((p) => p.id !== produtoId),
        componentes: (componentes.data ?? []) as ComponenteKit[] });
    }).catch(() => { if (ativo) setErro("Sem conexão para carregar o cadastro. Tente novamente."); });
    return () => { ativo = false; };
  }, [produtoId, categoriaInicial]);

  if (erro) return <div className="space-y-4"><p role="alert" className="text-perigo">{erro}</p><Button variant="suave" onClick={() => router.push("/admin/produtos")}>Voltar para produtos</Button></div>;
  if (!dados) return <Carregando texto="Carregando cadastro…" />;
  return <Formulario key={dados.produto.id} dados={dados} existente={!!produtoId} />;
}

function Formulario({ dados, existente }: { dados: DadosCadastro; existente: boolean }) {
  const novoInsumo = !existente && dados.categorias.some((c) => c.id === dados.produto.categoria_id && ["insumos", "consumo-proprio"].includes(c.slug));
  const [f, setF] = useState<Rascunho>({ ...dados.produto, ...(novoInsumo ? { consumo_proprio: true, visibilidade: "oculto", ativo: false } as const : {}), preco: existente && !dados.produto.preco_pendente ? centavosParaCampo(dados.produto.preco_de ?? dados.produto.preco) : "", nome: dados.produto.familia_nome || dados.produto.nome });
  // Promoção: vazio = sem promoção; o preço acima é o normal
  const [promo, setPromo] = useState(dados.produto.preco_de && !dados.produto.familia_id ? centavosParaCampo(dados.produto.preco) : "");
  const [comVariacoes, setComVariacoes] = useState(!!dados.produto.familia_id);
  const [atributo, setAtributo] = useState(dados.produto.variacao_atributo ?? "Sabor");
  // SKU do produto simples/kit; com variações, é o SKU do produto (cada variação tem o seu)
  const [sku, setSku] = useState(dados.produto.familia_id ? dados.codigoPai : dados.codigos[dados.produto.id] ?? "");
  // Códigos de barras do produto simples/kit; com variações, cada variação tem os seus
  const [barras, setBarras] = useState<string[]>(dados.produto.familia_id ? [] : dados.barras[dados.produto.id] ?? []);
  const [variacoes, setVariacoes] = useState<VariacaoRascunho[]>(dados.variacoes.map((p) => ({
    foto_url: p.foto_url, id: p.id, nome: p.variacao_nome ?? "", codigo: dados.codigos[p.id] ?? "", barras: dados.barras[p.id] ?? [], preco: p.preco_pendente ? "" : centavosParaCampo(p.preco_de ?? p.preco), promo: p.preco_de ? centavosParaCampo(p.preco) : "", volume_unidade: p.volume_unidade ?? 1, unidades_pacote: p.unidades_pacote ?? 1,
    ativo: p.ativo, visibilidade: modoVisibilidade(p), disponivel: p.disponivel, estoque: p.estoque, existente: true,
  })));
  const alterarVariacao = (id: string, campos: Partial<VariacaoRascunho>) => setVariacoes((vs) => vs.map((v) => v.id === id ? { ...v, ...campos } : v));
  const [fotoVariacaoId, setFotoVariacaoId] = useState(dados.variacoes[0]?.id ?? "");
  const [custosVinculados, setCustosVinculados] = useState<Record<string, number>>({});
  const [custosEditados, setCustosEditados] = useState<Record<string, string>>({});
  const valorCusto = (id: string) => {
    const custo = dados.custos[id] ?? custosVinculados[id];
    return custosEditados[id] ?? (custo == null ? "" : centavosParaCampo(custo));
  };
  const alterarCusto = (id: string, valor: string) => setCustosEditados((c) => ({ ...c, [id]: valor.replace(/[^\d,.-]/g, "") }));
  const fotoVariacao = variacoes.find((v) => v.id === fotoVariacaoId) ?? variacoes[0];
  const [componentes, setComponentes] = useState(dados.componentes);
  const custoKit = useCustoKitPrevia(f.id, componentes, !!f.eh_kit);
  const [aba, setAba] = useState("gerais");
  const [erros, setErros] = useState<Record<string, string | undefined>>({});
  const [salvando, setSalvando] = useState(false);
  const uploads = useUploadsPendentes();
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const emSalvar = useRef(false);
  const montado = useRef(true);
  const set = <K extends keyof Rascunho>(k: K, v: Rascunho[K]) => setF((x) => ({ ...x, [k]: v }));
  const marcarConsumo = (valor: boolean) => {
    set("consumo_proprio", valor);
    if (valor) {
      set("visibilidade", "oculto"); set("ativo", false);
      setVariacoes((vs) => vs.map((v) => ({ ...v, visibilidade: "oculto", ativo: false })));
    }
  };

  const vincularProduto = (p: Produto) => {
    if (variacoes.length >= 50 || variacoes.some((v) => v.id === p.id)) return;
    const prefixo = f.nome.trim().toLocaleUpperCase();
    const nome = prefixo && p.nome.toLocaleUpperCase().startsWith(`${prefixo} `)
      ? p.nome.slice(prefixo.length).replace(/^[\s·–-]+/, "") : p.nome;
    setVariacoes((vs) => vs.some((v) => v.id === p.id) ? vs : [...vs.filter((v) => v.id !== f.id || v.existente || v.nome.trim() || v.preco || v.foto_url), {
      id: p.id, nome: nome.slice(0, 35), codigo: "", barras: [], foto_url: p.foto_url,
      preco: p.preco_pendente ? "" : centavosParaCampo(p.preco), volume_unidade: p.volume_unidade ?? 1,
      unidades_pacote: p.unidades_pacote ?? 1, ativo: p.ativo, visibilidade: modoVisibilidade(p), disponivel: p.disponivel,
      estoque: p.estoque, existente: true, vinculadoAgora: true,
    }]);
    void supabaseNavegador().from("produto_importacao").select("custo,codigo").eq("produto_id", p.id).maybeSingle().then(({ data }) => {
      if (!montado.current || !data) return;
      if (data.custo != null) setCustosVinculados((c) => ({ ...c, [p.id]: data.custo }));
      // O SKU do produto vinculado vira o SKU da variação (se ainda não digitaram outro)
      if (data.codigo) setVariacoes((vs) => vs.map((v) => v.id === p.id && !v.codigo ? { ...v, codigo: data.codigo } : v));
    });
    // Os códigos de barras do produto vinculado vêm junto
    void supabaseNavegador().from("produto_codigos_barras").select("codigo").eq("produto_id", p.id).order("ordem").then(({ data }) => {
      if (!montado.current || !data?.length) return;
      setVariacoes((vs) => vs.map((v) => v.id === p.id && !v.barras.length ? { ...v, barras: data.map((d) => d.codigo as string) } : v));
    });
    toast.success("Produto vinculado à grade. Defina o nome da variação e salve o cadastro.");
  };

  // Sem apagar fotos aqui: o Next esconde a página ao navegar (o rascunho fica) e
  // a limpeza apagava as fotos ainda não salvas; ao voltar e salvar, o produto
  // ficava com o link de uma foto que não existe mais.
  useEffect(() => {
    montado.current = true;
    return () => { montado.current = false; };
  }, []);

  // Foto que sumiu do servidor: avisa e limpa o campo para enviar de novo
  const [fotosSumidas, setFotosSumidas] = useState<string[]>([]);
  const limparFotosAusentes = (ausentes: Set<string>) => {
    if (!ausentes.size) return [];
    const nomes: string[] = [];
    if (f.foto_url && ausentes.has(f.foto_url) && !comVariacoes) nomes.push(f.nome || "Produto");
    for (const v of variacoes) if (comVariacoes && v.foto_url && ausentes.has(v.foto_url)) nomes.push(v.nome || "Variação");
    setF((x) => (x.foto_url && ausentes.has(x.foto_url) ? { ...x, foto_url: null } : x));
    setVariacoes((vs) => vs.map((v) => (v.foto_url && ausentes.has(v.foto_url) ? { ...v, foto_url: null } : v)));
    setFotosSumidas(nomes);
    return nomes;
  };
  const conferiuFotos = useRef(false);
  useEffect(() => {
    if (conferiuFotos.current || !existente) return;
    conferiuFotos.current = true;
    void fotosAusentes([dados.produto.foto_url, ...dados.variacoes.map((v) => v.foto_url)]).then((ausentes) => {
      if (montado.current) limparFotosAusentes(ausentes);
    });
    // Só na abertura do cadastro
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const enviar = async (e: React.FormEvent) => {
    e.preventDefault();
    if (emSalvar.current) return;
    const preco = paraCentavos(f.preco);
    const novos: Record<string, string> = {};
    const idsCadastro = new Set(comVariacoes ? variacoes.map((v) => v.id) : [f.id]);
    // Kit não tem custo digitado: é a soma dos componentes
    const custosParaSalvar = f.eh_kit ? [] : Object.entries(custosEditados).filter(([id]) => idsCadastro.has(id));
    if (custosParaSalvar.some(([, valor]) => custoInvalido(valor))) novos.custo = "Informe um custo válido, positivo ou zero.";
    if (!f.nome.trim()) novos.nome = "Informe o nome.";
    if (!comVariacoes && preco === null) novos.preco = "Informe um preço válido (ex.: 49,90).";
    const promoInvalida = (normal: string, valor?: string) => {
      if (!valor?.trim()) return false;
      const p = paraCentavos(valor); const n = paraCentavos(normal);
      return p === null || p < 1 || n === null || p >= n;
    };
    if (!comVariacoes && promoInvalida(f.preco, promo)) novos.promo = "O preço promocional precisa ser menor que o preço normal.";
    if (comVariacoes && variacoes.some((v) => promoInvalida(v.preco, v.promo))) novos.variacoes = "O preço promocional de cada variação precisa ser menor que o preço normal.";
    if (!comVariacoes && !f.eh_kit && f.unidade_estoque === "ml" && (!Number.isInteger(f.volume_unidade) || (f.volume_unidade ?? 0) < 1 || (f.volume_unidade ?? 0) > 1000000)) novos.volume = "Informe o volume inteiro consumido por venda em ml.";
    if (!f.eh_kit && f.unidade_estoque !== "ml" && (!Number.isInteger(f.unidades_pacote ?? 1) || (f.unidades_pacote ?? 1) < 1 || (f.unidades_pacote ?? 1) > 1000000)) novos.pacote = "Informe quantas unidades vêm no pacote (de 1 a 1.000.000).";
    if (sku.trim().length > 100) novos.sku = "O SKU pode ter até 100 caracteres.";
    if (!comVariacoes) { const c = conflitoNoCadastro([{ id: f.id, nome: f.nome.trim() || "Produto", sku, codigos: barras }]); if (c) novos.barras = c; }
    if (f.eh_kit && (componentes.some((l) => !l.componente_id || !Number.isInteger(l.quantidade) || l.quantidade < 1 || l.quantidade > 1000000))) novos.kit = "Selecione os componentes e informe o consumo de cada um.";
    if (comVariacoes) {
      if (!f.nome.trim() || f.nome.trim().length > 60) novos.nome = "Informe o nome do produto (até 60 caracteres).";
      if (!atributo.trim()) novos.variacoes = "Informe o tipo da variação: sabor, tamanho…";
      if (!variacoes.length || variacoes.some((v) => !v.nome.trim() || v.nome.trim().length > 35 || paraCentavos(v.preco) === null || (f.unidade_estoque === "ml" && (!Number.isInteger(v.volume_unidade) || v.volume_unidade < 1 || v.volume_unidade > 1000000)))) novos.variacoes = "Preencha o nome, preço e volume válido de cada variação.";
      if (f.unidade_estoque !== "ml" && variacoes.some((v) => !Number.isInteger(v.unidades_pacote) || v.unidades_pacote < 1 || v.unidades_pacote > 1000000)) novos.variacoes = "Informe uma quantidade válida de unidades por pacote para cada variação.";
      if (new Set(variacoes.map((v) => v.nome.trim().toLocaleLowerCase())).size !== variacoes.length) novos.variacoes = "Use nomes diferentes para as variações.";
      const skus = variacoes.map((v) => v.codigo.trim().toLocaleLowerCase()).filter(Boolean);
      if (new Set(skus).size !== skus.length) novos.variacoes = "Use um SKU diferente em cada variação.";
      if (variacoes.some((v) => v.codigo.trim().length > 100)) novos.variacoes = "O SKU pode ter até 100 caracteres.";
      const conflito = conflitoNoCadastro(variacoes.map((v, i) => ({ id: v.id, nome: v.nome.trim() || `Variação ${i + 1}`, sku: v.codigo, codigos: v.barras })));
      if (conflito) novos.barras = conflito;
    }
    setErros(novos);
    if (Object.keys(novos).length) {
      setAba(novos.barras ? (comVariacoes ? "variacoes" : "gerais") : novos.nome || novos.sku || novos.preco || novos.promo || novos.volume || novos.pacote ? "gerais" : novos.variacoes || novos.custo && comVariacoes ? "variacoes" : novos.kit ? "composicao" : "gerais");
      requestAnimationFrame(() => formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]:not([type="hidden"])')?.focus());
      toast.error("Confira os campos destacados."); return;
    }
    emSalvar.current = true; setSalvando(true);
    try {
      // Nunca grava o link de uma foto que não existe mais no servidor
      const sumidas = limparFotosAusentes(await fotosAusentes(comVariacoes ? variacoes.map((v) => v.foto_url) : [f.foto_url]));
      if (sumidas.length) {
        setAba("fotos");
        toast.error("Algumas fotos não estão mais no servidor. Envie de novo e salve.");
        return;
      }
      const p_dados = { categoria_id: f.categoria_id, nome: f.nome.trim(), descricao: f.descricao.trim(), preco,
        foto_url: f.foto_url, destaque: f.destaque, disponivel: f.disponivel, ativo: modoVisibilidade(f) !== "oculto",
        visibilidade: modoVisibilidade(f), consumo_proprio: !!f.consumo_proprio,
        controla_estoque: f.controla_estoque, eh_kit: !!f.eh_kit,
        unidade_estoque: f.unidade_estoque ?? "un", volume_unidade: f.volume_unidade ?? 1, unidades_pacote: f.unidades_pacote ?? 1, vende_pacote: !!f.vende_pacote, codigo: sku.trim(),
        marca: (f.marca ?? "").replace(/\s+/g, " ").trim(),
        ...(comVariacoes ? {} : { preco_promocional: promo.trim() ? paraCentavos(promo) : null, codigos_barras: barras }) };
      const sb = supabaseNavegador();
      const { data, error } = await sb.rpc("salvar_cadastro_produto", {
        p_id: f.id, p_dados, p_componentes: f.eh_kit ? componentes : [],
        p_familia: comVariacoes ? f.familia_id ?? f.id : null,
        p_atributo: atributo.trim(),
        p_variacoes: comVariacoes ? variacoes.map((v) => ({ id: v.id, foto_url: v.foto_url, nome: v.nome.trim(), codigo: v.codigo.trim(), codigos_barras: v.barras, preco: paraCentavos(v.preco), preco_promocional: v.promo?.trim() ? paraCentavos(v.promo) : null, volume_unidade: v.volume_unidade, unidades_pacote: v.unidades_pacote, ativo: modoVisibilidade(v) !== "oculto", visibilidade: modoVisibilidade(v), disponivel: v.disponivel })) : [],
        p_custos: custosParaSalvar.map(([produto_id, valor]) => ({ produto_id, custo: valor.trim() ? paraCentavos(valor) : null })),
      });
      if (error || !data) { setErros({ geral: error?.message ?? "Não foi possível salvar." }); return; }
      setFotosSumidas([]);
      uploads.concluir(comVariacoes ? variacoes.map((v) => v.foto_url) : f.foto_url);
      if (existente && !dados.produto.familia_id && !comVariacoes && dados.produto.foto_url && dados.produto.foto_url !== f.foto_url) void removerImagem(dados.produto.foto_url);
      await revalidarLoja().catch(() => null);
      toast.success(existente ? "Produto atualizado" : "Produto criado");
      router.push("/admin/produtos"); router.refresh();
    } catch {
      setErros({ geral: "Falha de conexão. Seus dados continuam aqui; tente salvar novamente." });
    } finally {
      emSalvar.current = false;
      if (montado.current) setSalvando(false);
    }
  };

  const tipoAtual = comVariacoes ? "Com variações" : f.eh_kit ? "Kit / fardo / copão" : "Produto simples";
  const abas = [
    { id: "gerais", nome: "Dados gerais" },
    ...(comVariacoes ? [{ id: "variacoes", nome: "Variações" }] : []),
    ...(f.eh_kit ? [{ id: "composicao", nome: "Composição" }] : []),
    { id: "fotos", nome: "Fotos" },
    ...(existente ? [{ id: "adicionais", nome: "Adicionais" }] : []),
  ];
  const painel = "cadastro-painel space-y-5 data-[state=inactive]:hidden";
  const fotoCabecalho = comVariacoes ? variacoes.find((v) => v.foto_url)?.foto_url ?? null : f.foto_url;

  return <form ref={formRef} onSubmit={enviar} noValidate data-testid="cadastro-produto" className="cadastro-erp mx-auto min-w-0 max-w-[1120px] text-sm">
    <div className="mb-5 flex items-center gap-2 text-xs text-suave">
      <button type="button" className="cursor-pointer hover:text-rosa-texto" disabled={salvando} onClick={() => router.push("/admin/produtos")}>Produtos</button>
      <span aria-hidden>/</span><span>{existente ? "Editar cadastro" : "Novo cadastro"}</span>
    </div>
    <header className="mb-5 flex flex-wrap items-center justify-between gap-3">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <Button type="button" variant="suave" size="icone-sm" disabled={salvando} aria-label="Voltar para produtos" onClick={() => router.push("/admin/produtos")}><ArrowLeft /></Button>
        <MiniaturaProduto foto={fotoCabecalho} tamanho={40} />
        <div className="min-w-0"><h1 className="truncate text-lg font-semibold" title={f.nome}>{f.nome.trim() || (existente ? "Editar produto" : "Novo produto")}</h1><p className="mt-0.5 text-xs text-suave">{tipoAtual} · {existente ? "Editar produto" : "Novo produto"}</p></div>
      </div>
      <Button type="submit" size="sm" className="rounded-lg shadow-none" disabled={salvando}><Check />{salvando ? "Salvando…" : "Salvar produto"}</Button>
    </header>
    {fotosSumidas.length > 0 && <p role="alert" className="mb-4 rounded-lg border border-amarelo/40 bg-amarelo/10 px-3 py-2 text-sm text-amarelo-texto">
      A foto não está mais no servidor e não aparece na loja: <strong>{fotosSumidas.join(", ")}</strong>. Envie a foto de novo na aba Fotos e salve.
    </p>}
    {erros.geral && <p role="alert" className="mb-4 rounded-lg border border-perigo/40 bg-perigo/10 px-3 py-2 text-sm text-perigo">{erros.geral}</p>}
    <fieldset disabled={salvando} className="min-w-0">
      <legend className="sr-only">Cadastro do produto</legend>
      <Tabs.Root value={aba} onValueChange={setAba}>
        <div className="mb-5 overflow-x-auto border-b border-borda">
          <Tabs.List aria-label="Seções do cadastro" className="flex min-w-max gap-5">
            {abas.map((a) => <Tabs.Trigger key={a.id} value={a.id} aria-label={a.nome} disabled={salvando} className="cursor-pointer border-b-2 border-transparent px-0.5 py-3 text-[13px] text-suave outline-none transition-colors hover:text-texto focus-visible:ring-2 focus-visible:ring-rosa data-[state=active]:border-rosa data-[state=active]:font-medium data-[state=active]:text-rosa-texto">{a.nome}{a.id === "variacoes" && <span className="ml-1.5 rounded bg-rosa/10 px-1.5 py-0.5 text-[10px] text-rosa-texto">{variacoes.length}</span>}</Tabs.Trigger>)}
          </Tabs.List>
        </div>

        <Tabs.Content value="gerais" forceMount className={painel}>
          <div><h2 className="font-semibold">Dados do produto</h2><p className="mt-1 text-xs text-suave">Informações principais para o cadastro e a venda.</p></div>
          {dados.produto.preco_pendente && <p role="status" className="rounded-lg border border-amarelo/30 bg-amarelo/5 px-3 py-2 text-xs text-amarelo-texto">Preço não informado na importação. Preencha o preço para concluir este cadastro.</p>}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <div className="sm:col-span-2 lg:col-span-2"><Campo label="Nome" htmlFor="p-nome" erro={erros.nome}><Input id="p-nome" value={f.nome} onChange={(e) => set("nome", e.target.value)} maxLength={comVariacoes ? 60 : 100} aria-invalid={!!erros.nome} /></Campo></div>
            <Campo label="Tipo de produto" htmlFor="p-tipo"><Select id="p-tipo" disabled={!!f.familia_id} value={comVariacoes ? "variacoes" : f.eh_kit ? "kit" : "simples"} onChange={(e) => {
              const tipo = e.target.value; const kit = tipo === "kit";
              setComVariacoes(tipo === "variacoes"); set("eh_kit", kit);
              // O SKU acompanha o item: do produto simples vai para a 1ª variação e volta
              if (tipo === "variacoes" && !comVariacoes) { setVariacoes((vs) => vs.length ? vs : [{ foto_url: f.foto_url, id: f.id, nome: "", codigo: sku, barras, preco: f.preco, promo, volume_unidade: f.volume_unidade ?? 1, unidades_pacote: f.unidades_pacote ?? 1, ativo: f.ativo, disponivel: f.disponivel, estoque: f.estoque, existente }]); if (!variacoes.length) { setSku(""); setBarras([]); } }
              if (tipo !== "variacoes" && comVariacoes && !sku && variacoes.length === 1) setSku(variacoes[0].codigo);
              if (tipo !== "variacoes" && comVariacoes && !barras.length && variacoes.length === 1) setBarras(variacoes[0].barras);
              if (kit && !componentes.length) setComponentes([{ componente_id: "", quantidade: 1 }]);
            }}><option value="simples">Produto simples</option><option value="variacoes">Produto com variações</option><option value="kit">Kit / fardo / copão</option></Select></Campo>
            <Campo label="Categoria" htmlFor="p-cat"><Select id="p-cat" value={f.categoria_id ?? ""} onChange={(e) => { set("categoria_id", e.target.value || null); if (dados.categorias.some((c) => c.id === e.target.value && ["insumos", "consumo-proprio"].includes(c.slug))) marcarConsumo(true); }}><option value="">Sem categoria</option>{ordenarArvore(dados.categorias).map((c) => <option key={c.id} value={c.id}>{rotuloCategoria(c, dados.categorias)}</option>)}</Select></Campo>
            <Campo label="Marca" htmlFor="p-marca" erro={erros.marca} ajuda={comVariacoes ? "Vale para todas as variações." : "Opcional. Escolha uma da lista ou digite uma nova."}>
              <Input id="p-marca" list="p-marcas" value={f.marca ?? ""} onChange={(e) => set("marca", e.target.value)} maxLength={60} autoComplete="off" placeholder="Ex.: Baly" aria-invalid={!!erros.marca} />
              <datalist id="p-marcas">{dados.marcas.map((m) => <option key={m} value={m} />)}</datalist>
            </Campo>
            <Campo label={comVariacoes ? "SKU do produto" : "SKU (código)"} htmlFor="p-sku" erro={erros.sku} ajuda={comVariacoes ? "Código geral. Cada variação tem o seu SKU na aba Variações." : "Opcional. Código interno para achar o produto na busca."}><Input id="p-sku" value={sku} onChange={(e) => setSku(e.target.value)} maxLength={100} autoComplete="off" spellCheck={false} className="font-mono" aria-invalid={!!erros.sku} /></Campo>
            {!comVariacoes && <Campo label="Códigos de barras" htmlFor="p-barras" erro={erros.barras} ajuda="Opcional. Bipe com o leitor ou digite e tecle Enter. Um produto pode ter vários (unidade, fardo, fornecedor…). No PDV, bipar qualquer um deles ou o SKU acha o produto." className="sm:col-span-2 lg:col-span-3"><EditorCodigosBarras id="p-barras" rotulo="Códigos de barras do produto" valor={barras} onChange={setBarras} /></Campo>}
            {!comVariacoes && <Campo label="Preço (R$)" htmlFor="p-preco" erro={erros.preco}><Input id="p-preco" inputMode="decimal" placeholder="0,00" value={f.preco} onChange={(e) => set("preco", e.target.value.replace(/[^\d,.]/g, ""))} aria-invalid={!!erros.preco} /></Campo>}
            {!comVariacoes && <Campo label="Preço promocional (R$)" htmlFor="p-promo" erro={erros.promo} ajuda="Opcional. Vazio = sem promoção. É o valor cobrado no site e no PDV."><Input id="p-promo" inputMode="decimal" placeholder="—" value={promo} onChange={(e) => setPromo(e.target.value.replace(/[^\d,.]/g, ""))} aria-invalid={!!erros.promo} className="font-mono" /></Campo>}
            {!comVariacoes && f.eh_kit && <CampoCustoKit preco={promo.trim() || f.preco} custo={custoKit} onVerComposicao={() => setAba("composicao")} />}
            {!comVariacoes && !f.eh_kit && (() => {
              const c = resumoCusto(promo.trim() || f.preco, paraCentavos(valorCusto(f.id)) ?? undefined);
              return <Campo label="Custo (R$)" htmlFor="p-custo" erro={erros.custo} ajuda={c.detalhe} className={c.prejuizo ? "[&_p]:text-perigo" : undefined}><Input id="p-custo" inputMode="decimal" placeholder="0,00" maxLength={16} value={valorCusto(f.id)} onChange={(e) => alterarCusto(f.id, e.target.value)} aria-invalid={!!erros.custo} className="font-mono" /></Campo>;
            })()}
          </div>
          <Campo label="Descrição" htmlFor="p-desc" ajuda={`${f.descricao.length}/500 caracteres`}><Textarea id="p-desc" value={f.descricao} onChange={(e) => set("descricao", e.target.value)} maxLength={500} rows={3} /></Campo>
          <div className="flex flex-wrap items-center gap-x-7 gap-y-3 border-t border-borda pt-4">
            {!comVariacoes && <><SeletorVisibilidade valor={modoVisibilidade(f)} onChange={(v) => { set("visibilidade", v); set("ativo", v !== "oculto"); }} /><OpcaoCadastro rotulo="Disponível para venda" checked={f.disponivel} onChange={(v) => set("disponivel", v)} /></>}
            <OpcaoCadastro rotulo="Consumo próprio / insumo" checked={!!f.consumo_proprio} onChange={marcarConsumo} />
            <OpcaoCadastro rotulo="Destaque" checked={f.destaque} onChange={(v) => set("destaque", v)} />
          </div>
          <p className="text-xs text-suave">Automático: aparece quando há saldo para vender. Sempre visível permite exibir como esgotado. Consumo próprio começa oculto; você pode alterar a visibilidade.</p>
        <section aria-label="Controle de estoque" className="space-y-4 border-t border-borda pt-5">
          <div><h2 className="font-semibold">Controle de estoque</h2><p className="mt-1 text-xs text-suave">Unidades, volume e saldo do produto.</p></div>
          {f.eh_kit ? <div className="rounded-lg border border-borda bg-superficie px-4 py-3 text-suave">O saldo deste kit é calculado pelos componentes. Faça as entradas nos produtos simples, na tela Estoque.</div> : <>
            {comVariacoes ? <p className="text-xs text-suave">Cada variação tem seu próprio saldo. Consulte as quantidades na aba Variações.</p> : <OpcaoCadastro rotulo="Controlar estoque" checked={f.controla_estoque} onChange={(v) => set("controla_estoque", v)} />}
            <div className="grid max-w-2xl gap-4 sm:grid-cols-2">
              <Campo label="Unidade do estoque" htmlFor="p-unidade" ajuda="Defina antes de lançar o saldo."><Select id="p-unidade" value={f.unidade_estoque ?? "un"} onChange={(e) => { set("unidade_estoque", e.target.value as "un" | "ml"); if (e.target.value === "ml") set("vende_pacote", false); }}><option value="un">UN · Unidade (folha, lata, peça)</option><option value="ml">Mililitros (ml)</option></Select></Campo>
              {f.unidade_estoque !== "ml" && <Campo label="Unidade de venda" htmlFor="p-venda" ajuda="O preço cadastrado corresponde à unidade escolhida."><Select id="p-venda" value={f.vende_pacote ? "pacote" : "avulsa"} onChange={(e) => set("vende_pacote", e.target.value === "pacote")}><option value="avulsa">UN · Unidade avulsa</option><option value="pacote">PCT · Pacote completo</option></Select></Campo>}
              {f.unidade_estoque !== "ml" && <Campo label="Unidades por pacote" htmlFor="p-pacote" erro={erros.pacote} ajuda={comVariacoes ? "Aplicado à grade; você pode ajustar cada variação depois." : "Ex.: 50 folhas por pacote. Use 1 para entradas somente avulsas."}><Input id="p-pacote" type="number" min={1} max={1000000} step={1} value={f.unidades_pacote ?? 1} onChange={(e) => { const quantidade = Number(e.target.value); set("unidades_pacote", quantidade); if (comVariacoes) setVariacoes((vs) => vs.map((v) => ({ ...v, unidades_pacote: quantidade }))); }} aria-invalid={!!erros.pacote} /></Campo>}
              {!comVariacoes && f.unidade_estoque === "ml" && <Campo label="Volume por venda (ml)" htmlFor="p-volume" erro={erros.volume} ajuda="1 litro = 1.000 ml. Garrafa de 900 ml = 900."><Input id="p-volume" type="number" min={1} max={1000000} value={f.volume_unidade ?? 1} onChange={(e) => set("volume_unidade", Number(e.target.value))} aria-invalid={!!erros.volume} /></Campo>}
            </div>
            {f.unidade_estoque !== "ml" && (f.unidades_pacote ?? 1) > 1 && <p className="text-xs text-rosa-texto">1 pacote = {f.unidades_pacote} UN. {f.vende_pacote ? `Cada venda deste produto baixa ${f.unidades_pacote} UN.` : "Cada venda deste produto baixa 1 UN."} Na entrada, escolha pacotes ou unidades avulsas.</p>}
            {f.unidade_estoque === "ml" && !comVariacoes && <p className="text-xs text-rosa-texto">Cada venda baixa {f.volume_unidade ?? 1} ml do saldo.</p>}
            {!comVariacoes && <div className="inline-flex items-baseline gap-3 rounded-lg border border-borda bg-superficie px-4 py-3"><span className="text-xs text-suave">Saldo atual</span><strong className="font-mono text-lg font-medium">{f.estoque} <span className="text-xs font-normal text-suave">{f.unidade_estoque ?? "un"}</span></strong></div>}
            <p className="text-xs text-suave">Entradas e ajustes são feitos em Estoque. O cadastro preserva o saldo atual.</p>
          </>}
        </section>
        </Tabs.Content>

        {comVariacoes && <Tabs.Content value="variacoes" forceMount className={painel}>
          <div className="flex flex-wrap items-end justify-between gap-3"><div><h2 className="font-semibold">Variações do produto</h2><p className="mt-1 text-xs text-suave">Defina as opções e os preços de cada variação.</p></div><Button type="button" variant="suave" size="sm" disabled={variacoes.length >= 50} onClick={() => setVariacoes((vs) => [...vs, { foto_url: null, id: crypto.randomUUID(), nome: "", codigo: "", barras: [], preco: f.preco, volume_unidade: f.volume_unidade ?? 1, unidades_pacote: f.unidades_pacote ?? 1, ativo: true, disponivel: true, estoque: 0, existente: false }])}><Plus /> Adicionar variação</Button></div>
          <div className="max-w-xs"><Campo label="Tipo da variação" htmlFor="v-atributo" ajuda="Ex.: Sabor, Tamanho ou Sabor / tamanho."><Input id="v-atributo" maxLength={30} value={atributo} onChange={(e) => setAtributo(e.target.value)} /></Campo></div>
          {variacoes.length < 50 && <VincularProdutoVariacao excluidos={[f.id, ...variacoes.map((v) => v.id)].join(",")} unidade={f.unidade_estoque ?? "un"} vendePacote={!!f.vende_pacote} onVincular={vincularProduto} />}
          {erros.variacoes && <p role="alert" className="text-sm text-perigo">{erros.variacoes}</p>}
          {erros.custo && <p role="alert" className="text-sm text-perigo">{erros.custo}</p>}
          <div className="border-t border-borda pt-5"><h3 className="mb-3 font-medium">Grade de variações <span className="ml-1 text-xs font-normal text-suave">({variacoes.length})</span></h3>
            <div className="relative overflow-x-auto rounded-lg border border-borda">
              <table className="w-full min-w-[960px] border-collapse text-left text-[13px]">
                <thead className="bg-superficie-2 text-xs font-normal text-suave"><tr><th scope="col" className="w-16 px-3 py-2.5 font-medium">Foto</th><th scope="col" className="px-3 py-2.5 font-medium">Variação</th><th scope="col" className="w-44 px-3 py-2.5 font-medium">SKU</th><th scope="col" className="w-36 px-3 py-2.5 font-medium">Preço (R$)</th><th scope="col" className="w-36 px-3 py-2.5 font-medium">Promoção (R$)</th><th scope="col" className="w-40 px-3 py-2.5 font-medium">Custo (R$)</th>{f.unidade_estoque === "ml" && <th scope="col" className="w-32 px-3 py-2.5 font-medium">ml / venda</th>}{f.unidade_estoque !== "ml" && <th scope="col" className="w-28 px-3 py-2.5 font-medium">UN / pacote</th>}<th scope="col" className="w-24 px-3 py-2.5 text-right font-medium">Estoque</th><th scope="col" className="w-20 px-3 py-2.5 text-center font-medium">Visível</th><th scope="col" className="w-24 px-3 py-2.5 text-center font-medium">Disponível</th><th scope="col" className="w-12"><span className="sr-only">Ações</span></th></tr></thead>
                <tbody className="divide-y divide-borda">{variacoes.map((v, i) => <tr key={v.id} className="bg-superficie/40 hover:bg-superficie-2/60">
                  <td className="px-3 py-2"><button type="button" aria-label={`Foto de ${v.nome || `variação ${i + 1}`}`} onClick={() => { setFotoVariacaoId(v.id); setAba("fotos"); }} className="relative grid size-9 cursor-pointer place-items-center overflow-hidden rounded-lg border border-borda bg-superficie-2 text-suave hover:border-rosa hover:text-rosa-texto">{v.foto_url ? <Image src={v.foto_url} alt="" fill sizes="36px" className="object-cover" /> : <ImagePlus className="size-4" aria-hidden />}</button></td>
                  <td className="px-3 py-2"><Input id={`v-nome-${i}`} aria-label={`Nome da variação ${i + 1}`} maxLength={35} placeholder="Melancia, 269 ml…" value={v.nome} onChange={(e) => alterarVariacao(v.id, { nome: e.target.value })} aria-invalid={!!erros.variacoes && !v.nome.trim()} /></td>
                  <td className="px-3 py-2"><Input id={`v-sku-${i}`} aria-label={`SKU da variação ${i + 1}`} maxLength={100} autoComplete="off" spellCheck={false} className="font-mono" value={v.codigo} onChange={(e) => alterarVariacao(v.id, { codigo: e.target.value })} /></td>
                  <td className="px-3 py-2"><Input id={`v-preco-${i}`} aria-label={`Preço da variação ${i + 1} (R$)`} className="font-mono" inputMode="decimal" placeholder="0,00" value={v.preco} onChange={(e) => alterarVariacao(v.id, { preco: e.target.value.replace(/[^\d,.]/g, "") })} aria-invalid={!!erros.variacoes && paraCentavos(v.preco) === null} /></td>
                  <td className="px-3 py-2"><Input aria-label={`Preço promocional da variação ${v.nome || i + 1} (R$)`} title="Opcional. Vazio = sem promoção" className="font-mono" inputMode="decimal" placeholder="—" value={v.promo ?? ""} onChange={(e) => alterarVariacao(v.id, { promo: e.target.value.replace(/[^\d,.]/g, "") })} /></td>
                  <td className="px-3 py-2">{(() => {
                    const c = resumoCusto(v.promo?.trim() || v.preco, paraCentavos(valorCusto(v.id)) ?? undefined);
                    return <div title={c.detalhe}><Input aria-label={`Custo da variação ${i + 1} (R$)`} inputMode="decimal" placeholder="0,00" maxLength={16} value={valorCusto(v.id)} onChange={(e) => alterarCusto(v.id, e.target.value)} aria-invalid={!!erros.custo && custoInvalido(valorCusto(v.id))} className="font-mono" /><span className={cn("mt-1 block whitespace-nowrap text-[11px] leading-tight", c.prejuizo ? "text-perigo" : "text-suave")}>{c.curto}<span className="sr-only"> ({c.detalhe})</span></span></div>;
                  })()}</td>
                  {f.unidade_estoque === "ml" && <td className="px-3 py-2"><Input id={`v-volume-${i}`} aria-label={`Volume da variação ${i + 1} (ml)`} type="number" min={1} max={1000000} value={v.volume_unidade} onChange={(e) => alterarVariacao(v.id, { volume_unidade: Number(e.target.value) })} /></td>}
                  {f.unidade_estoque !== "ml" && <td className="px-3 py-2"><Input aria-label={`Unidades por pacote da variação ${i + 1}`} type="number" min={1} max={1000000} step={1} value={v.unidades_pacote} onChange={(e) => alterarVariacao(v.id, { unidades_pacote: Number(e.target.value) })} /></td>}
                  <td className="whitespace-nowrap px-3 py-2 text-right font-mono text-suave">{v.estoque} <span className="text-[11px]">{f.unidade_estoque ?? "un"}</span></td>
                  <td className="px-3 py-2"><SeletorVisibilidade valor={modoVisibilidade(v)} rotulo={`Visibilidade: ${v.nome || `variação ${i + 1}`}`} onChange={(visibilidade) => alterarVariacao(v.id, { visibilidade, ativo: visibilidade !== "oculto" })} /></td>
                  <td className="px-3 py-2"><OpcaoCadastro centralizada rotulo={`Disponível: ${v.nome || `variação ${i + 1}`}`} checked={v.disponivel} onChange={(disponivel) => alterarVariacao(v.id, { disponivel })} /></td>
                  <td className="px-2 py-2"><Button type="button" size="icone-sm" variant="fantasma" disabled={v.existente && !v.vinculadoAgora} title={v.vinculadoAgora ? "Retirar da grade sem excluir o produto" : v.existente ? "Desative a visibilidade para retirar esta opção da loja" : "Remover variação"} aria-label={`Remover variação ${i + 1}`} onClick={() => setVariacoes((vs) => vs.filter((x) => x.id !== v.id))}><Trash2 /></Button></td>
                </tr>)}</tbody>
              </table>
            </div>
            <p className="mt-3 text-xs text-suave">Entradas e ajustes de saldo na tela Estoque. Para retirar uma variação já cadastrada, desmarque Visível.</p>
          </div>
          <section aria-label="Códigos de barras das variações" className="border-t border-borda pt-5">
            <h3 className="font-medium">Códigos de barras</h3>
            <p className="mt-1 text-xs text-suave">Cada variação pode ter vários. Bipe com o leitor ou digite e tecle Enter. No PDV, bipar qualquer um deles ou o SKU da variação acha a variação.</p>
            {erros.barras && <p role="alert" className="mt-2 text-sm text-perigo">{erros.barras}</p>}
            <div className="mt-3 divide-y divide-borda rounded-lg border border-borda">
              {variacoes.map((v, i) => <div key={v.id} className="grid gap-2 px-3 py-3 sm:grid-cols-[minmax(140px,220px)_1fr] sm:items-start">
                <span className="pt-2 text-sm font-medium">{v.nome.trim() || `Variação ${i + 1}`}{v.codigo.trim() && <span className="block font-mono text-[11px] font-normal text-suave">SKU {v.codigo.trim()}</span>}</span>
                <EditorCodigosBarras compacto id={`v-barras-${i}`} rotulo={`Códigos de barras de ${v.nome.trim() || `variação ${i + 1}`}`} valor={v.barras} onChange={(codigos) => alterarVariacao(v.id, { barras: codigos })} />
              </div>)}
            </div>
          </section>
        </Tabs.Content>}

        {f.eh_kit && <Tabs.Content value="composicao" forceMount className={painel}>
          <div><h2 className="font-semibold">Composição do kit</h2><p className="mt-1 text-xs text-suave">Itens consumidos em cada unidade vendida.</p></div>
          {erros.kit && <p role="alert" className="text-sm text-perigo">{erros.kit}</p>}
          <div className="max-w-4xl"><EditorKit produtos={dados.bases} value={componentes} onChange={setComponentes} disabled={salvando} /></div>
          <ResumoCustoKit custo={custoKit} />
        </Tabs.Content>}



        <Tabs.Content value="fotos" forceMount className={painel}>
          {comVariacoes ? <>
            <div><h2 className="font-semibold">Fotos das variações</h2><p className="mt-1 text-xs text-suave">Cada variação aparece separada na loja, com sua própria foto. Salve o cadastro para aplicar.</p></div>
            {fotoVariacao ? <div className="max-w-xs space-y-4">
              <Campo label="Variação" htmlFor="v-foto"><Select id="v-foto" value={fotoVariacao.id} onChange={(e) => setFotoVariacaoId(e.target.value)}>{variacoes.map((v, i) => <option key={v.id} value={v.id}>{v.nome || `Variação ${i + 1}`}</option>)}</Select></Campo>
              <UploadImagem key={fotoVariacao.id} valor={fotoVariacao.foto_url} rotulo={`Foto · ${fotoVariacao.nome || "Variação"}`} onChange={(url) => { uploads.registrar(url); alterarVariacao(fotoVariacao.id, { foto_url: url }); }} pasta="produtos" proporcao="aspect-square" />
              <Button type="button" variant="suave" size="sm" onClick={() => setAba("variacoes")}>Voltar à grade</Button>
            </div> : <p className="text-xs text-suave">Adicione as variações na grade para escolher suas fotos.</p>}
          </> : <>
            <div><h2 className="font-semibold">Foto do produto</h2><p className="mt-1 text-xs text-suave">Imagem exibida na loja.</p></div>
            <div className="max-w-xs"><UploadImagem valor={f.foto_url} onChange={(url) => { uploads.registrar(url); set("foto_url", url); }} pasta="produtos" proporcao="aspect-square" /></div>
          </>}
        </Tabs.Content>

        {existente && <Tabs.Content value="adicionais" forceMount className={painel}>
          <div><h2 className="font-semibold">Adicionais</h2><p className="mt-1 text-xs text-suave">As alterações de adicionais são salvas na hora.</p></div>
          {comVariacoes ? <div className="divide-y divide-borda">{variacoes.filter((v) => v.existente).map((v) => <details key={v.id} className="py-3"><summary className="cursor-pointer text-sm font-medium">{v.nome || "Variação sem nome"}</summary><div className="mt-3"><EditorAdicionais produtoId={v.id} /></div></details>)}</div> : <EditorAdicionais produtoId={f.id} />}
        </Tabs.Content>}
      </Tabs.Root>
    </fieldset>
    <footer className="sticky bottom-20 z-20 mt-8 flex flex-wrap items-center justify-between gap-3 border-t border-borda bg-fundo/95 py-3 backdrop-blur md:bottom-0">
      <p className="text-xs text-suave">{salvando ? "Salvando cadastro…" : "Salve para aplicar as alterações do cadastro."}</p>
      <div className="flex items-center gap-2"><Button type="button" size="sm" variant="suave" disabled={salvando} onClick={() => router.push("/admin/produtos")}>Cancelar</Button><Button type="submit" size="sm" className="shadow-none" disabled={salvando}><Check />{salvando ? "Salvando…" : "Salvar cadastro"}</Button></div>
    </footer>
  </form>;
}

function OpcaoCadastro({ rotulo, checked, onChange, centralizada = false }: { rotulo: string; checked: boolean; onChange: (checked: boolean) => void; centralizada?: boolean }) {
  return <label className={`relative flex min-h-9 cursor-pointer items-center gap-2 ${centralizada ? "justify-center" : ""}`}>
    <input type="checkbox" className="size-4 shrink-0 cursor-pointer accent-rosa" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    <span className={centralizada ? "sr-only" : "text-[13px]"}>{rotulo}</span>
  </label>;
}

type CustoKitPrevia = { minimo: number | null; maximo: number | null; faltam: string[]; tem_componentes: boolean } | null;
type CustoKitPronto = { minimo: number; maximo: number; faltam: string[]; tem_componentes: true };
const custoPronto = (c: CustoKitPrevia | "carregando"): c is CustoKitPronto => c !== "carregando" && c !== null && c.tem_componentes && c.minimo != null && c.maximo != null;

/** Custo do kit com a composição da tela (o banco soma: custo do componente × consumo). */
function useCustoKitPrevia(produtoId: string, componentes: ComponenteKit[], ativo: boolean): CustoKitPrevia | "carregando" {
  const [custo, setCusto] = useState<CustoKitPrevia | "carregando">("carregando");
  const chave = JSON.stringify(componentes.filter((c) => c.componente_id && Number.isInteger(c.quantidade) && c.quantidade >= 1));
  useEffect(() => {
    if (!ativo) return;
    let vivo = true;
    const t = setTimeout(() => {
      supabaseNavegador().rpc("custo_kit_previa", { p_produto: produtoId, p_componentes: JSON.parse(chave) }).then(({ data, error }) => {
        if (vivo) setCusto(error ? null : (data as CustoKitPrevia));
      });
    }, 250);
    return () => { vivo = false; clearTimeout(t); };
  }, [produtoId, chave, ativo]);
  return custo;
}

function textoCustoKit(c: CustoKitPronto) {
  return c.minimo === c.maximo ? centavosParaCampo(c.minimo) : `${centavosParaCampo(c.minimo)} a ${centavosParaCampo(c.maximo)}`;
}

/** Campo de custo do kit: só leitura, calculado pelos componentes. */
function CampoCustoKit({ preco, custo, onVerComposicao }: { preco: string; custo: CustoKitPrevia | "carregando"; onVerComposicao: () => void }) {
  const pronto = custoPronto(custo);
  const c = pronto ? resumoCusto(preco, custo.minimo) : null;
  const faltam = custo !== "carregando" && custo !== null && custo.tem_componentes ? custo.faltam : [];
  return (
    <div>
      <span className="rotulo mb-1.5 block text-suave">Custo (R$) · automático</span>
      <div className="flex h-10 items-center rounded-lg border border-borda bg-superficie-2 px-3 font-mono text-suave" data-testid="custo-kit" aria-live="polite">
        {custo === "carregando" ? "…" : pronto ? textoCustoKit(custo) : "—"}
      </div>
      <p className={cn("mt-1.5 text-sm", c?.prejuizo ? "text-perigo" : "text-suave")}>
        {pronto ? <>Soma dos componentes{custo.minimo !== custo.maximo ? " (varia com a escolha)" : ""}. {c?.detalhe}</> : faltam.length ? "Soma dos componentes." : "Soma dos componentes: monte a "}
        {!pronto && !faltam.length && <button type="button" onClick={onVerComposicao} className="cursor-pointer underline hover:text-rosa-texto">composição</button>}
        {faltam.length > 0 && <span className="block text-amarelo-texto">Sem custo cadastrado: {faltam.join(", ")}.</span>}
      </p>
    </div>
  );
}

function ResumoCustoKit({ custo }: { custo: CustoKitPrevia | "carregando" }) {
  if (custo === "carregando" || custo === null || !custo.tem_componentes) return null;
  return (
    <p className="max-w-4xl rounded-lg border border-borda bg-superficie px-4 py-3 text-sm">
      Custo do kit: <strong className="font-mono">{custoPronto(custo) ? `R$ ${textoCustoKit(custo)}` : "—"}</strong>
      <span className="text-suave"> · soma do custo de cada componente × consumo{custo.minimo !== custo.maximo ? "; escolhas obrigatórias entram pela opção mais barata e pela mais cara" : ""}.</span>
      {custo.faltam.length > 0 && <span className="mt-1 block text-amarelo-texto">Sem custo cadastrado: {custo.faltam.join(", ")}. Cadastre o custo desses produtos para o valor ficar certo.</span>}
    </p>
  );
}
