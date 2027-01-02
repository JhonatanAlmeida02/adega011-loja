"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { ArrowDownToLine, ArrowUpFromLine, Lock, Minus, Plus, Printer, Search, ShoppingCart, SlidersHorizontal, Trash2, Wallet, X } from "lucide-react";
import { toast } from "sonner";
import { textoBuscaProduto } from "@/lib/variacoes";
import { combina } from "@/lib/busca";
import { codigosPorProduto, indiceCodigos, pareceCodigo, produtoDoCodigo, type CodigoPdv } from "@/lib/codigos-barras";
import { revalidarLoja } from "@/app/admin/acoes";
import { useConfiguracoes } from "@/lib/admin/config";
import { ordenarGrupos } from "@/lib/loja-ordenacao";
import { supabaseNavegador } from "@/lib/supabase/navegador";
import { idsDaCategoria, ordenarArvore, rotuloCategoria } from "@/lib/categorias";
import { aplicarSaldos, controlaSaldo, NOMES_ORIGEM, produtoDisponivel, resumoOpcoes, saldoVendavel, type Categoria, type FormaPagamento, type Opcao, type Produto } from "@/lib/tipos";
import { calcularTarifa, formatarPercentual, maquininhaInicial, tarifaDaVenda, taxaDoCartao, type TarifasPagamento, type TipoCartao } from "@/lib/tarifas";
import { centavosParaCampo, cn, formatarPreco, paraCentavos } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Campo, Input, Select } from "@/components/ui/campos";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { acrescimo, EscolhaOpcoes, opcoesEscolhidas, pendencia, type Selecao } from "@/components/loja/escolha-opcoes";
import { Cupom, type DadosCupom } from "../cupom";
import { CabecalhoPagina, Carregando, Cartao } from "../ui";

interface ResumoCaixa {
  id: string;
  aberto_em: string;
  fechado_em: string | null;
  valor_inicial: number;
  vendas: { pagamento: FormaPagamento; origem: "site" | "balcao"; quantidade: number; total: number }[];
  total_vendas: number;
  quantidade_vendas: number;
  suprimentos: number;
  sangrias: number;
  /** Pagamentos de fiado recebidos neste caixa (não são vendas do caixa) */
  fiados_recebidos?: { pagamento: FormaPagamento; quantidade: number; total: number }[];
  total_fiados_recebidos?: number;
  dinheiro_esperado: number;
  valor_contado: number | null;
  diferenca?: number;
  movimentos: { tipo: "sangria" | "suprimento"; valor: number; descricao: string | null; criado_em: string }[];
}

interface ItemVenda {
  chave: string;
  produto: Produto;
  opcoes: Opcao[];
  quantidade: number;
}

const PAGAMENTOS: { id: FormaPagamento; rotulo: string }[] = [
  { id: "dinheiro", rotulo: "Dinheiro" },
  { id: "pix", rotulo: "Pix" },
  { id: "cartao", rotulo: "Cartão" },
];

