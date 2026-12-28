"use client";

import { useCallback, useEffect, useId, useMemo, useState } from "react";
import Link from "next/link";
import { HandCoins, MessageCircle, Pencil, Search, Undo2, X } from "lucide-react";
import { toast } from "sonner";
import { useConfiguracoes } from "@/lib/admin/config";
import { usePapel } from "@/lib/admin/sessao";
import { combina } from "@/lib/busca";
import { dataBR, devedores, diasEntre, hojeSP, linkCobranca, situacaoFiado, type Fiado, type PagamentoFiado, type SituacaoFiado } from "@/lib/fiado";
import { supabaseNavegador } from "@/lib/supabase/navegador";
import { calcularTarifa, formatarPercentual, maquininhaInicial, tarifaDaVenda, taxaDoCartao, type TarifasPagamento, type TipoCartao } from "@/lib/tarifas";
import { resumoOpcoes, type FormaPagamento } from "@/lib/tipos";
import { centavosParaCampo, cn, formatarPreco, paraCentavos } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Campo, Input, Select } from "@/components/ui/campos";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { CabecalhoPagina, Carregando, Cartao, Confirmar, Vazio } from "../ui";

type Aba = "abertos" | "quitados" | "cancelados";
const ABAS: { id: Aba; rotulo: string }[] = [
  { id: "abertos", rotulo: "Em aberto" },
  { id: "quitados", rotulo: "Pagos" },
  { id: "cancelados", rotulo: "Cancelados" },
];
const FORMAS: { id: FormaPagamento; rotulo: string }[] = [
  { id: "dinheiro", rotulo: "Dinheiro" },
  { id: "pix", rotulo: "Pix" },
  { id: "cartao", rotulo: "Cartão" },
];
const NOME_FORMA: Record<FormaPagamento, string> = { dinheiro: "Dinheiro", pix: "Pix", cartao: "Cartão" };

const SELO: Record<SituacaoFiado, { texto: string; classe: string }> = {
  vencido: { texto: "Vencido", classe: "bg-perigo-vivo text-preto" },
  hoje: { texto: "Vence hoje", classe: "bg-amarelo text-preto" },
  em_dia: { texto: "Em dia", classe: "bg-superficie-3 text-texto" },
  pago: { texto: "Pago", classe: "bg-sucesso-vivo text-preto" },
  cancelado: { texto: "Cancelado", classe: "bg-superficie-3 text-suave" },
};

const dataHora = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" });

type Acao = { tipo: "receber" | "editar"; fiado: Fiado } | { tipo: "estornar"; fiado: Fiado; pagamento: PagamentoFiado } | null;

