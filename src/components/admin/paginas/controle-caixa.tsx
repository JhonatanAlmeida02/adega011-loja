"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { supabaseNavegador } from "@/lib/supabase/navegador";
import { formatarPreco, cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/campos";
import { CabecalhoPagina, Carregando, Cartao, Vazio } from "../ui";

type Caixa = {
  id: string; aberto_em: string; fechado_em: string | null; valor_inicial: number;
  valor_contado: number | null; resumo: Record<string, unknown> | null; observacoes: string | null;
};
type Movimento = { id: string; tipo: "sangria" | "suprimento"; valor: number; descricao: string | null; criado_em: string };
type Pedido = {
  id: string; numero: number | string | null; criado_em: string; status: string; origem: string;
  pagamento: string; pagamentos: { forma: string; valor: number }[] | null; total: number; desconto: number | null; itens: Array<Record<string, unknown>> | null;
};
type PagamentoFiado = {
  id: string; valor: number; forma: string; criado_em: string; estornado_em: string | null;
  fiados: { pedidos: { numero: number; cliente_nome: string } | null } | null;
};
const hoje = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
const dataHora = (v?: string | null) => v ? new Date(v).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }) : "—";
const pagamentoNome: Record<string, string> = { dinheiro: "Dinheiro", pix: "Pix", cartao: "Cartão" };
const origemNome: Record<string, string> = { balcao: "Balcão", site: "Site" };
const num = (v: unknown) => Number(v ?? 0) || 0;