/** Data de hoje em São Paulo somada de N dias (AAAA-MM-DD). */
function diaMais(dias: number): string {
  const hoje = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
  const d = new Date(`${hoje}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

const hora = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" });

const unitario = (i: ItemVenda) => i.produto.preco + i.opcoes.reduce((s, o) => s + o.preco, 0);

export function PaginaPdv() {
  const { config } = useConfiguracoes();
  const [caixa, setCaixa] = useState<ResumoCaixa | null | undefined>(undefined);
  const [produtos, setProdutos] = useState<Produto[] | null>(null);
  const [categorias, setCategorias] = useState<Categoria[]>([]);
  const [codigos, setCodigos] = useState<CodigoPdv[]>([]);
  const [versao, setVersao] = useState(0);
  const recarregar = useCallback(() => setVersao((v) => v + 1), []);

  useEffect(() => {
    let ativo = true;
    const sb = supabaseNavegador();
    Promise.all([
      sb.rpc("resumo_caixa"),
      sb
        .from("produtos")
        .select(
          "id,categoria_id,nome,descricao,preco,preco_de,foto_url,destaque,disponivel,ativo,ordem,controla_estoque,estoque,eh_kit,unidade_estoque,volume_unidade,unidades_pacote,vende_pacote,preco_pendente,familia_id,familia_nome,variacao_atributo,variacao_nome," +
            "grupos:grupos_opcoes(id,produto_id,nome,minimo,maximo,repetir,ordem,opcoes(id,grupo_id,nome,preco,disponivel,ordem))",
        )
        .eq("ativo", true)
        .order("ordem"),
      sb.from("categorias").select("id,nome,slug,ordem,ativa,pai_id").order("ordem"),
      sb.rpc("saldos_venda"),
      sb.rpc("saldos_opcoes"),
      sb.rpc("codigos_pdv"),
    ]).then(([r, p, c, saldos, saldosOpcoes, cods]) => {
      if (!ativo) return;
      if (r.error) toast.error(r.error.message);
      setCaixa((r.data as ResumoCaixa | null) ?? null);
      if (p.error || saldos.error || saldosOpcoes.error) toast.error(p.error?.message ?? saldos.error?.message ?? saldosOpcoes.error!.message);
      setProdutos(aplicarSaldos(((p.data ?? []) as unknown as Produto[]).map(ordenarGrupos), saldos.data ?? [], saldosOpcoes.data ?? []));
      setCategorias((c.data ?? []) as Categoria[]);
      // Códigos de barras e SKUs para bipar; sem eles o PDV continua buscando pelo nome
      if (cods.error) console.warn("codigos_pdv:", cods.error.message);
      setCodigos((cods.data ?? []) as CodigoPdv[]);
    });
    return () => {
      ativo = false;
    };
  }, [versao]);

  if (caixa === undefined || !produtos || !config) return <Carregando />;

  if (!caixa) return <AbrirCaixa onAberto={recarregar} />;

  return (
    <Venda
      caixa={caixa}
      produtos={produtos}
      categorias={categorias}
      codigos={codigos}
      loja={{ nome: config.nome, endereco: config.endereco, whatsapp: config.whatsapp }}
      onMudou={recarregar}
    />
  );
}

/* ------------------------------------------------------------------ */

function AbrirCaixa({ onAberto }: { onAberto: () => void }) {
  const [valor, setValor] = useState("");
  const [abrindo, setAbrindo] = useState(false);
  const abrir = async (e: React.FormEvent) => {
    e.preventDefault();
    const c = paraCentavos(valor || "0");
    if (c === null) return toast.error("Valor inválido.");
    setAbrindo(true);
    const { error } = await supabaseNavegador().rpc("abrir_caixa", { p_valor_inicial: c });
    setAbrindo(false);
    if (error) return toast.error(error.message);
    toast.success("Caixa aberto. Boas vendas!");
    onAberto();
  };
  return (
    <>
      <CabecalhoPagina titulo="PDV" descricao="Venda no balcão com baixa de estoque e cupom." />
      <Cartao className="mx-auto max-w-md text-center">
        <Wallet className="mx-auto size-12 text-rosa-texto" aria-hidden />
        <h2 className="titulo mt-3 text-3xl">Abrir caixa</h2>
        <p className="mt-1 text-suave">Informe quanto tem de troco na gaveta para começar.</p>
        <form onSubmit={abrir} className="mt-5 space-y-4 text-left">
          <Campo label="Troco inicial (R$)" htmlFor="cx-inicial">
            <Input
              id="cx-inicial"
              inputMode="decimal"
              placeholder="0,00"
              value={valor}
              onChange={(e) => setValor(e.target.value.replace(/[^\d,.]/g, ""))}
              className="font-mono text-lg"
              autoFocus
            />
          </Campo>
          <Button type="submit" size="lg" className="w-full" disabled={abrindo}>
            {abrindo ? "Abrindo…" : "Abrir caixa"}
          </Button>
        </form>
      </Cartao>
    </>
  );
}

/* ------------------------------------------------------------------ */

function Venda({
  caixa,
  produtos,
  categorias,
  loja,
  codigos,
  onMudou,
}: {
  caixa: ResumoCaixa;
  produtos: Produto[];
  categorias: Categoria[];
  codigos: CodigoPdv[];
  loja: { nome: string; endereco: string; whatsapp: string };
  onMudou: () => void;
}) {
  const [busca, setBusca] = useState("");
  const [cat, setCat] = useState("todas");
  const [filtroAberto, setFiltroAberto] = useState(false);
  const [itens, setItens] = useState<ItemVenda[]>([]);
  const [escolhendo, setEscolhendo] = useState<Produto | null>(null);
  const campoBusca = useRef<HTMLInputElement>(null);
  const [cupom, setCupom] = useState<DadosCupom | null>(null);
  const [painelCaixa, setPainelCaixa] = useState<"movimento" | "fechar" | null>(null);

  const indice = useMemo(() => indiceCodigos(codigos), [codigos]);
  const textoCodigos = useMemo(() => codigosPorProduto(codigos), [codigos]);
  const lista = useMemo(() => {
    let l = produtos;
    if (cat !== "todas") { const ids = idsDaCategoria(cat, categorias); l = l.filter((p) => ids.has(p.categoria_id ?? "")); }
    if (busca.trim()) {
      // Código exato (bipado ou digitado) mostra só o produto dele, mesmo com categoria filtrada
      const doCodigo = produtoDoCodigo(indice, busca);
      if (doCodigo) return produtos.filter((p) => p.id === doCodigo);
      l = l.filter((p) => combina(`${textoBuscaProduto(p)} ${p.familia_nome ?? ""} ${p.variacao_nome ?? ""} ${textoCodigos.get(p.id) ?? ""}`, busca));
    }
    return l;
  }, [produtos, cat, busca, categorias, indice, textoCodigos]);

  const qtdNoCarrinho = (id: string) => itens.filter((i) => i.produto.id === id).reduce((s, i) => s + i.quantidade, 0);

  const adicionar = (produto: Produto, opcoes: Opcao[] = [], quantidade = 1) => {
    if (controlaSaldo(produto) && qtdNoCarrinho(produto.id) + quantidade > saldoVendavel(produto)) {
      return toast.error(`${produto.nome}: só tem ${saldoVendavel(produto)} disponíveis.`);
    }
    const chave = `${produto.id}|${opcoes.map((o) => o.id).sort().join(",")}`;
    setItens((l) => {
      const existe = l.find((i) => i.chave === chave);
      if (existe) return l.map((i) => (i.chave === chave ? { ...i, quantidade: i.quantidade + quantidade } : i));
      return [...l, { chave, produto, opcoes, quantidade }];
    });
  };

  // Celular: a lista só aparece enquanto busca (ou com categoria escolhida)
  const listaNoCelular = busca.trim() !== "" || cat !== "todas";

  const tocar = (p: Produto) => {
    if (!produtoDisponivel(p)) return;
    if ((p.grupos?.length ?? 0) > 0) setEscolhendo(p);
    else adicionar(p);
    // No celular: fecha a lista e o teclado para mostrar a venda. No computador a busca continua.
    if (!window.matchMedia("(min-width: 1024px)").matches) {
      setBusca("");
      setCat("todas");
      setFiltroAberto(false);
      campoBusca.current?.blur();
    }
  };

  // Leitor de código de barras: digita o código e manda Enter. Acha pelo código
  // de barras ou pelo SKU (exato), coloca na venda e deixa o campo pronto para o próximo.
  const bipar = (texto: string) => {
    const codigo = texto.trim();
    if (!codigo) return;
    const id = produtoDoCodigo(indice, codigo);
    const p = id ? produtos.find((x) => x.id === id) : undefined;
    if (!p) {
      // Texto de busca comum (nome) continua só filtrando; código desconhecido avisa
      if (pareceCodigo(codigo) && !lista.length) { toast.error(`Nenhum produto com o código ${codigo}.`); campoBusca.current?.select(); }
      return;
    }
    setBusca("");
    if (!produtoDisponivel(p)) { toast.error(`${p.nome} está esgotado.`); return; }
    if ((p.grupos?.length ?? 0) > 0) setEscolhendo(p);
    else adicionar(p);
    campoBusca.current?.focus();
  };

  const subtotal = itens.reduce((s, i) => s + unitario(i) * i.quantidade, 0);

  const finalizado = (c: DadosCupom) => {
    setItens([]);
    setCupom(c);
    void revalidarLoja().catch(() => null);
    onMudou();
  };

  const painelVenda = (
    <PainelVenda
      itens={itens}
      subtotal={subtotal}
      onAlterar={(chave, delta) =>
        setItens((l) =>
          l.flatMap((i) => {
            if (i.chave !== chave) return [i];
            const q = i.quantidade + delta;
            if (delta > 0 && controlaSaldo(i.produto) && qtdNoCarrinho(i.produto.id) + delta > saldoVendavel(i.produto)) {
              toast.error(`${i.produto.nome}: só tem ${saldoVendavel(i.produto)} disponíveis.`);
              return [i];
            }
            return q > 0 ? [{ ...i, quantidade: q }] : [];
          }),
        )
      }
      onLimpar={() => setItens([])}
      onFinalizado={finalizado}
    />
  );

  return (
    <>
      <div className="pdv-shell print:hidden">
        <header className="mb-3 flex items-center justify-between gap-3 border-b border-borda pb-3 lg:mb-5 lg:flex-wrap lg:pb-4">
          <div className="flex min-w-0 items-center gap-3">
            <div className="hidden size-9 place-items-center rounded-lg bg-rosa/10 text-rosa-texto lg:grid"><ShoppingCart className="size-5" aria-hidden /></div>
            <div className="min-w-0">
              <h1 className="truncate text-base font-semibold tracking-tight lg:text-lg">Frente de caixa</h1>
              <p className="mt-0.5 flex items-center gap-2 text-xs text-suave"><span className="size-1.5 rounded-full bg-sucesso" aria-hidden />Caixa aberto<span className="hidden sm:inline"> · {hora.format(new Date(caixa.aberto_em))}</span></p>
            </div>
          </div>
          {/* No celular os botões ficam só com ícone (o nome continua para leitores de tela) */}
          <div className="flex shrink-0 items-center gap-1 lg:gap-2">
            <span className="mr-2 hidden text-xs text-suave xl:block">{caixa.quantidade_vendas} vendas · {formatarPreco(caixa.total_vendas)}</span>
            <Button variant="suave" size="sm" className="rounded-lg px-3" title="Movimentar caixa" onClick={() => setPainelCaixa("movimento")}><Wallet /><span className="sr-only lg:not-sr-only">Movimentar</span></Button>
            <Button variant="fantasma" size="sm" className="rounded-lg px-3 text-suave" title="Fechar caixa" onClick={() => setPainelCaixa("fechar")}><Lock /><span className="sr-only lg:not-sr-only">Fechar caixa</span></Button>
          </div>
        </header>

        <div className="grid min-w-0 grid-cols-1 gap-2 lg:gap-4 lg:h-[calc(100dvh-8rem)] lg:min-h-[520px] lg:grid-cols-[minmax(240px,0.6fr)_minmax(420px,1.4fr)]">
          <section aria-label="Produtos para venda" className="sticky top-[4.05rem] z-20 -mx-4 flex min-h-0 min-w-0 flex-col bg-fundo/95 px-4 py-2 backdrop-blur md:top-0 md:-mx-6 md:px-6 lg:static lg:z-auto lg:mx-0 lg:overflow-hidden lg:rounded-xl lg:border lg:border-borda lg:bg-superficie lg:p-0 lg:backdrop-blur-none">
            <div className="shrink-0 space-y-3 lg:border-b lg:border-borda lg:p-3">
              <div className="hidden items-center justify-between lg:flex"><h2 className="text-sm font-semibold">Produtos</h2><span className="text-xs text-suave">{lista.length} encontrados</span></div>
              <div className="flex items-center gap-2"><div className="relative min-w-0 flex-1">
                <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-suave" />
                <Input ref={campoBusca} type="search" aria-label="Buscar produto no PDV" placeholder="Buscar ou bipar código…"
                  value={busca} onChange={(e) => setBusca(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") setBusca(""); if (e.key === "Enter") { e.preventDefault(); bipar(e.currentTarget.value); } }}
                  className="h-10 rounded-lg pl-10 pr-10 text-sm [&::-webkit-search-cancel-button]:hidden" />
                {busca && <button type="button" aria-label="Limpar busca" onClick={() => { setBusca(""); campoBusca.current?.focus(); }}
                  className="absolute right-1 top-1/2 grid size-8 -translate-y-1/2 cursor-pointer place-items-center rounded-md text-suave hover:text-texto"><X className="size-4" /></button>}
              </div><Button type="button" variant="fantasma" size="icone-sm" aria-label="Filtrar categorias" aria-expanded={filtroAberto} aria-controls="pdv-categorias" className={cn("shrink-0 rounded-lg", (filtroAberto || cat !== "todas") && "bg-rosa/10 text-rosa-texto")} onClick={() => setFiltroAberto((v) => !v)}><SlidersHorizontal /></Button></div>
              {filtroAberto && <Select id="pdv-categorias" aria-label="Filtrar produtos por categoria" value={cat} onChange={(e) => setCat(e.target.value)} className="h-9 rounded-lg text-xs">
                <option value="todas">Todas as categorias</option>
                {ordenarArvore(categorias).filter((c) => c.ativa).map((c) => <option key={c.id} value={c.id}>{rotuloCategoria(c, categorias)}</option>)}
              </Select>}
            </div>
            <div className="hidden shrink-0 justify-between border-b border-borda px-4 py-2 text-[11px] font-medium uppercase tracking-wider text-suave lg:flex"><span>Produto</span><span className="pr-12">Preço</span></div>
            {/* Celular: resultados em lista suspensa sobre a venda. Computador: lista fixa na coluna. */}
            <ul aria-label="Resultados da busca" className={cn(
              "min-h-0 divide-y divide-borda overflow-y-auto lg:static lg:block lg:max-h-none lg:flex-1 lg:rounded-none lg:border-0 lg:shadow-none",
              listaNoCelular
                ? "absolute inset-x-4 top-full max-h-[60dvh] md:inset-x-6 rounded-xl border border-borda bg-superficie shadow-2xl"
                : "hidden",
            )}>
              {lista.map((p) => {
                const ok = produtoDisponivel(p);
                const q = qtdNoCarrinho(p.id);
                const detalhe = !ok ? "Esgotado" : q > 0 ? `${q} na venda` : (p.grupos?.length ?? 0) > 0 ? "Escolher adicionais" : controlaSaldo(p) && saldoVendavel(p) <= 5 ? `${saldoVendavel(p)} disponíveis` : null;
                return (
                  <li key={p.id}>
                    <button type="button" onClick={() => tocar(p)} disabled={!ok} aria-label={`Vender ${p.nome}`}
                      className={cn("group flex min-h-12 w-full cursor-pointer items-center gap-2 px-3 py-2.5 text-left transition-colors hover:bg-superficie-2 disabled:cursor-not-allowed disabled:opacity-40", q > 0 && "bg-rosa/5")}>
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-medium leading-snug">{p.nome}</span>
                        {detalhe && <span className="mt-0.5 block text-[11px] text-suave">{detalhe}</span>}
                      </span>
                      <span className="shrink-0 text-right font-mono text-sm tabular-nums">{formatarPreco(p.preco)}</span>
                      <span className="grid size-7 shrink-0 place-items-center rounded-md text-suave group-hover:bg-rosa/10 group-hover:text-rosa-texto"><Plus className="size-4" aria-hidden /></span>
                    </button>
                  </li>
                );
              })}
              {lista.length === 0 && <li className="px-4 py-12 text-center text-sm text-suave">Nenhum produto encontrado.</li>}
            </ul>
          </section>

          <aside aria-label="Venda atual" className="min-h-0 min-w-0 rounded-xl border border-borda bg-superficie lg:overflow-hidden">
            {painelVenda}
          </aside>
        </div>
      </div>

      <EscolherOpcoes
        produto={escolhendo}
        onFechar={() => setEscolhendo(null)}
        onAdicionar={(p, opcoes, qtd) => {
          adicionar(p, opcoes, qtd);
          setEscolhendo(null);
        }}
      />

      <Sheet open={painelCaixa === "movimento"} onOpenChange={(v) => !v && setPainelCaixa(null)}>
        <SheetContent rotuloFechar="Fechar">
          <MovimentoCaixa
            onFeito={() => {
              setPainelCaixa(null);
              onMudou();
            }}
          />
        </SheetContent>
      </Sheet>
      <Sheet open={painelCaixa === "fechar"} onOpenChange={(v) => !v && setPainelCaixa(null)}>
        <SheetContent rotuloFechar="Fechar" className="overflow-y-auto">
          <FecharCaixa caixa={caixa} onFechado={onMudou} />
        </SheetContent>
      </Sheet>

      {/* Cupom da última venda */}
      <Sheet open={!!cupom} onOpenChange={(v) => !v && setCupom(null)}>
        <SheetContent rotuloFechar="Fechar cupom" className="overflow-y-auto">
          {cupom && (
            <div className="px-5 pt-4 pb-6 pr-16 md:px-6">
              <SheetTitle className="titulo text-3xl">{cupom.vencimento ? "Fiado" : "Venda"} #{cupom.numero}</SheetTitle>
              <SheetDescription className="mt-1 text-suave">
                Total {formatarPreco(cupom.total)}
                {cupom.vencimento ? ` · vence em ${cupom.vencimento.split("-").reverse().join("/")}` : ""}
                {cupom.valor_recebido != null && cupom.troco ? ` · Troco ${formatarPreco(cupom.troco)}` : ""}
              </SheetDescription>
              {cupom.valor_recebido != null && (cupom.troco ?? 0) > 0 && (
                <p className="mt-4 rounded-2xl bg-amarelo p-4 text-center text-preto">
                  <span className="rotulo block">Troco</span>
                  <span className="font-mono text-4xl font-bold">{formatarPreco(cupom.troco!)}</span>
                </p>
              )}
              <div className="mt-4 rounded-xl bg-white p-3">
                <Cupom dados={cupom} loja={loja} />
              </div>
              <div className="mt-4 flex gap-2">
                <Button className="flex-1" onClick={() => window.print()}>
                  <Printer /> Imprimir cupom
                </Button>
                <Button variant="suave" onClick={() => setCupom(null)}>
                  Nova venda
                </Button>
              </div>
            </div>
          )}
        </SheetContent>
      </Sheet>
      {cupom && (
        <div className="area-cupom" aria-hidden>
          <Cupom dados={cupom} loja={loja} />
        </div>
      )}
    </>
  );
}

/* ------------------------------------------------------------------ */

function PainelVenda({
  itens,
  subtotal,
  onAlterar,
  onLimpar,
  onFinalizado,
}: {
  itens: ItemVenda[];
  subtotal: number;
  onAlterar: (chave: string, delta: number) => void;
  onLimpar: () => void;
  onFinalizado: (c: DadosCupom) => void;
}) {
  const [recebimento, setRecebimento] = useState(false);
  const [modoDesconto, setModoDesconto] = useState<"valor" | "percentual">("valor");
  const [desconto, setDesconto] = useState("");
  const [pagamento, setPagamento] = useState<FormaPagamento>("dinheiro");
  const [pagamentoCombinado, setPagamentoCombinado] = useState(false);
  const [pagamento2, setPagamento2] = useState<FormaPagamento>("pix");
  const [valorPagamento1, setValorPagamento1] = useState("");
  const [valorPagamento2, setValorPagamento2] = useState("");
  const [recebido, setRecebido] = useState("");
  const [cliente, setCliente] = useState("");
  // Fiado: a pessoa leva agora e paga depois (não entra no caixa)
  const [fiado, setFiado] = useState(false);
  const [fiadoNome, setFiadoNome] = useState("");
  const [fiadoTelefone, setFiadoTelefone] = useState("");
  const [fiadoVencimento, setFiadoVencimento] = useState("");
  const [fiadoObs, setFiadoObs] = useState("");
  const [finalizando, setFinalizando] = useState(false);
  // Maquininhas e taxa do Pix (Configurações): mostram quanto a loja recebe de fato
  const [tarifas, setTarifas] = useState<TarifasPagamento | null>(null);
  const [maquininha, setMaquininha] = useState<string | null>(null);
  const [cartaoTipo, setCartaoTipo] = useState<TipoCartao | null>(null);
  useEffect(() => {
    if (!recebimento) return;
    let ativo = true;
    supabaseNavegador().rpc("tarifas_pagamento").then(({ data, error }) => {
      if (!ativo || error || !data) return;
      const t = data as TarifasPagamento;
      setTarifas(t);
      // Já vem escolhida a maquininha padrão do PDV
      setMaquininha((atual) => (atual && t.maquininhas.some((m) => m.id === atual) ? atual : maquininhaInicial(t.maquininhas)?.id ?? null));
    });
    return () => { ativo = false; };
  }, [recebimento]);
  // ids únicos por instância do painel
  const uid = useId();
  const ids = { desconto: `${uid}-desconto`, recebido: `${uid}-recebido`, cliente: `${uid}-cliente`, fiadoNome: `${uid}-fiado-nome`, fiadoTelefone: `${uid}-fiado-telefone`, fiadoVencimento: `${uid}-fiado-vencimento`, fiadoObs: `${uid}-fiado-obs` };

  const valorDesconto = (() => {
    if (!desconto.trim()) return 0;
    if (modoDesconto === "percentual") {
      const pct = Number(desconto.replace(",", "."));
      return Number.isFinite(pct) ? Math.round((subtotal * Math.min(Math.max(pct, 0), 100)) / 100) : 0;
    }
    return Math.min(paraCentavos(desconto) ?? 0, subtotal);
  })();
  const total = subtotal - valorDesconto;
  const valorRecebido = recebido.trim() ? paraCentavos(recebido) : null;
  const parcela1 = pagamentoCombinado ? paraCentavos(valorPagamento1) : total;
  const parcela2 = pagamentoCombinado ? paraCentavos(valorPagamento2) : 0;
  const somaParcelas = (parcela1 ?? 0) + (parcela2 ?? 0);
  const dinheiroNaVenda = (pagamento === "dinheiro" ? (pagamentoCombinado ? parcela1 ?? 0 : total) : 0) + (pagamentoCombinado && pagamento2 === "dinheiro" ? parcela2 ?? 0 : 0);
  const troco = valorRecebido != null ? valorRecebido - dinheiroNaVenda : null;
  const formaCartao = pagamento === "cartao" || (pagamentoCombinado && pagamento2 === "cartao");
  const formaTarifa = pagamentoCombinado && formaCartao ? "cartao" : pagamento;
  const { bp: tarifaBp, maquininha: maquininhaVenda } = tarifaDaVenda(tarifas, formaTarifa, maquininha, cartaoTipo);
  // Com maquininha cadastrada, o cartão precisa de débito ou crédito (a taxa muda)
  const faltaTipoCartao = (pagamento === "cartao" || (pagamentoCombinado && pagamento2 === "cartao")) && !!maquininhaVenda && !cartaoTipo;
  const tarifa = calcularTarifa(pagamentoCombinado && pagamento === "cartao" ? parcela1 ?? 0 : total, tarifaBp);
  const rateioInvalido = pagamentoCombinado && (pagamento2 === pagamento || parcela1 == null || parcela2 == null || parcela1 <= 0 || parcela2 <= 0 || somaParcelas !== total);
  const recebidoInsuficiente = dinheiroNaVenda > 0 && valorRecebido != null && valorRecebido < dinheiroNaVenda;
  const recebidoInvalido = dinheiroNaVenda > 0 && recebido.trim() !== "" && valorRecebido === null;
  const fiadoIncompleto = fiado && (!fiadoNome.trim() || !fiadoVencimento || fiadoVencimento < diaMais(0));
  // No fiado só valem nome e vencimento; as regras de pagamento não se aplicam
  const bloqueioPagamento = fiado ? fiadoIncompleto : recebidoInsuficiente || recebidoInvalido || rateioInvalido || faltaTipoCartao;

  const limparPagamento = () => {
    setRecebimento(false);
    setDesconto("");
    setRecebido("");
    setValorPagamento1(""); setValorPagamento2("");
    setPagamentoCombinado(false);
    setCliente("");
    setCartaoTipo(null);
    setFiado(false); setFiadoNome(""); setFiadoTelefone(""); setFiadoVencimento(""); setFiadoObs("");
  };

  const finalizarFiado = async () => {
    if (!itens.length || fiadoIncompleto || finalizando) return;
    setFinalizando(true);
    try {
      const itensRpc = itens.map((i) => ({ produto_id: i.produto.id, quantidade: i.quantidade, opcoes: i.opcoes.map((o) => o.id) }));
      const { data, error } = await supabaseNavegador().rpc("registrar_fiado", {
        p_itens: itensRpc,
        p_cliente_nome: fiadoNome.trim(),
        p_vencimento: fiadoVencimento,
        p_telefone: fiadoTelefone.trim() || null,
        p_desconto: valorDesconto,
        p_observacoes: fiadoObs.trim() || null,
      });
      if (error) return toast.error(error.message);
      const r = data as { numero: number; criado_em: string; itens: DadosCupom["itens"]; subtotal: number; desconto: number; total: number; cliente: string; vencimento: string };
      toast.success(`Fiado #${r.numero} de ${r.cliente} registrado`);
      limparPagamento();
      onFinalizado({ ...r, pagamento: "fiado", valor_recebido: null, troco: 0 });
    } catch {
      toast.error("Falha de conexão. Confira na tela Fiados antes de tentar novamente.");
    } finally { setFinalizando(false); }
  };

  const finalizar = async () => {
    if (fiado) return finalizarFiado();
    if (!itens.length || recebidoInsuficiente || (dinheiroNaVenda > 0 && recebidoInvalido) || rateioInvalido || faltaTipoCartao || finalizando) return;
    setFinalizando(true);
    try {
    const itensRpc = itens.map((i) => ({ produto_id: i.produto.id, quantidade: i.quantidade, opcoes: i.opcoes.map((o) => o.id) }));
    const { data, error } = pagamentoCombinado
      ? await supabaseNavegador().rpc("registrar_venda_balcao_combinada", {
          p_itens: itensRpc,
          p_pagamentos: [{ forma: pagamento, valor: parcela1 }, { forma: pagamento2, valor: parcela2 }],
          p_desconto: valorDesconto,
          p_valor_recebido: dinheiroNaVenda > 0 ? valorRecebido : null,
          p_cliente_nome: cliente.trim() || null,
          p_maquininha: pagamento === "cartao" || pagamento2 === "cartao" ? maquininhaVenda?.id ?? null : null,
          p_cartao_tipo: pagamento === "cartao" || pagamento2 === "cartao" ? cartaoTipo : null,
        })
      : await supabaseNavegador().rpc("registrar_venda_balcao", {
          p_itens: itensRpc, p_pagamento: pagamento, p_desconto: valorDesconto,
          p_valor_recebido: pagamento === "dinheiro" ? valorRecebido : null,
          p_cliente_nome: cliente.trim() || null,
          p_maquininha: pagamento === "cartao" ? maquininhaVenda?.id ?? null : null,
          p_cartao_tipo: pagamento === "cartao" && maquininhaVenda ? cartaoTipo : null,
        });
    if (error) return toast.error(error.message);
    const r = data as Omit<DadosCupom, "pagamento">;
    toast.success(`Venda #${r.numero} registrada`);
    limparPagamento();
    onFinalizado({ ...r, pagamento, pagamentos: pagamentoCombinado ? [{ forma: pagamento, valor: parcela1! }, { forma: pagamento2, valor: parcela2! }] : undefined, valor_recebido: dinheiroNaVenda > 0 ? valorRecebido : null, troco: dinheiroNaVenda > 0 && valorRecebido != null ? valorRecebido - dinheiroNaVenda : 0, cliente: cliente.trim() });
    } catch {
      toast.error("Falha de conexão. Confira a venda antes de tentar novamente.");
    } finally { setFinalizando(false); }
  };

  // Notas rápidas para o valor recebido
  const sugestoes = [...new Set([total, Math.ceil(total / 1000) * 1000, Math.ceil(total / 5000) * 5000, 10000, 20000])]
    .filter((v) => v >= total && v > 0)
    .slice(0, 4);

  return (
    <div className="flex min-h-[45dvh] flex-col lg:h-full lg:min-h-0" data-testid="pdv-venda">
      <div className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-borda px-4">
        <div className="flex items-baseline gap-2"><SheetTitleSeguro>{recebimento ? "Pagamento" : "Venda atual"}</SheetTitleSeguro><span className="text-xs text-suave">{itens.reduce((q, i) => q + i.quantidade, 0)} {itens.reduce((q, i) => q + i.quantidade, 0) === 1 ? "item" : "itens"}</span></div>
        {recebimento ? <button type="button" disabled={finalizando} onClick={() => setRecebimento(false)} className="cursor-pointer text-xs text-suave hover:text-rosa-texto">Voltar aos itens</button> : itens.length > 0 && <button type="button" onClick={() => { setDesconto(""); setRecebido(""); setCliente(""); onLimpar(); }} className="cursor-pointer text-xs text-suave hover:text-texto">Limpar venda</button>}
      </div>

      {recebimento ? <fieldset disabled={finalizando} className="min-h-0 flex-1 p-5 lg:overflow-y-auto">
        <legend className="sr-only">Recebimento da venda</legend>
        <div className="mx-auto max-w-lg space-y-5">
          <p className="text-sm text-suave">{fiado ? "Fiado: a pessoa leva agora e paga depois. O estoque sai, mas o dinheiro só entra no caixa quando ela pagar, na tela Fiados." : "Escolha a forma de pagamento para concluir."}</p>
        <div className="space-y-4">
          <div className="grid grid-cols-4 gap-2" role="radiogroup" aria-label="Forma de pagamento">
            {PAGAMENTOS.map((p) => (
              <button
                key={p.id}
                type="button"
                role="radio"
                aria-checked={!fiado && pagamento === p.id}
                onClick={() => { setFiado(false); setPagamento(p.id); if (pagamento2 === p.id) setPagamento2(PAGAMENTOS.find((x) => x.id !== p.id)!.id); }}
                className={cn(
                  "h-10 cursor-pointer rounded-lg border text-sm font-medium",
                  !fiado && pagamento === p.id ? "border-rosa bg-rosa/10 text-rosa-texto" : "border-borda",
                )}
              >
                {p.rotulo}
              </button>
            ))}
            <button
              type="button"
              role="radio"
              aria-checked={fiado}
              onClick={() => { setFiado(true); setPagamentoCombinado(false); if (!fiadoNome && cliente.trim()) setFiadoNome(cliente.trim()); }}
              className={cn("h-10 cursor-pointer rounded-lg border text-sm font-medium", fiado ? "border-rosa bg-rosa/10 text-rosa-texto" : "border-borda")}
            >
              Fiado
            </button>
          </div>
          {fiado && (
            <div className="space-y-3 rounded-lg border border-borda p-3" data-testid="pdv-fiado">
              <Campo label="Nome de quem levou" htmlFor={ids.fiadoNome}>
                <Input id={ids.fiadoNome} value={fiadoNome} onChange={(e) => setFiadoNome(e.target.value)} maxLength={80} autoComplete="off" aria-invalid={!fiadoNome.trim()} />
              </Campo>
              <Campo label="Vencimento" htmlFor={ids.fiadoVencimento}>
                <Input id={ids.fiadoVencimento} type="date" min={diaMais(0)} value={fiadoVencimento} onChange={(e) => setFiadoVencimento(e.target.value)} aria-invalid={!fiadoVencimento} />
              </Campo>
              <div className="flex flex-wrap gap-1.5">
                {[[7, "Em 7 dias"], [15, "Em 15 dias"], [30, "Em 30 dias"]].map(([d, r]) => (
                  <button key={d} type="button" onClick={() => setFiadoVencimento(diaMais(d as number))}
                    className={cn("h-7 cursor-pointer rounded-md border px-2 text-[11px]", fiadoVencimento === diaMais(d as number) ? "border-rosa text-rosa-texto" : "border-borda text-suave hover:border-rosa")}>
                    {r}
                  </button>
                ))}
              </div>
              <Campo label="WhatsApp (opcional, para cobrar)" htmlFor={ids.fiadoTelefone}>
                <Input id={ids.fiadoTelefone} inputMode="tel" placeholder="(11) 99999-9999" value={fiadoTelefone} onChange={(e) => setFiadoTelefone(e.target.value)} maxLength={20} />
              </Campo>
              <Campo label="Observação (opcional)" htmlFor={ids.fiadoObs}>
                <Input id={ids.fiadoObs} value={fiadoObs} onChange={(e) => setFiadoObs(e.target.value)} maxLength={300} />
              </Campo>
            </div>
          )}
          {!fiado && <>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={pagamentoCombinado} onChange={(e) => setPagamentoCombinado(e.target.checked)} /> Combinar duas formas de pagamento</label>
          {pagamentoCombinado && <div className="grid grid-cols-2 gap-3 rounded-lg border border-borda p-3">
            <div className="space-y-2"><p className="text-xs font-semibold">1ª forma · {PAGAMENTOS.find(p => p.id === pagamento)?.rotulo}</p>
              <Input aria-label="Valor da primeira forma" inputMode="decimal" placeholder="Valor (R$)" value={valorPagamento1} onChange={e => { const v=e.target.value.replace(/[^\d,.]/g,""); setValorPagamento1(v); const c=paraCentavos(v); if(c!=null) setValorPagamento2(centavosParaCampo(Math.max(0,total-c))); }} />
            </div><div className="space-y-2"><p className="text-xs font-semibold">2ª forma</p>
              <Select aria-label="Segunda forma de pagamento" value={pagamento2} onChange={e => setPagamento2(e.target.value as FormaPagamento)} className="h-10">{PAGAMENTOS.filter(p=>p.id!==pagamento).map(p=><option key={p.id} value={p.id}>{p.rotulo}</option>)}</Select>
              <Input aria-label="Valor da segunda forma" inputMode="decimal" placeholder="Valor (R$)" value={valorPagamento2} onChange={e => setValorPagamento2(e.target.value.replace(/[^\d,.]/g,""))} />
            </div><p className="col-span-2 text-xs text-suave">Rateio: {formatarPreco(somaParcelas)} de {formatarPreco(total)} {rateioInvalido ? "· ajuste os valores para fechar o total" : "· valores conferidos"}</p>
          </div>}

          {(pagamento === "cartao" || (pagamentoCombinado && pagamento2 === "cartao")) && tarifas && maquininhaVenda && (
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <label htmlFor={`${uid}-maquininha`} className="rotulo w-20 shrink-0 text-suave">Maquininha</label>
                <Select id={`${uid}-maquininha`} value={maquininhaVenda.id} onChange={(e) => setMaquininha(e.target.value)} className="h-10">
                  {tarifas.maquininhas.map((m) => <option key={m.id} value={m.id}>{m.nome}</option>)}
                </Select>
              </div>
              <div className="flex items-center gap-2">
                <span id={`${uid}-tipo`} className="rotulo w-20 shrink-0 text-suave">Cartão</span>
                <div className="grid flex-1 grid-cols-2 gap-2" role="radiogroup" aria-labelledby={`${uid}-tipo`}>
                  {(["debito", "credito"] as const).map((t) => (
                    <button key={t} type="button" role="radio" aria-checked={cartaoTipo === t} onClick={() => setCartaoTipo(t)}
                      className={cn("h-10 cursor-pointer rounded-lg border text-sm font-medium", cartaoTipo === t ? "border-rosa bg-rosa/10 text-rosa-texto" : "border-borda")}>
                      {t === "debito" ? "Débito" : "Crédito"} <span className="font-mono text-xs text-suave">{formatarPercentual(taxaDoCartao(maquininhaVenda, t))}</span>
                    </button>
                  ))}
                </div>
              </div>
              {faltaTipoCartao && <p className="pl-[5.5rem] text-xs text-amarelo-texto" role="status">Escolha débito ou crédito.</p>}
            </div>
          )}

          {tarifa > 0 && !pagamentoCombinado && (
            <p className="rounded-lg bg-superficie-2 px-3 py-2 text-sm" aria-live="polite" data-testid="pdv-tarifa">
              Tarifa {maquininhaVenda ? `${maquininhaVenda.nome} ${cartaoTipo === "debito" ? "débito" : "crédito"}` : "do Pix"} ({formatarPercentual(tarifaBp)}): <span className="font-mono">− {formatarPreco(tarifa)}</span>
              <span className="block text-suave">A loja recebe <strong className="font-mono text-texto">{formatarPreco(total - tarifa)}</strong></span>
            </p>
          )}

          {(pagamento === "dinheiro" || (pagamentoCombinado && pagamento2 === "dinheiro")) && (
            <div>
              <div className="flex items-center gap-2">
                <label htmlFor={ids.recebido} className="rotulo w-20 shrink-0 text-suave">
                  Recebido
                </label>
                <Input
                  id={ids.recebido}
                  inputMode="decimal"
                  placeholder={centavosParaCampo(dinheiroNaVenda)}
                  value={recebido}
                  onChange={(e) => setRecebido(e.target.value.replace(/[^\d,.]/g, ""))}
                  aria-invalid={recebidoInsuficiente || recebidoInvalido}
                  className="h-10 font-mono"
                />
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5 pl-[5.5rem]">
                {sugestoes.map((v) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => setRecebido(centavosParaCampo(v))}
                    className="h-7 cursor-pointer rounded-md border border-borda px-2 font-mono text-[11px] text-suave hover:border-rosa"
                  >
                    {formatarPreco(v)}
                  </button>
                ))}
              </div>
              {troco != null && (
                <p className={cn("mt-2 text-right font-mono", recebidoInsuficiente ? "text-perigo" : "text-preco")} aria-live="polite">
                  {recebidoInsuficiente ? `Faltam ${formatarPreco(-troco)}` : `Troco: ${formatarPreco(troco)}`}
                </p>
              )}
            </div>
          )}
          </>}
        </div>

        <details className="rounded-lg border border-borda px-3 py-2">
          <summary className="cursor-pointer text-xs font-medium text-suave">{fiado ? "Desconto" : "Desconto e identificação do cliente"}{valorDesconto > 0 ? ` · − ${formatarPreco(valorDesconto)}` : ""}</summary>
          <div className="mt-3 space-y-3">
            <div className="flex items-center gap-2">
              <label htmlFor={ids.desconto} className="rotulo w-20 shrink-0 text-suave">
                Desconto
              </label>
              <div className="flex rounded-lg border border-borda p-0.5" role="group" aria-label="Tipo de desconto">
                {(["valor", "percentual"] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    aria-pressed={modoDesconto === m}
                    onClick={() => setModoDesconto(m)}
                    className={cn(
                      "h-8 w-9 cursor-pointer rounded-md font-mono text-xs font-bold",
                      modoDesconto === m ? "bg-rosa text-preto" : "text-suave",
                    )}
                  >
                    {m === "valor" ? "R$" : "%"}
                  </button>
                ))}
              </div>
              <Input
                id={ids.desconto}
                inputMode="decimal"
                placeholder="0"
                value={desconto}
                onChange={(e) => setDesconto(e.target.value.replace(/[^\d,.]/g, ""))}
                className="h-10 font-mono"
              />
            </div>

            {!fiado && <div className="flex items-center gap-2">
              <label htmlFor={ids.cliente} className="rotulo w-20 shrink-0 text-suave">
                Cliente
              </label>
              <Input id={ids.cliente} placeholder="Opcional" value={cliente} onChange={(e) => setCliente(e.target.value)} className="h-10" maxLength={80} />
            </div>}

          </div>
        </details>


        </div>
      </fieldset> : itens.length === 0 ? <div className="flex min-h-40 flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-suave">
        <div className="grid size-12 place-items-center rounded-full bg-superficie-2"><ShoppingCart className="size-5" aria-hidden /></div>
        <div><p className="text-sm font-medium text-texto">Sua venda começa aqui</p><p className="mt-1 text-xs">Busque um produto e adicione à venda.</p></div>
      </div> : <div className="flex min-h-0 flex-1 flex-col">
        <div aria-hidden className="hidden shrink-0 items-center gap-3 border-b border-borda px-4 py-2 text-[11px] text-suave lg:flex"><span className="flex-1">Produto</span><span className="w-[100px] text-center">Quantidade</span><span className="w-20 text-right">Total</span></div>
        <ul className="min-h-0 flex-1 divide-y divide-borda px-4 lg:overflow-y-auto">
          {itens.map((i) => <li key={i.chave} className="flex min-h-14 items-center gap-3 py-2.5">
            <div className="min-w-0 flex-1"><p className="text-sm font-medium leading-snug">{i.produto.nome}</p>{i.opcoes.length > 0 && <p className="mt-0.5 text-xs text-suave">+ {resumoOpcoes(i.opcoes.map((o) => o.nome))}</p>}<p className="mt-0.5 font-mono text-[11px] text-suave">{formatarPreco(unitario(i))} / {i.produto.vende_pacote ? "pct" : "un"}</p></div>
            <div className="flex w-[100px] shrink-0 items-center justify-center">
              <Button variant="fantasma" size="icone-sm" className="size-8 rounded-md text-suave" onClick={() => onAlterar(i.chave, -1)} aria-label={`Menos ${i.produto.nome}`}>{i.quantidade === 1 ? <Trash2 /> : <Minus />}</Button>
              <span className="w-8 text-center font-mono text-sm">{i.quantidade}</span>
              <Button variant="fantasma" size="icone-sm" className="size-8 rounded-md text-suave" onClick={() => onAlterar(i.chave, 1)} aria-label={`Mais ${i.produto.nome}`}><Plus /></Button>
            </div>
            <span className="w-20 shrink-0 text-right font-mono text-sm tabular-nums">{formatarPreco(unitario(i) * i.quantidade)}</span>
          </li>)}
        </ul>
      </div>}

      <footer className="acima-nav-celular sticky z-10 shrink-0 space-y-3 rounded-b-xl border-t border-borda bg-superficie px-4 py-3 lg:static lg:rounded-none lg:py-4">
        {valorDesconto > 0 && <dl className="space-y-1 text-xs text-suave"><div className="flex justify-between"><dt>Subtotal</dt><dd className="font-mono">{formatarPreco(subtotal)}</dd></div><div className="flex justify-between"><dt>Desconto</dt><dd className="font-mono">− {formatarPreco(valorDesconto)}</dd></div></dl>}
        <div className="flex items-center gap-3 lg:block lg:space-y-3">
        <div className="min-w-0 lg:flex lg:items-baseline lg:justify-between"><span className="block text-xs text-suave lg:text-sm">Total da venda</span><strong className="whitespace-nowrap font-mono text-xl font-semibold tabular-nums lg:text-2xl" data-testid="pdv-total">{formatarPreco(total)}</strong></div>
        <Button size="sm" className="h-11 flex-1 rounded-lg text-sm font-semibold shadow-none lg:h-10 lg:w-full" disabled={!itens.length || finalizando || (recebimento && bloqueioPagamento)} onClick={(e) => { if (e.detail > 1) return; if (recebimento) void finalizar(); else setRecebimento(true); }}>
          {finalizando ? "Registrando…" : recebimento ? fiado ? `Lançar fiado · ${formatarPreco(total)}` : `Finalizar · ${formatarPreco(total)}` : "Ir para pagamento"}
        </Button>
        </div>
      </footer>
    </div>
  );
}