export function PaginaFiados() {
  const papel = usePapel();
  const { config } = useConfiguracoes();
  const [aba, setAba] = useState<Aba>("abertos");
  const [fiados, setFiados] = useState<Fiado[] | null>(null);
  const [caixaAberto, setCaixaAberto] = useState<boolean | null>(null);
  const [busca, setBusca] = useState("");
  const [acao, setAcao] = useState<Acao>(null);
  const [versao, setVersao] = useState(0);
  const recarregar = useCallback(() => setVersao((v) => v + 1), []);

  useEffect(() => {
    let ativo = true;
    const sb = supabaseNavegador();
    Promise.all([sb.rpc("listar_fiados", { p_situacao: aba }), sb.rpc("resumo_caixa")]).then(([f, c]) => {
      if (!ativo) return;
      if (f.error) toast.error(f.error.message);
      setFiados(((f.data ?? []) as Fiado[]));
      setCaixaAberto(!c.error && !!c.data);
    });
    return () => { ativo = false; };
  }, [aba, versao]);

  const hoje = hojeSP();
  const lista = useMemo(() => {
    const l = fiados ?? [];
    return busca.trim() ? l.filter((f) => combina(`${f.cliente_nome} ${f.numero} ${f.cliente_telefone}`, busca)) : l;
  }, [fiados, busca]);
  const quemDeve = useMemo(() => (aba === "abertos" ? devedores(fiados ?? [], hoje) : []), [aba, fiados, hoje]);
  const aReceber = aba === "abertos" ? (fiados ?? []).reduce((s, f) => s + f.saldo, 0) : 0;
  const vencidos = aba === "abertos" ? (fiados ?? []).filter((f) => f.vencimento < hoje) : [];

  return (
    <div className="space-y-5">
      <CabecalhoPagina
        titulo="Fiados"
        descricao="Quem levou para pagar depois. O estoque já saiu; o dinheiro só entra no caixa quando a pessoa paga."
        acoes={<Button asChild size="sm"><Link href="/admin/pdv"><HandCoins /> Novo fiado no PDV</Link></Button>}
      />

      {caixaAberto === false && aba === "abertos" && (
        <p role="status" className="rounded-lg border border-borda bg-superficie p-3 text-sm">
          O caixa está fechado. Para receber um fiado, <Link href="/admin/pdv" className="font-semibold text-rosa-texto underline">abra o caixa no PDV</Link>.
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Situação dos fiados">
        {ABAS.map((a) => (
          <button key={a.id} type="button" role="tab" aria-selected={aba === a.id} onClick={() => { setAba(a.id); setFiados(null); }}
            className={cn("h-9 cursor-pointer rounded-full border px-4 text-sm font-medium", aba === a.id ? "border-rosa bg-rosa/10 text-rosa-texto" : "border-borda text-suave")}>
            {a.rotulo}
          </button>
        ))}
        <div className="relative ml-auto w-full sm:w-64">
          <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-suave" />
          <Input type="search" aria-label="Buscar fiado por nome ou número" placeholder="Buscar por nome ou número" value={busca} onChange={(e) => setBusca(e.target.value)} className="pl-9" />
        </div>
      </div>

      {fiados === null ? <Carregando /> : (
        <>
          {aba === "abertos" && fiados.length > 0 && (
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
              <Numero rotulo="A receber" valor={formatarPreco(aReceber)} destaque />
              <Numero rotulo={`Vencido (${vencidos.length})`} valor={formatarPreco(vencidos.reduce((s, f) => s + f.saldo, 0))} />
              <Numero rotulo="Pessoas devendo" valor={String(quemDeve.length)} />
            </div>
          )}

          {quemDeve.length > 1 && (
            <details className="rounded-card border border-borda bg-superficie p-3 sm:p-4">
              <summary className="cursor-pointer text-sm font-semibold">Quem deve quanto</summary>
              <ul className="mt-3 divide-y divide-borda text-sm">
                {quemDeve.map((d) => (
                  <li key={d.nome} className="flex items-baseline justify-between gap-3 py-2">
                    <button type="button" className="cursor-pointer text-left hover:text-rosa-texto" onClick={() => setBusca(d.nome)}>
                      {d.nome} <span className="text-xs text-suave">· {d.fiados} {d.fiados === 1 ? "fiado" : "fiados"}{d.vencido > 0 ? ` · ${formatarPreco(d.vencido)} vencido` : ""}</span>
                    </button>
                    <span className="font-mono font-semibold">{formatarPreco(d.saldo)}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}

          {lista.length === 0 ? (
            <Vazio
              titulo={busca ? "Nada encontrado" : aba === "abertos" ? "Ninguém devendo" : aba === "quitados" ? "Nenhum fiado pago" : "Nenhum fiado cancelado"}
              texto={aba === "abertos" && !busca ? "Para lançar um fiado, vá ao PDV, monte a venda e escolha Fiado no pagamento." : undefined}
            />
          ) : (
            <ul className="space-y-3" aria-label="Fiados">
              {lista.map((f) => (
                <CartaoFiado key={f.id} fiado={f} hoje={hoje} loja={config?.nome ?? "loja"} admin={papel === "admin"} caixaAberto={!!caixaAberto}
                  onAcao={setAcao} onMudou={recarregar} />
              ))}
            </ul>
          )}
        </>
      )}

      <Sheet open={!!acao} onOpenChange={(v) => !v && setAcao(null)}>
        <SheetContent rotuloFechar="Fechar" className="overflow-y-auto">
          {acao?.tipo === "receber" && <Receber key={acao.fiado.id} fiado={acao.fiado} onFeito={() => { setAcao(null); recarregar(); }} />}
          {acao?.tipo === "editar" && <Editar key={acao.fiado.id} fiado={acao.fiado} onFeito={() => { setAcao(null); recarregar(); }} />}
          {acao?.tipo === "estornar" && <Estornar key={acao.pagamento.id} fiado={acao.fiado} pagamento={acao.pagamento} onFeito={() => { setAcao(null); recarregar(); }} />}
        </SheetContent>
      </Sheet>
    </div>
  );
}

function Numero({ rotulo, valor, destaque }: { rotulo: string; valor: string; destaque?: boolean }) {
  return (
    <div className={cn("rounded-card border border-borda bg-superficie p-4", destaque && "border-rosa/60")}>
      <p className="rotulo text-suave">{rotulo}</p>
      <p className="mt-1 font-mono text-xl font-bold tabular-nums">{valor}</p>
    </div>
  );
}

function CartaoFiado({ fiado: f, hoje, loja, admin, caixaAberto, onAcao, onMudou }: {
  fiado: Fiado; hoje: string; loja: string; admin: boolean; caixaAberto: boolean;
  onAcao: (a: Acao) => void; onMudou: () => void;
}) {
  const situacao = situacaoFiado(f, hoje);
  const selo = SELO[situacao];
  const cobranca = linkCobranca(f, loja, hoje);
  const atraso = situacao === "vencido" ? diasEntre(f.vencimento, hoje) : 0;
  const cancelar = async () => {
    const { error } = await supabaseNavegador().rpc("cancelar_fiado", { p_pedido: f.id });
    if (error) {
      toast.error(error.message);
      return;
    }
    toast.success(`Fiado #${f.numero} cancelado. O estoque voltou.`);
    onMudou();
  };

  return (
    <li>
      <Cartao className="space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-base font-semibold">{f.cliente_nome}</p>
            <p className="text-xs text-suave">
              Fiado #{f.numero} · {dataHora.format(new Date(f.criado_em))}
              {f.cliente_telefone ? ` · ${f.cliente_telefone}` : ""}
            </p>
          </div>
          <span className={cn("rotulo rounded-full px-3 py-1 text-xs font-bold", selo.classe)}>
            {selo.texto}{situacao === "vencido" ? ` há ${atraso} ${atraso === 1 ? "dia" : "dias"}` : ""}
          </span>
        </div>

        <dl className="grid grid-cols-3 gap-2 text-sm">
          <div><dt className="text-xs text-suave">Total</dt><dd className="font-mono">{formatarPreco(f.total)}</dd></div>
          <div><dt className="text-xs text-suave">Pago</dt><dd className="font-mono">{formatarPreco(f.pago)}</dd></div>
          <div><dt className="text-xs text-suave">{f.status === "cancelado" ? "Vencimento" : "Falta"}</dt>
            <dd className={cn("font-mono", f.status !== "cancelado" && f.saldo > 0 && "font-bold text-preco")}>
              {f.status === "cancelado" ? dataBR(f.vencimento) : formatarPreco(f.saldo)}
            </dd></div>
        </dl>
        {f.status !== "cancelado" && f.saldo > 0 && <p className="text-xs text-suave">Vencimento: {dataBR(f.vencimento)}</p>}
        {f.observacoes && <p className="text-xs text-suave">Obs.: {f.observacoes}</p>}

        <details className="text-sm">
          <summary className="cursor-pointer text-xs font-medium text-suave">
            Itens ({f.itens.reduce((s, i) => s + i.quantidade, 0)}){f.pagamentos.length ? ` e pagamentos (${f.pagamentos.length})` : ""}
          </summary>
          <ul className="mt-2 divide-y divide-borda">
            {f.itens.map((i, n) => (
              <li key={n} className="flex justify-between gap-3 py-1.5">
                <span>{i.quantidade} × {i.nome}{i.opcoes?.length ? <small className="block text-suave">{resumoOpcoes(i.opcoes.map((o) => o.nome))}</small> : null}</span>
                <span className="shrink-0 font-mono">{formatarPreco(i.preco * i.quantidade)}</span>
              </li>
            ))}
            {f.desconto > 0 && <li className="flex justify-between py-1.5 text-suave"><span>Desconto</span><span className="font-mono">− {formatarPreco(f.desconto)}</span></li>}
          </ul>
          {f.pagamentos.length > 0 && (
            <ul className="mt-3 space-y-1.5" aria-label={`Pagamentos do fiado ${f.numero}`}>
              {f.pagamentos.map((p) => (
                <li key={p.id} className={cn("flex flex-wrap items-center justify-between gap-2 rounded-lg bg-superficie-2 px-3 py-2", p.estornado_em && "text-suave")}>
                  <span className={cn(p.estornado_em && "line-through")}>
                    {dataHora.format(new Date(p.criado_em))} · {NOME_FORMA[p.forma]}{p.tarifa > 0 ? ` (tarifa ${formatarPreco(p.tarifa)})` : ""}
                  </span>
                  <span className="flex items-center gap-2">
                    <span className={cn("font-mono", p.estornado_em && "line-through")}>{formatarPreco(p.valor)}</span>
                    {p.estornado_em ? <span className="text-xs">estornado</span> : admin && f.status === "fiado" && (
                      <Button variant="fantasma" size="icone-sm" aria-label={`Estornar pagamento de ${formatarPreco(p.valor)}`} title="Estornar pagamento"
                        onClick={() => onAcao({ tipo: "estornar", fiado: f, pagamento: p })}><Undo2 /></Button>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </details>

        {f.status === "fiado" && (
          <div className="flex flex-wrap gap-2">
            {f.saldo > 0 && (
              <Button size="sm" disabled={!caixaAberto} title={caixaAberto ? undefined : "Abra o caixa no PDV para receber"} onClick={() => onAcao({ tipo: "receber", fiado: f })}>
                <HandCoins /> Receber
              </Button>
            )}
            {cobranca && (
              <Button asChild size="sm" variant="whatsapp">
                <a href={cobranca} target="_blank" rel="noopener noreferrer"><MessageCircle /> Cobrar no WhatsApp</a>
              </Button>
            )}
            {f.saldo > 0 && <Button size="sm" variant="suave" onClick={() => onAcao({ tipo: "editar", fiado: f })}><Pencil /> Editar</Button>}
            {admin && f.pago === 0 && (
              <Confirmar titulo={`Cancelar o fiado #${f.numero}?`} descricao="Os itens voltam para o estoque. Use quando a pessoa devolveu ou o fiado foi lançado errado." rotuloConfirmar="Cancelar fiado" onConfirmar={cancelar}>
                <Button size="sm" variant="fantasma" className="text-suave"><X /> Cancelar</Button>
              </Confirmar>
            )}
          </div>
        )}
      </Cartao>
    </li>
  );
}

function Receber({ fiado: f, onFeito }: { fiado: Fiado; onFeito: () => void }) {
  const uid = useId();
  const [valor, setValor] = useState(centavosParaCampo(f.saldo));
  const [forma, setForma] = useState<FormaPagamento>("dinheiro");
  const [tarifas, setTarifas] = useState<TarifasPagamento | null>(null);
  const [maquininha, setMaquininha] = useState<string | null>(null);
  const [cartaoTipo, setCartaoTipo] = useState<TipoCartao | null>(null);
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    let ativo = true;
    supabaseNavegador().rpc("tarifas_pagamento").then(({ data, error }) => {
      if (!ativo || error || !data) return;
      const t = data as TarifasPagamento;
      setTarifas(t);
      setMaquininha(maquininhaInicial(t.maquininhas)?.id ?? null);
    });
    return () => { ativo = false; };
  }, []);

  const centavos = paraCentavos(valor);
  const valorInvalido = centavos == null || centavos <= 0 || centavos > f.saldo;
  const { bp, maquininha: maq } = tarifaDaVenda(tarifas, forma, maquininha, cartaoTipo);
  const faltaTipo = forma === "cartao" && !!maq && !cartaoTipo;
  const tarifa = centavos && !valorInvalido ? calcularTarifa(centavos, bp) : 0;
  const restante = centavos != null && !valorInvalido ? f.saldo - centavos : f.saldo;

  const enviar = async (e: React.FormEvent) => {
    e.preventDefault();
    if (valorInvalido || faltaTipo || enviando) return;
    setEnviando(true);
    try {
      const { data, error } = await supabaseNavegador().rpc("receber_fiado", {
        p_pedido: f.id,
        p_valor: centavos,
        p_forma: forma,
        p_maquininha: forma === "cartao" ? maq?.id ?? null : null,
        p_cartao_tipo: forma === "cartao" && maq ? cartaoTipo : null,
      });
      if (error) return toast.error(error.message);
      const r = data as { quitado: boolean; saldo: number };
      toast.success(r.quitado ? `Fiado #${f.numero} de ${f.cliente_nome} pago!` : `Recebido ${formatarPreco(centavos!)}. Falta ${formatarPreco(r.saldo)}.`);
      onFeito();
    } catch {
      toast.error("Falha de conexão. Confira o fiado antes de tentar de novo.");
    } finally { setEnviando(false); }
  };

  return (
    <form onSubmit={enviar} className="space-y-5 px-5 pt-4 pb-6 pr-16 md:px-6 md:pt-6">
      <SheetTitle className="titulo text-3xl">Receber fiado #{f.numero}</SheetTitle>
      <SheetDescription className="text-suave">{f.cliente_nome} · falta {formatarPreco(f.saldo)}. Pode receber tudo ou só uma parte.</SheetDescription>
      <Campo label="Valor recebido (R$)" htmlFor={`${uid}-valor`} erro={centavos != null && centavos > f.saldo ? `O máximo é ${formatarPreco(f.saldo)}.` : undefined}>
        <Input id={`${uid}-valor`} inputMode="decimal" value={valor} onChange={(e) => setValor(e.target.value.replace(/[^\d,.]/g, ""))} className="font-mono text-lg" aria-invalid={valorInvalido} autoFocus />
      </Campo>
      <div className="flex flex-wrap gap-1.5">
        {[...new Set([f.saldo, Math.round(f.saldo / 2)])].filter((v) => v > 0).map((v) => (
          <button key={v} type="button" onClick={() => setValor(centavosParaCampo(v))} className="h-7 cursor-pointer rounded-md border border-borda px-2 font-mono text-[11px] text-suave hover:border-rosa">
            {v === f.saldo ? `Tudo · ${formatarPreco(v)}` : `Metade · ${formatarPreco(v)}`}
          </button>
        ))}
      </div>
      <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Forma de pagamento">
        {FORMAS.map((p) => (
          <button key={p.id} type="button" role="radio" aria-checked={forma === p.id} onClick={() => setForma(p.id)}
            className={cn("h-10 cursor-pointer rounded-lg border text-sm font-medium", forma === p.id ? "border-rosa bg-rosa/10 text-rosa-texto" : "border-borda")}>
            {p.rotulo}
          </button>
        ))}
      </div>
      {forma === "cartao" && tarifas && maq && (
        <div className="space-y-2">
          <Select aria-label="Maquininha" value={maq.id} onChange={(e) => setMaquininha(e.target.value)}>
            {tarifas.maquininhas.map((m) => <option key={m.id} value={m.id}>{m.nome}</option>)}
          </Select>
          <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Tipo de cartão">
            {(["debito", "credito"] as const).map((t) => (
              <button key={t} type="button" role="radio" aria-checked={cartaoTipo === t} onClick={() => setCartaoTipo(t)}
                className={cn("h-10 cursor-pointer rounded-lg border text-sm font-medium", cartaoTipo === t ? "border-rosa bg-rosa/10 text-rosa-texto" : "border-borda")}>
                {t === "debito" ? "Débito" : "Crédito"} <span className="font-mono text-xs text-suave">{formatarPercentual(taxaDoCartao(maq, t))}</span>
              </button>
            ))}
          </div>
          {faltaTipo && <p className="text-xs text-amarelo-texto" role="status">Escolha débito ou crédito.</p>}
        </div>
      )}
      <dl className="space-y-1 rounded-lg bg-superficie-2 px-3 py-2 text-sm">
        {tarifa > 0 && <div className="flex justify-between"><dt>Tarifa ({formatarPercentual(bp)})</dt><dd className="font-mono">− {formatarPreco(tarifa)}</dd></div>}
        <div className="flex justify-between"><dt>{forma === "dinheiro" ? "Entra na gaveta" : "Entra no financeiro"}</dt><dd className="font-mono">{formatarPreco(Math.max((centavos ?? 0) - tarifa, 0))}</dd></div>
        <div className="flex justify-between font-semibold"><dt>Depois disso, falta</dt><dd className="font-mono">{formatarPreco(restante)}</dd></div>
      </dl>
      <Button type="submit" size="lg" className="w-full" disabled={valorInvalido || faltaTipo || enviando}>
        {enviando ? "Registrando…" : `Receber ${centavos && !valorInvalido ? formatarPreco(centavos) : ""}`}
      </Button>
    </form>
  );
}

function Editar({ fiado: f, onFeito }: { fiado: Fiado; onFeito: () => void }) {
  const uid = useId();
  const [vencimento, setVencimento] = useState(f.vencimento);
  const [telefone, setTelefone] = useState(f.cliente_telefone);
  const [obs, setObs] = useState(f.observacoes);
  const [enviando, setEnviando] = useState(false);
  const enviar = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!vencimento || enviando) return;
    setEnviando(true);
    try {
      const { error } = await supabaseNavegador().rpc("editar_fiado", { p_pedido: f.id, p_vencimento: vencimento, p_telefone: telefone, p_observacoes: obs.trim() || null });
      if (error) return toast.error(error.message);
      toast.success("Fiado atualizado");
      onFeito();
    } finally { setEnviando(false); }
  };
  return (
    <form onSubmit={enviar} className="space-y-5 px-5 pt-4 pb-6 pr-16 md:px-6 md:pt-6">
      <SheetTitle className="titulo text-3xl">Editar fiado #{f.numero}</SheetTitle>
      <SheetDescription className="text-suave">{f.cliente_nome}</SheetDescription>
      <Campo label="Vencimento" htmlFor={`${uid}-venc`}>
        <Input id={`${uid}-venc`} type="date" value={vencimento} onChange={(e) => setVencimento(e.target.value)} />
      </Campo>
      <Campo label="WhatsApp" htmlFor={`${uid}-tel`}>
        <Input id={`${uid}-tel`} inputMode="tel" value={telefone} onChange={(e) => setTelefone(e.target.value)} maxLength={20} />
      </Campo>
      <Campo label="Observação" htmlFor={`${uid}-obs`}>
        <Input id={`${uid}-obs`} value={obs} onChange={(e) => setObs(e.target.value)} maxLength={300} />
      </Campo>
      <Button type="submit" size="lg" className="w-full" disabled={!vencimento || enviando}>{enviando ? "Salvando…" : "Salvar"}</Button>
    </form>
  );
}

function Estornar({ fiado: f, pagamento: p, onFeito }: { fiado: Fiado; pagamento: PagamentoFiado; onFeito: () => void }) {
  const uid = useId();
  const [motivo, setMotivo] = useState("");
  const [enviando, setEnviando] = useState(false);
  const enviar = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!motivo.trim() || enviando) return;
    setEnviando(true);
    try {
      const { error } = await supabaseNavegador().rpc("estornar_pagamento_fiado", { p_pagamento: p.id, p_motivo: motivo.trim() });
      if (error) return toast.error(error.message);
      toast.success(`Pagamento de ${formatarPreco(p.valor)} estornado. O fiado volta a dever esse valor.`);
      onFeito();
    } finally { setEnviando(false); }
  };
  return (
    <form onSubmit={enviar} className="space-y-5 px-5 pt-4 pb-6 pr-16 md:px-6 md:pt-6">
      <SheetTitle className="titulo text-3xl">Estornar pagamento</SheetTitle>
      <SheetDescription className="text-suave">
        Fiado #{f.numero} · {f.cliente_nome} · {NOME_FORMA[p.forma]} {formatarPreco(p.valor)}. O valor sai do financeiro{p.forma === "dinheiro" ? " e, se o caixa desse pagamento ainda estiver aberto, da gaveta" : ""}.
      </SheetDescription>
      <Campo label="Motivo" htmlFor={`${uid}-motivo`}>
        <Input id={`${uid}-motivo`} value={motivo} onChange={(e) => setMotivo(e.target.value)} maxLength={200} placeholder="Ex.: lançado em duplicidade" autoFocus />
      </Campo>
      <Button type="submit" size="lg" variant="perigo" className="w-full" disabled={!motivo.trim() || enviando}>{enviando ? "Estornando…" : "Estornar"}</Button>
    </form>
  );
}