export function PaginaControleCaixa() {
  const [de, setDe] = useState(() => hoje().slice(0, 8) + "01");
  const [ate, setAte] = useState(hoje);
  const [caixas, setCaixas] = useState<Caixa[]>([]);
  const [selecionado, setSelecionado] = useState("");
  const [movimentos, setMovimentos] = useState<Movimento[]>([]);
  const [pedidos, setPedidos] = useState<Pedido[]>([]);
  const [fiados, setFiados] = useState<PagamentoFiado[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState("");
  const [detalheCarregando, setDetalheCarregando] = useState(false);

  const carregar = useCallback(async () => {
    setCarregando(true); setErro("");
    try {
      const inicio = new Date(de + "T00:00:00-03:00").toISOString();
      const fim = new Date(ate + "T23:59:59.999-03:00").toISOString();
      const { data, error } = await supabaseNavegador().from("caixas").select("id,aberto_em,fechado_em,valor_inicial,valor_contado,resumo,observacoes")
        .gte("aberto_em", inicio).lte("aberto_em", fim).order("aberto_em", { ascending: false });
      if (error) throw error;
      const lista = (data ?? []) as Caixa[];
      setCaixas(lista);
      setSelecionado((atual) => lista.some((c) => c.id === atual) ? atual : lista[0]?.id ?? "");
    } catch (e) {
      console.error("[controle-caixa] Falha ao carregar sessões:", e);
      setErro("Não foi possível carregar o histórico de caixas. Verifique sua permissão e tente novamente.");
    } finally { setCarregando(false); }
  }, [de, ate]);

  // A carga depende do filtro e sincroniza a tela com os dados remotos.
  // (Antes, "\n" literais deixavam este useEffect dentro do comentário e a tela
  // ficava em "Carregando…" para sempre.)
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void carregar(); }, [carregar]);

  useEffect(() => {
    // Sem sessão escolhida a tela mostra "Nenhum caixa no período"; nada a buscar
    if (!selecionado) return;
    let ativo = true;
    const buscar = async () => {
      setDetalheCarregando(true); setErro("");
      try {
        const db = supabaseNavegador();
        const [m, p, f] = await Promise.all([
          db.from("caixa_movimentos").select("*").eq("caixa_id", selecionado).order("criado_em", { ascending: true }),
          db.from("pedidos").select("id,numero,criado_em,status,origem,pagamento,pagamentos,total,desconto,itens").eq("caixa_id", selecionado).not("status", "in", "(cancelado,fiado)").order("criado_em", { ascending: true }),
          db.from("fiado_pagamentos").select("id,valor,forma,criado_em,estornado_em,fiados(pedidos(numero,cliente_nome))").eq("caixa_id", selecionado).order("criado_em", { ascending: true }),
        ]);
        if (m.error) throw m.error;
        if (p.error) throw p.error;
        if (ativo) {
          setMovimentos((m.data ?? []) as Movimento[]);
          setPedidos((p.data ?? []) as Pedido[]);
          // Sem a tabela de fiados (banco ainda sem a migration), a tela segue sem eles
          setFiados(f.error ? [] : ((f.data ?? []) as unknown as PagamentoFiado[]));
        }
      } catch (e) {
        console.error("[controle-caixa] Falha ao carregar detalhes:", e);
        if (ativo) setErro("Não foi possível carregar as vendas e movimentações desta sessão.");
      } finally { if (ativo) setDetalheCarregando(false); }
    };
    void buscar();
    return () => { ativo = false; };
  }, [selecionado]);

  const caixa = caixas.find((c) => c.id === selecionado) ?? null;
  const resumo = useMemo(() => {
    const porPagamento = new Map<string, { qtd: number; total: number }>();
    const porOrigem = new Map<string, { qtd: number; total: number }>();
    const produtos = new Map<string, { quantidade: number; total: number }>();
    for (const p of pedidos) {
      const rateio = p.pagamentos?.length ? p.pagamentos : [{ forma: p.pagamento, valor: p.total }];
      for (const parcela of rateio) {
        const pg = porPagamento.get(parcela.forma) ?? { qtd: 0, total: 0 };
        pg.qtd++; pg.total += num(parcela.valor); porPagamento.set(parcela.forma, pg);
      }
      const og = porOrigem.get(p.origem) ?? { qtd: 0, total: 0 };
      og.qtd++; og.total += num(p.total); porOrigem.set(p.origem, og);
      for (const item of p.itens ?? []) {
        const nome = String(item.nome ?? item.descricao ?? "Produto");
        const qtd = num(item.quantidade);
        const linha = produtos.get(nome) ?? { quantidade: 0, total: 0 };
        linha.quantidade += qtd; linha.total += num(item.preco) * qtd; produtos.set(nome, linha);
      }
    }
    const dinheiro = porPagamento.get("dinheiro")?.total ?? 0;
    const suprimentos = movimentos.filter((m) => m.tipo === "suprimento").reduce((s, m) => s + num(m.valor), 0);
    const sangrias = movimentos.filter((m) => m.tipo === "sangria").reduce((s, m) => s + num(m.valor), 0);
    const fiadosValidos = fiados.filter((x) => !x.estornado_em);
    const fiadoDinheiro = fiadosValidos.filter((x) => x.forma === "dinheiro").reduce((s, x) => s + num(x.valor), 0);
    const fiadoTotal = fiadosValidos.reduce((s, x) => s + num(x.valor), 0);
    const esperado = num(caixa?.valor_inicial) + dinheiro + fiadoDinheiro + suprimentos - sangrias;
    return {
      total: pedidos.reduce((s, p) => s + num(p.total), 0), quantidade: pedidos.length, dinheiro, fiadoDinheiro, fiadoTotal, suprimentos, sangrias, esperado,
      contado: caixa?.valor_contado ?? null, diferenca: caixa?.valor_contado == null ? null : num(caixa.valor_contado) - esperado,
      porPagamento: [...porPagamento.entries()].sort((a,b) => b[1].total-a[1].total),
      porOrigem: [...porOrigem.entries()].sort((a,b) => b[1].total-a[1].total),
      produtos: [...produtos.entries()].map(([nome,v]) => ({ nome, ...v })).sort((a,b) => b.total-a.total),
    };
  }, [pedidos, movimentos, fiados, caixa]);

  return (
    <div className="space-y-6">
      <CabecalhoPagina titulo="Controle de caixa" descricao="Histórico de aberturas, vendas, movimentações e conferência de fechamento." />
      <div className="flex flex-wrap items-end gap-3 print:hidden">
        <label className="text-sm">De<Input aria-label="Data inicial" type="date" value={de} max={ate} onChange={(e) => setDe(e.target.value)} className="mt-1 h-10 w-40" /></label>
        <label className="text-sm">Até<Input aria-label="Data final" type="date" value={ate} min={de} onChange={(e) => setAte(e.target.value)} className="mt-1 h-10 w-40" /></label>
        <Button type="button" onClick={() => void carregar()} disabled={carregando}>Atualizar</Button>
        <Button type="button" variant="suave" onClick={() => window.print()}>Imprimir relatório</Button>
      </div>
      {erro && <div role="alert" className="rounded-lg border border-borda p-3 text-sm text-perigo">{erro}</div>}
      {carregando ? <Carregando /> : caixas.length === 0 ? <Vazio titulo="Nenhum caixa no período" texto="Não há sessões de caixa abertas nas datas selecionadas." /> : (
        <>
          <Cartao>
            <h2 className="titulo mb-3 text-xl">Sessões de caixa</h2>
            <div className="space-y-2">
              {caixas.map((c) => (
                <button key={c.id} type="button" onClick={() => setSelecionado(c.id)} aria-pressed={selecionado === c.id}
                  className={cn("flex w-full flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-left transition-colors", selecionado === c.id ? "border-rosa bg-rosa/10" : "border-borda hover:border-rosa/60")}>
                  <span><strong className="block">{dataHora(c.aberto_em)}</strong><span className="text-xs text-suave">{c.fechado_em ? "Fechado" : "Aberto"}{c.fechado_em ? " · " + dataHora(c.fechado_em) : " · Em andamento"}</span></span>
                  <span className="font-mono text-sm">Inicial: {formatarPreco(c.valor_inicial)}</span>
                  <span className="text-xs font-bold">{selecionado === c.id ? "Selecionado" : "Ver detalhes"}</span>
                </button>
              ))}
            </div>
          </Cartao>
          {caixa && (
            <div className="space-y-6" aria-live="polite">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div><h2 className="titulo text-2xl">Resumo da sessão</h2><p className="text-sm text-suave">{dataHora(caixa.aberto_em)} até {dataHora(caixa.fechado_em)}</p></div>
                <span className={cn("rounded-full px-3 py-1 text-xs font-bold", caixa.fechado_em ? "bg-superficie-3" : "bg-sucesso/15 text-sucesso")}>{caixa.fechado_em ? "Fechado" : "Aberto"}</span>
              </div>
              {detalheCarregando ? <Carregando /> : (
                <>
                  <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
                    <Numero rotulo="Vendas registradas" valor={formatarPreco(resumo.total)} />
                    <Numero rotulo="Pedidos" valor={String(resumo.quantidade)} />
                    <Numero rotulo="Dinheiro vendido" valor={formatarPreco(resumo.dinheiro)} />
                    <Numero rotulo="Pix" valor={formatarPreco(resumo.porPagamento.find(([k])=>k==="pix")?.[1].total ?? 0)} />
                    <Numero rotulo="Cartão" valor={formatarPreco(resumo.porPagamento.find(([k])=>k==="cartao")?.[1].total ?? 0)} />
                    <Numero rotulo="Troco inicial" valor={formatarPreco(caixa.valor_inicial)} />
                  </div>
                  <Cartao>
                    <h3 className="titulo mb-3 text-xl">Conferência do fechamento</h3>
                    <div className="space-y-2 text-sm">
                      <Linha rotulo="Troco inicial" valor={caixa.valor_inicial} />
                      <Linha rotulo="Vendas em dinheiro" valor={resumo.dinheiro} />
                      {resumo.fiadoDinheiro > 0 && <Linha rotulo="Fiado recebido em dinheiro" valor={resumo.fiadoDinheiro} />}
                      <Linha rotulo="Reforços" valor={resumo.suprimentos} />
                      <Linha rotulo="Sangrias / retiradas" valor={-resumo.sangrias} />
                      <Linha rotulo="Dinheiro esperado na gaveta" valor={resumo.esperado} forte />
                      <Linha rotulo="Dinheiro contado no fechamento" valor={resumo.contado} />
                      {resumo.diferenca !== null && <Linha rotulo={resumo.diferenca < 0 ? "Falta" : "Sobra"} valor={Math.abs(resumo.diferenca)} forte />}
                    </div>
                    <p className="mt-3 text-xs text-suave">Pix e cartão entram no total vendido, mas não compõem o dinheiro esperado na gaveta.</p>
                    {caixa.observacoes && <p className="mt-3 text-sm"><strong>Observações:</strong> {caixa.observacoes}</p>}
                  </Cartao>
                  <div className="grid gap-6 md:grid-cols-2">
                    <Cartao><h3 className="titulo mb-3 text-xl">Vendas por pagamento</h3>{resumo.porPagamento.length ? resumo.porPagamento.map(([k,v])=><Linha key={k} rotulo={pagamentoNome[k] ?? k} valor={v.total} complemento={String(v.qtd)+" venda(s)"} />) : <p className="text-sm text-suave">Sem vendas.</p>}</Cartao>
                    <Cartao><h3 className="titulo mb-3 text-xl">Vendas por origem</h3>{resumo.porOrigem.length ? resumo.porOrigem.map(([k,v])=><Linha key={k} rotulo={origemNome[k] ?? k} valor={v.total} complemento={String(v.qtd)+" venda(s)"} />) : <p className="text-sm text-suave">Sem vendas.</p>}</Cartao>
                  </div>
                  <Cartao>
                    <h3 className="titulo mb-3 text-xl">Produtos vendidos</h3>
                    {resumo.produtos.length ? <div className="overflow-x-auto"><table className="w-full min-w-[420px] text-sm"><thead><tr className="rotulo text-left text-suave"><th className="pb-2">Produto</th><th className="pb-2 text-right">Qtd.</th><th className="pb-2 text-right">Total</th></tr></thead><tbody className="divide-y divide-borda">{resumo.produtos.map(p=><tr key={p.nome}><td className="py-2">{p.nome}</td><td className="py-2 text-right font-mono">{p.quantidade}</td><td className="py-2 text-right font-mono">{formatarPreco(p.total)}</td></tr>)}</tbody></table></div> : <p className="text-sm text-suave">Nenhum item encontrado.</p>}
                  </Cartao>
                  <Cartao>
                    <h3 className="titulo mb-3 text-xl">Vendas da sessão</h3>
                    {pedidos.length ? <div className="overflow-x-auto"><table className="w-full min-w-[620px] text-sm"><thead><tr className="rotulo text-left text-suave"><th className="pb-2">Pedido</th><th className="pb-2">Horário</th><th className="pb-2">Origem</th><th className="pb-2">Pagamento</th><th className="pb-2 text-right">Total</th></tr></thead><tbody className="divide-y divide-borda">{pedidos.map(p=><tr key={p.id}><td className="py-2 font-mono">#{p.numero ?? p.id.slice(0,8)}</td><td className="py-2">{dataHora(p.criado_em)}</td><td className="py-2">{origemNome[p.origem] ?? p.origem}</td><td className="py-2">{p.pagamentos?.length ? p.pagamentos.map(x => `${pagamentoNome[x.forma] ?? x.forma}: ${formatarPreco(x.valor)}`).join(" + ") : pagamentoNome[p.pagamento] ?? p.pagamento}</td><td className="py-2 text-right font-mono">{formatarPreco(p.total)}</td></tr>)}</tbody></table></div> : <p className="text-sm text-suave">Nenhuma venda vinculada a esta sessão.</p>}
                  </Cartao>
                  {fiados.length > 0 && (
                    <Cartao>
                      <h3 className="titulo mb-3 text-xl">Fiado recebido nesta sessão</h3>
                      <div className="divide-y divide-borda">
                        {fiados.map((x) => (
                          <div key={x.id} className={cn("flex flex-wrap justify-between gap-2 py-3 text-sm", x.estornado_em && "text-suave line-through")}>
                            <div><strong>Fiado #{x.fiados?.pedidos?.numero ?? "—"} · {x.fiados?.pedidos?.cliente_nome ?? ""}</strong><p className="text-xs text-suave">{dataHora(x.criado_em)} · {pagamentoNome[x.forma] ?? x.forma}{x.estornado_em ? " · estornado" : ""}</p></div>
                            <strong className="font-mono">+ {formatarPreco(x.valor)}</strong>
                          </div>
                        ))}
                      </div>
                      <p className="mt-3 text-xs text-suave">Total recebido: {formatarPreco(resumo.fiadoTotal)}. Fiado não conta como venda do caixa: a venda foi no dia em que a pessoa levou.</p>
                    </Cartao>
                  )}
                  <Cartao>
                    <h3 className="titulo mb-3 text-xl">Movimentações do caixa</h3>
                    {movimentos.length ? <div className="divide-y divide-borda">{movimentos.map(m=><div key={m.id} className="flex flex-wrap justify-between gap-2 py-3 text-sm"><div><strong>{m.tipo === "sangria" ? "Sangria / retirada" : "Reforço"}</strong><p className="text-xs text-suave">{dataHora(m.criado_em)}{m.descricao ? " · "+m.descricao : ""}</p></div><strong className="font-mono">{m.tipo === "sangria" ? "− " : "+ "}{formatarPreco(m.valor)}</strong></div>)}</div> : <p className="text-sm text-suave">Nenhuma movimentação registrada.</p>}
                  </Cartao>
                </>
              )}
            </div>
          )}
        </>
      )}
      <style jsx global>{`@media print { .print\\:hidden { display: none !important; } body { background: white !important; } }`}</style>
    </div>
  );
}

function Numero({ rotulo, valor }: { rotulo: string; valor: string }) {
  return <div className="rounded-card border border-borda bg-superficie p-4"><p className="rotulo text-suave">{rotulo}</p><p className="mt-1 font-mono text-xl font-bold tabular-nums">{valor}</p></div>;
}
function Linha({ rotulo, valor, forte, complemento }: { rotulo: string; valor: number | null; forte?: boolean; complemento?: string }) {
  return <div className={cn("flex items-baseline justify-between gap-3 py-1.5", forte && "border-t border-borda pt-2 font-bold")}><span>{rotulo}{complemento && <span className="ml-2 text-xs font-normal text-suave">{complemento}</span>}</span><span className="font-mono tabular-nums">{valor === null ? "—" : valor < 0 ? "− " + formatarPreco(-valor) : formatarPreco(valor)}</span></div>;
}