/** Título que funciona dentro e fora da gaveta (Radix exige Title só dentro de Dialog). */
function SheetTitleSeguro({ children }: { children: React.ReactNode }) {
  return <h2 className="text-sm font-semibold">{children}</h2>;
}

/* ------------------------------------------------------------------ */

function EscolherOpcoes({
  produto,
  onFechar,
  onAdicionar,
}: {
  produto: Produto | null;
  onFechar: () => void;
  onAdicionar: (p: Produto, opcoes: Opcao[], qtd: number) => void;
}) {
  return (
    <Sheet open={!!produto} onOpenChange={(v) => !v && onFechar()}>
      <SheetContent rotuloFechar="Fechar" className="overflow-y-auto">
        {produto && <ConteudoOpcoes key={produto.id} produto={produto} onAdicionar={onAdicionar} />}
      </SheetContent>
    </Sheet>
  );
}

function ConteudoOpcoes({
  produto,
  onAdicionar,
}: {
  produto: Produto;
  onAdicionar: (p: Produto, opcoes: Opcao[], qtd: number) => void;
}) {
  const grupos = produto.grupos ?? [];
  const [selecao, setSelecao] = useState<Selecao>({});
  const [qtd, setQtd] = useState(1);
  const falta = pendencia(grupos, selecao);
  const todas = new Map(grupos.flatMap((g) => g.opcoes).map((o) => [o.id, o]));
  const preco = produto.preco + acrescimo(grupos, selecao);

  return (
    <div className="flex flex-col">
      <div className="space-y-4 px-5 pt-4 pr-16 md:px-6 md:pt-6">
        <SheetTitle className="titulo text-3xl">{produto.nome}</SheetTitle>
        <SheetDescription className="text-suave">{formatarPreco(produto.preco)} + adicionais</SheetDescription>
        <EscolhaOpcoes grupos={grupos} selecao={selecao} onChange={setSelecao} idBase={`pdv-${produto.id}`} />
      </div>
      <div className="pb-seguro sticky bottom-0 mt-4 flex items-center gap-3 border-t border-borda bg-superficie px-5 pt-4 md:px-6">
        <div className="flex items-center gap-1">
          <Button variant="suave" size="icone" onClick={() => setQtd((q) => Math.max(1, q - 1))} aria-label="Menos">
            <Minus />
          </Button>
          <span className="w-8 text-center font-mono text-lg font-bold">{qtd}</span>
          <Button variant="suave" size="icone" onClick={() => setQtd((q) => q + 1)} aria-label="Mais">
            <Plus />
          </Button>
        </div>
        <Button
          size="lg"
          className="flex-1 px-3"
          disabled={!!falta}
          title={falta ?? undefined}
          onClick={() => onAdicionar(produto, opcoesEscolhidas(selecao).map((id) => todas.get(id)!), qtd)}
        >
          {falta ? falta : `Adicionar · ${formatarPreco(preco * qtd)}`}
        </Button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */

type ContasGaveta = { gaveta: { id: string; nome: string } | null; contas: { id: string; nome: string; tipo: string }[] };

/** Sangria e reforço: também lançam no financeiro (a gaveta é a conta padrão do caixa). */
function MovimentoCaixa({ onFeito }: { onFeito: () => void }) {
  const [tipo, setTipo] = useState<"sangria" | "suprimento">("sangria");
  const [valor, setValor] = useState("");
  const [descricao, setDescricao] = useState("");
  const [contas, setContas] = useState<ContasGaveta | null>(null);
  // "" = sangria sem destino (saída) / reforço de fora (entrada)
  const [conta, setConta] = useState<{ sangria: string; suprimento: string } | null>(null);
  const [enviando, setEnviando] = useState(false);
  useEffect(() => {
    let ativo = true;
    supabaseNavegador().rpc("contas_reforco_caixa").then(({ data, error }) => {
      if (!ativo || error || !data) return;
      const c = data as ContasGaveta;
      setContas(c);
      // Reforço: já vem a primeira conta de dinheiro (tipo caixa) que não é a gaveta
      setConta({ sangria: "", suprimento: c.contas.find((x) => x.tipo === "caixa")?.id ?? c.contas[0]?.id ?? "" });
    });
    return () => { ativo = false; };
  }, []);
  const escolhida = conta?.[tipo] ?? "";
  const enviar = async (e: React.FormEvent) => {
    e.preventDefault();
    if (enviando) return;
    const c = paraCentavos(valor);
    if (!c) return toast.error("Informe o valor.");
    setEnviando(true);
    try {
      const { error } = await supabaseNavegador().rpc("movimentar_caixa", { p_tipo: tipo, p_valor: c, p_descricao: descricao || null, p_conta: escolhida || null });
      if (error) return toast.error(error.message);
      toast.success(`${tipo === "sangria" ? "Sangria" : "Reforço"} de ${formatarPreco(c)} registrado`);
      onFeito();
    } finally {
      setEnviando(false);
    }
  };
  const gaveta = contas?.gaveta?.nome;
  return (
    <form onSubmit={enviar} className="space-y-5 px-5 pt-4 pb-6 pr-16 md:px-6 md:pt-6">
      <SheetTitle className="titulo text-3xl">Movimentar caixa</SheetTitle>
      <SheetDescription className="text-suave">Sangria tira dinheiro da gaveta; reforço coloca.</SheetDescription>
      <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Tipo de movimento">
        {(
          [
            ["sangria", "Sangria", ArrowUpFromLine],
            ["suprimento", "Reforço", ArrowDownToLine],
          ] as const
        ).map(([id, rotulo, Icone]) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={tipo === id}
            onClick={() => setTipo(id)}
            className={cn(
              "flex h-12 cursor-pointer items-center justify-center gap-2 rounded-xl border-2 font-bold",
              tipo === id ? "border-rosa bg-rosa/10 text-rosa-texto" : "border-borda",
            )}
          >
            <Icone className="size-5" aria-hidden /> {rotulo}
          </button>
        ))}
      </div>
      <Campo label="Valor (R$)" htmlFor="mv-valor">
        <Input id="mv-valor" inputMode="decimal" value={valor} onChange={(e) => setValor(e.target.value.replace(/[^\d,.]/g, ""))} className="font-mono" autoFocus />
      </Campo>
      {contas && conta && (
        <Campo label={tipo === "sangria" ? "Para onde vai o dinheiro" : "De onde vem o dinheiro"} htmlFor="mv-conta"
          ajuda={gaveta
            ? tipo === "sangria"
              ? `Sai de ${gaveta}. ${escolhida ? "Vira transferência para a conta escolhida." : "Fica como saída (ex.: pagou algo com o dinheiro da gaveta)."}`
              : `Entra em ${gaveta}. ${escolhida ? "Sai da conta escolhida (transferência)." : "Conta como entrada nova no financeiro."}`
            : "Sem conta padrão no financeiro: o movimento fica só no caixa."}>
          <Select id="mv-conta" value={escolhida} onChange={(e) => setConta({ ...conta, [tipo]: e.target.value })}>
            {tipo === "suprimento" && contas.contas.map((x) => <option key={x.id} value={x.id}>{x.nome}</option>)}
            <option value="">{tipo === "sangria" ? "Gasto / retirada (só sai da gaveta)" : "Dinheiro de fora (entrada nova)"}</option>
            {tipo === "sangria" && contas.contas.map((x) => <option key={x.id} value={x.id}>{x.nome}</option>)}
          </Select>
        </Campo>
      )}
      <Campo label="Motivo (opcional)" htmlFor="mv-desc">
        <Input id="mv-desc" placeholder={tipo === "sangria" ? "Ex.: pagamento do gelo, depósito no banco" : "Ex.: troco extra"} value={descricao} onChange={(e) => setDescricao(e.target.value)} maxLength={120} />
      </Campo>
      <Button type="submit" size="lg" className="w-full" disabled={enviando}>
        {enviando ? "Registrando…" : "Registrar"}
      </Button>
    </form>
  );
}

function FecharCaixa({ caixa, onFechado }: { caixa: ResumoCaixa; onFechado: () => void }) {
  const [contado, setContado] = useState("");
  const [obs, setObs] = useState("");
  const [resultado, setResultado] = useState<ResumoCaixa | null>(null);
  const c = contado.trim() ? paraCentavos(contado) : null;
  const diferenca = c != null ? c - caixa.dinheiro_esperado : null;

  const fechar = async (e: React.FormEvent) => {
    e.preventDefault();
    if (c == null) return toast.error("Conte o dinheiro da gaveta e informe o valor.");
    const { data, error } = await supabaseNavegador().rpc("fechar_caixa", { p_valor_contado: c, p_observacoes: obs || null });
    if (error) return toast.error(error.message);
    toast.success("Caixa fechado");
    setResultado(data as ResumoCaixa);
  };

  const r = resultado ?? caixa;
  const porPagamento = PAGAMENTOS.map((p) => ({
    ...p,
    total: r.vendas.filter((v) => v.pagamento === p.id).reduce((s, v) => s + v.total, 0),
  }));
  const fiados = r.fiados_recebidos ?? [];
  const fiadoDinheiro = fiados.filter((f) => f.pagamento === "dinheiro").reduce((s, f) => s + f.total, 0);

  return (
    <div className="space-y-5 px-5 pt-4 pb-6 pr-16 md:px-6 md:pt-6">
      <SheetTitle className="titulo text-3xl">{resultado ? "Caixa fechado" : "Fechar caixa"}</SheetTitle>
      <SheetDescription className="text-suave">Aberto em {hora.format(new Date(caixa.aberto_em))}</SheetDescription>

      <dl className="divide-y divide-borda rounded-2xl border border-borda px-4 text-sm">
        {porPagamento.map((p) => (
          <div key={p.id} className="flex justify-between py-2">
            <dt>{p.rotulo}</dt>
            <dd className="font-mono">{formatarPreco(p.total)}</dd>
          </div>
        ))}
        <div className="flex justify-between py-2 font-bold">
          <dt>Total vendido ({r.quantidade_vendas})</dt>
          <dd className="font-mono">{formatarPreco(r.total_vendas)}</dd>
        </div>
        {fiados.length > 0 && (
          <div className="py-2">
            <p className="flex justify-between font-bold">
              <span>Fiado recebido ({fiados.reduce((s, f) => s + f.quantidade, 0)})</span>
              <span className="font-mono">{formatarPreco(r.total_fiados_recebidos ?? 0)}</span>
            </p>
            {fiados.map((f) => (
              <p key={f.pagamento} className="flex justify-between text-suave">
                <span>{PAGAMENTOS.find((p) => p.id === f.pagamento)?.rotulo ?? f.pagamento}</span>
                <span className="font-mono">{formatarPreco(f.total)}</span>
              </p>
            ))}
          </div>
        )}
        {r.vendas.length > 0 && (
          <div className="py-2 text-suave">
            {(["balcao", "site"] as const).map((o) => {
              const t = r.vendas.filter((v) => v.origem === o).reduce((s, v) => s + v.total, 0);
              return t ? (
                <p key={o} className="flex justify-between">
                  <span>{NOMES_ORIGEM[o]}</span>
                  <span className="font-mono">{formatarPreco(t)}</span>
                </p>
              ) : null;
            })}
          </div>
        )}
      </dl>

      <dl className="divide-y divide-borda rounded-2xl border border-borda px-4 text-sm">
        <div className="flex justify-between py-2">
          <dt>Troco inicial</dt>
          <dd className="font-mono">{formatarPreco(r.valor_inicial)}</dd>
        </div>
        <div className="flex justify-between py-2">
          <dt>Vendas em dinheiro</dt>
          <dd className="font-mono">{formatarPreco(porPagamento.find((p) => p.id === "dinheiro")!.total)}</dd>
        </div>
        {fiadoDinheiro > 0 && (
          <div className="flex justify-between py-2">
            <dt>Fiado recebido em dinheiro</dt>
            <dd className="font-mono">+ {formatarPreco(fiadoDinheiro)}</dd>
          </div>
        )}
        <div className="flex justify-between py-2">
          <dt>Reforços</dt>
          <dd className="font-mono">+ {formatarPreco(r.suprimentos)}</dd>
        </div>
        <div className="flex justify-between py-2">
          <dt>Sangrias</dt>
          <dd className="font-mono">− {formatarPreco(r.sangrias)}</dd>
        </div>
        <div className="flex justify-between py-2 font-bold">
          <dt>Dinheiro esperado na gaveta</dt>
          <dd className="whitespace-nowrap pl-3 font-mono text-preco">{formatarPreco(r.dinheiro_esperado)}</dd>
        </div>
      </dl>

      {resultado ? (
        <>
          <p
            className={cn(
              "rounded-2xl p-4 text-center font-bold",
              (resultado.diferenca ?? 0) === 0 ? "bg-sucesso/15 text-sucesso" : "bg-rosa/15 text-rosa-texto",
            )}
          >
            Contado {formatarPreco(resultado.valor_contado ?? 0)} ·{" "}
            {(resultado.diferenca ?? 0) === 0
              ? "bateu certinho!"
              : `${(resultado.diferenca ?? 0) > 0 ? "sobrou" : "faltou"} ${formatarPreco(Math.abs(resultado.diferenca ?? 0))}`}
          </p>
          <Button size="lg" className="w-full" onClick={onFechado}>
            Concluir
          </Button>
        </>
      ) : (
        <form onSubmit={fechar} className="space-y-4">
          <Campo label="Dinheiro contado na gaveta (R$)" htmlFor="fc-contado">
            <Input
              id="fc-contado"
              inputMode="decimal"
              value={contado}
              onChange={(e) => setContado(e.target.value.replace(/[^\d,.]/g, ""))}
              className="font-mono text-lg"
            />
          </Campo>
          {diferenca != null && (
            <p className={cn("text-sm font-bold", diferenca === 0 ? "text-sucesso" : "text-rosa-texto")} aria-live="polite">
              {diferenca === 0 ? "Bate com o esperado." : `${diferenca > 0 ? "Sobra" : "Falta"} ${formatarPreco(Math.abs(diferenca))}`}
            </p>
          )}
          <Campo label="Observação (opcional)" htmlFor="fc-obs">
            <Input id="fc-obs" value={obs} onChange={(e) => setObs(e.target.value)} maxLength={300} />
          </Campo>
          <Button type="submit" size="lg" className="w-full">
            <Lock /> Fechar caixa
          </Button>
        </form>
      )}
    </div>
  );
}
