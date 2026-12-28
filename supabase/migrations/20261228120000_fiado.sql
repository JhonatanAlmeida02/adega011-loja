-- Fiado: venda para pagar depois.
--
-- O fiado é um pedido do balcão com status e pagamento 'fiado':
--   * o estoque sai na hora (a pessoa levou os itens), com motivo 'fiado';
--   * conta como venda nos relatórios no dia em que foi feito (faturamento,
--     mais vendidos, lucro), mas NÃO entra no caixa nem no financeiro;
--   * cada pagamento (inteiro ou em parcelas) entra no caixa aberto e no
--     financeiro no dia em que foi recebido: dinheiro na conta do caixa,
--     Pix e cartão na conta padrão de vendas, já sem a tarifa;
--   * cancelar devolve o estoque (só sem pagamentos válidos).
--
-- O status do pedido de fiado nunca vira 'concluido' (isso lançaria a venda
-- inteira no financeiro, em dobro). A situação (em aberto / quitado) sai da
-- soma dos pagamentos. Mudar status de/para 'fiado' só pelas funções daqui.

alter table public.pedidos drop constraint if exists pedidos_status_check;
alter table public.pedidos add constraint pedidos_status_check
  check (status in ('novo', 'confirmado', 'em_entrega', 'concluido', 'cancelado', 'fiado'));
alter table public.pedidos drop constraint if exists pedidos_pagamento_check;
alter table public.pedidos add constraint pedidos_pagamento_check
  check (pagamento in ('pix', 'cartao', 'dinheiro', 'fiado'));

alter table public.estoque_movimentos drop constraint if exists estoque_movimentos_motivo_check;
alter table public.estoque_movimentos add constraint estoque_movimentos_motivo_check
  check (motivo in ('pedido', 'cancelamento', 'reativacao', 'venda_balcao', 'entrada', 'ajuste', 'fiado'));

create table public.fiados (
  pedido_id uuid primary key references public.pedidos (id) on delete cascade,
  vencimento date not null,
  observacoes text not null default '' check (char_length(observacoes) <= 300),
  -- Caixa aberto quando o fiado foi lançado (só para consulta; não soma no caixa)
  caixa_id uuid references public.caixas (id) on delete set null,
  quitado_em timestamptz,
  criado_em timestamptz not null default now(),
  criado_por uuid default auth.uid()
);
create index fiados_aberto_vencimento on public.fiados (vencimento) where quitado_em is null;

create table public.fiado_pagamentos (
  id uuid primary key default gen_random_uuid(),
  pedido_id uuid not null references public.fiados (pedido_id) on delete cascade,
  valor integer not null check (valor > 0),
  forma text not null check (forma in ('dinheiro', 'pix', 'cartao')),
  maquininha_id uuid references public.maquininhas (id) on delete set null,
  maquininha_nome text,
  cartao_tipo text check (cartao_tipo in ('debito', 'credito')),
  tarifa integer not null default 0 check (tarifa >= 0 and tarifa <= valor),
  caixa_id uuid not null references public.caixas (id),
  conta_id uuid references public.financeiro_contas (id),
  lancamento_id uuid unique references public.financeiro_lancamentos (id),
  estornado_em timestamptz,
  estorno_motivo text,
  criado_em timestamptz not null default now(),
  criado_por uuid default auth.uid()
);
create index fiado_pagamentos_pedido on public.fiado_pagamentos (pedido_id);
create index fiado_pagamentos_caixa on public.fiado_pagamentos (caixa_id);

alter table public.fiados enable row level security;
alter table public.fiado_pagamentos enable row level security;
revoke all on public.fiados, public.fiado_pagamentos from public, anon, authenticated;
grant select on public.fiados, public.fiado_pagamentos to authenticated;
create policy fiados_equipe_le on public.fiados for select to authenticated using ((select public.is_equipe()));
create policy fiado_pagamentos_equipe_le on public.fiado_pagamentos for select to authenticated using ((select public.is_equipe()));

/** Quanto já foi pago (pagamentos não estornados) de um fiado. */
create function privado.fiado_pago(p_pedido uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(sum(valor), 0)::integer from public.fiado_pagamentos where pedido_id = p_pedido and estornado_em is null;
$$;
revoke all on function privado.fiado_pago(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- Proteção: o pedido de fiado só muda pelas funções do fiado
-- ---------------------------------------------------------------------
create function privado.proteger_fiado()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(current_setting('adega.fiado', true), '') = 'on' then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if tg_op = 'DELETE' then
    if exists (select 1 from public.fiado_pagamentos where pedido_id = old.id and estornado_em is null) then
      raise exception 'Este fiado tem pagamentos. Estorne os pagamentos antes de apagar.';
    end if;
    return old;
  end if;
  if new.status is distinct from old.status
     and (old.status = 'fiado' or new.status = 'fiado' or old.pagamento = 'fiado') then
    raise exception 'O fiado é alterado pela tela Fiados.';
  end if;
  return new;
end;
$$;
revoke all on function privado.proteger_fiado() from public, anon, authenticated;
create trigger pedidos_proteger_fiado before update of status or delete on public.pedidos
  for each row execute function privado.proteger_fiado();

-- ---------------------------------------------------------------------
-- Lançar fiado (equipe)
-- ---------------------------------------------------------------------
create function public.registrar_fiado(
  p_itens jsonb,
  p_cliente_nome text,
  p_vencimento date,
  p_telefone text default null,
  p_desconto integer default 0,
  p_observacoes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_nome text := left(btrim(coalesce(p_cliente_nome, '')), 80);
  v_telefone text := left(regexp_replace(coalesce(p_telefone, ''), '[^0-9]', '', 'g'), 20);
  v_hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  v_desconto integer := greatest(coalesce(p_desconto, 0), 0);
  v_montado jsonb;
  v_itens jsonb;
  v_subtotal integer;
  v_total integer;
  v_id uuid;
  v_numero bigint;
begin
  perform privado.exigir_equipe();
  if v_nome = '' then raise exception 'Informe o nome de quem levou.'; end if;
  if p_vencimento is null then raise exception 'Informe a data de vencimento.'; end if;
  if p_vencimento < v_hoje then raise exception 'O vencimento não pode ser antes de hoje.'; end if;
  if p_vencimento > v_hoje + 366 then raise exception 'O vencimento pode ser de até um ano.'; end if;
  if char_length(coalesce(p_observacoes, '')) > 300 then raise exception 'A observação pode ter até 300 caracteres.'; end if;

  v_montado := privado.montar_itens(p_itens);
  v_itens := v_montado -> 'itens';
  v_subtotal := (v_montado ->> 'subtotal')::integer;
  if v_desconto > v_subtotal then raise exception 'O desconto é maior que o valor do fiado.'; end if;
  v_total := v_subtotal - v_desconto;
  if v_total <= 0 then raise exception 'O fiado precisa ter valor.'; end if;

  perform set_config('adega.fiado', 'on', true);
  insert into public.pedidos (
    cliente_nome, cliente_telefone, tipo, pagamento, itens, subtotal, taxa, desconto, total,
    status, origem, caixa_id, atendente, observacoes
  ) values (
    v_nome, v_telefone, 'balcao', 'fiado', v_itens, v_subtotal, 0, v_desconto, v_total,
    'fiado', 'balcao', null, auth.uid(), nullif(left(btrim(coalesce(p_observacoes, '')), 300), '')
  )
  returning id, numero into v_id, v_numero;

  insert into public.fiados (pedido_id, vencimento, observacoes, caixa_id)
  values (v_id, p_vencimento, left(btrim(coalesce(p_observacoes, '')), 300), privado.caixa_aberto());

  perform privado.baixar_estoque(v_id, v_itens, 'fiado', v_numero);
  perform set_config('adega.fiado', '', true);

  return jsonb_build_object(
    'id', v_id, 'numero', v_numero, 'itens', v_itens,
    'subtotal', v_subtotal, 'desconto', v_desconto, 'total', v_total,
    'vencimento', p_vencimento, 'cliente', v_nome, 'criado_em', now()
  );
end;
$$;

-- ---------------------------------------------------------------------
-- Receber (inteiro ou parcela) no caixa aberto (equipe)
-- ---------------------------------------------------------------------
create function public.receber_fiado(
  p_pedido uuid,
  p_valor integer,
  p_forma text,
  p_maquininha uuid default null,
  p_cartao_tipo text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_caixa uuid := privado.caixa_aberto();
  v_pedido public.pedidos%rowtype;
  v_fiado public.fiados%rowtype;
  v_pago integer;
  v_saldo integer;
  m public.maquininhas%rowtype;
  v_tipo text;
  v_bp integer := 0;
  v_tarifa integer := 0;
  v_maquininha_nome text;
  v_conta uuid;
  v_lancamento uuid;
  v_id uuid;
  v_quitado boolean;
begin
  perform privado.exigir_equipe();
  if v_caixa is null then raise exception 'Abra o caixa no PDV antes de receber.'; end if;
  if p_forma is null or p_forma not in ('dinheiro', 'pix', 'cartao') then raise exception 'Escolha dinheiro, Pix ou cartão.'; end if;
  if p_forma <> 'cartao' and (p_maquininha is not null or p_cartao_tipo is not null) then
    raise exception 'Maquininha só vale para pagamento no cartão.';
  end if;

  -- Mesma ordem de travas das vendas (estoque → pedido → financeiro)
  perform pg_advisory_xact_lock(11011011);
  select * into v_fiado from public.fiados where pedido_id = p_pedido for update;
  if not found then raise exception 'Fiado não encontrado.'; end if;
  select * into v_pedido from public.pedidos where id = p_pedido;
  if v_pedido.status <> 'fiado' then raise exception 'Este fiado foi cancelado.'; end if;

  v_pago := privado.fiado_pago(p_pedido);
  v_saldo := v_pedido.total - v_pago;
  if v_saldo <= 0 then raise exception 'Este fiado já está pago.'; end if;
  if p_valor is null or p_valor <= 0 then raise exception 'Informe o valor recebido.'; end if;
  if p_valor > v_saldo then
    raise exception 'O valor é maior que o que falta (R$ %).', replace(to_char(v_saldo / 100.0, 'FM999999990.00'), '.', ',');
  end if;

  if p_forma = 'cartao' then
    if p_cartao_tipo is not null and p_cartao_tipo not in ('debito', 'credito') then raise exception 'Escolha débito ou crédito.'; end if;
    if p_maquininha is not null then
      select * into m from public.maquininhas where id = p_maquininha and ativa;
      if not found then raise exception 'Escolha uma maquininha ativa.'; end if;
    else
      select * into m from public.maquininhas where padrao_pdv and ativa limit 1;
    end if;
    if m.id is not null then
      v_tipo := coalesce(p_cartao_tipo, 'credito');
      v_bp := case when v_tipo = 'debito' then m.taxa_debito_bp else m.taxa_credito_bp end;
      v_maquininha_nome := m.nome || case when v_tipo = 'debito' then ' (débito)' else ' (crédito)' end;
    end if;
  elsif p_forma = 'pix' then
    v_bp := coalesce((select taxa_pix_bp from public.financeiro_config where id = 1), 0);
    v_maquininha_nome := 'Pix';
  end if;
  v_tarifa := least(round(p_valor::numeric * v_bp / 10000), p_valor)::integer;

  perform pg_advisory_xact_lock(11011012);
  if p_forma = 'dinheiro' then
    select id into v_conta from public.financeiro_contas where padrao_caixa and ativa;
  end if;
  if v_conta is null then select id into v_conta from public.financeiro_contas where padrao and ativa; end if;
  if v_conta is null then raise exception 'Configure uma conta padrão ativa para as vendas.'; end if;

  if p_valor - v_tarifa > 0 then
    insert into public.financeiro_lancamentos (tipo, destino_id, valor, descricao, categoria, pedido_id, pedido_numero)
    values (
      'entrada', v_conta, p_valor - v_tarifa,
      left('Fiado #' || v_pedido.numero || ' · ' || v_pedido.cliente_nome
        || case when p_valor < v_saldo then ' (parcial)' else '' end
        || case when v_tarifa > 0 then ' (R$ ' || replace(to_char(p_valor / 100.0, 'FM999999990.00'), '.', ',')
             || ' − tarifa ' || coalesce(v_maquininha_nome, 'cartão') || ' R$ '
             || replace(to_char(v_tarifa / 100.0, 'FM999999990.00'), '.', ',') || ')' else '' end, 300),
      'Vendas', p_pedido, v_pedido.numero
    ) returning id into v_lancamento;
  end if;

  insert into public.fiado_pagamentos (pedido_id, valor, forma, maquininha_id, maquininha_nome, cartao_tipo, tarifa, caixa_id, conta_id, lancamento_id)
  values (p_pedido, p_valor, p_forma, m.id, v_maquininha_nome, v_tipo, v_tarifa, v_caixa, v_conta, v_lancamento)
  returning id into v_id;

  v_quitado := p_valor = v_saldo;
  if v_quitado then update public.fiados set quitado_em = now() where pedido_id = p_pedido; end if;

  return jsonb_build_object(
    'id', v_id, 'numero', v_pedido.numero, 'cliente', v_pedido.cliente_nome,
    'valor', p_valor, 'forma', p_forma, 'tarifa', v_tarifa,
    'pago', v_pago + p_valor, 'saldo', v_saldo - p_valor, 'quitado', v_quitado
  );
end;
$$;

-- ---------------------------------------------------------------------
-- Estornar um pagamento (admin): o dinheiro sai do financeiro e do caixa
-- (se o caixa do pagamento ainda estiver aberto) e o fiado volta a dever.
-- ---------------------------------------------------------------------
create function public.estornar_pagamento_fiado(p_pagamento uuid, p_motivo text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.fiado_pagamentos%rowtype;
begin
  perform privado.exigir_admin();
  if p_motivo is null or char_length(btrim(p_motivo)) not between 1 and 250 then raise exception 'Informe o motivo do estorno.'; end if;
  perform pg_advisory_xact_lock(11011011);
  select * into v from public.fiado_pagamentos where id = p_pagamento for update;
  if not found then raise exception 'Pagamento não encontrado.'; end if;
  if v.estornado_em is not null then return; end if;
  if v.lancamento_id is not null then
    -- O gatilho abaixo marca o pagamento como estornado
    perform public.financeiro_estornar(v.lancamento_id, 'Fiado: ' || btrim(p_motivo));
  end if;
  update public.fiado_pagamentos set estornado_em = coalesce(estornado_em, now()), estorno_motivo = btrim(p_motivo) where id = p_pagamento;
  update public.fiados set quitado_em = null where pedido_id = v.pedido_id;
end;
$$;

/** Estorno do lançamento de um pagamento de fiado (por aqui ou pelo Financeiro) reabre o fiado. */
create function privado.fiado_pagamento_estornado()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare v_pedido uuid;
begin
  if new.estorno_de is not null then
    update public.fiado_pagamentos
       set estornado_em = now(), estorno_motivo = coalesce(estorno_motivo, new.descricao)
     where lancamento_id = new.estorno_de and estornado_em is null
     returning pedido_id into v_pedido;
    if v_pedido is not null then update public.fiados set quitado_em = null where pedido_id = v_pedido; end if;
  end if;
  return new;
end;
$$;
revoke all on function privado.fiado_pagamento_estornado() from public, anon, authenticated;
create trigger fiado_pagamento_estornado after insert on public.financeiro_lancamentos
  for each row execute function privado.fiado_pagamento_estornado();

-- ---------------------------------------------------------------------
-- Cancelar fiado (admin): devolve o estoque. Só sem pagamentos válidos.
-- ---------------------------------------------------------------------
create function public.cancelar_fiado(p_pedido uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare v_status text;
begin
  perform privado.exigir_admin();
  perform pg_advisory_xact_lock(11011011);
  select p.status into v_status from public.pedidos p join public.fiados f on f.pedido_id = p.id where p.id = p_pedido for update of f;
  if not found then raise exception 'Fiado não encontrado.'; end if;
  if v_status <> 'fiado' then raise exception 'Este fiado já foi cancelado.'; end if;
  if privado.fiado_pago(p_pedido) > 0 then raise exception 'Este fiado tem pagamentos. Estorne os pagamentos antes de cancelar.'; end if;
  perform set_config('adega.fiado', 'on', true);
  -- O gatilho de estoque devolve o que saiu (motivo 'cancelamento')
  update public.pedidos set status = 'cancelado' where id = p_pedido;
  perform set_config('adega.fiado', '', true);
end;
$$;

-- ---------------------------------------------------------------------
-- Editar vencimento e observação (equipe)
-- ---------------------------------------------------------------------
create function public.editar_fiado(p_pedido uuid, p_vencimento date, p_telefone text default null, p_observacoes text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform privado.exigir_equipe();
  if p_vencimento is null then raise exception 'Informe a data de vencimento.'; end if;
  if char_length(coalesce(p_observacoes, '')) > 300 then raise exception 'A observação pode ter até 300 caracteres.'; end if;
  update public.fiados set vencimento = p_vencimento, observacoes = left(btrim(coalesce(p_observacoes, '')), 300)
   where pedido_id = p_pedido and exists (select 1 from public.pedidos where id = p_pedido and status = 'fiado');
  if not found then raise exception 'Fiado não encontrado ou cancelado.'; end if;
  if p_telefone is not null then
    perform set_config('adega.fiado', 'on', true);
    update public.pedidos set cliente_telefone = left(regexp_replace(p_telefone, '[^0-9]', '', 'g'), 20) where id = p_pedido;
    perform set_config('adega.fiado', '', true);
  end if;
end;
$$;

-- ---------------------------------------------------------------------
-- Lista para a tela de Fiados (equipe)
-- ---------------------------------------------------------------------
create function public.listar_fiados(p_situacao text default 'abertos')
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform privado.exigir_equipe();
  if p_situacao is null or p_situacao not in ('abertos', 'quitados', 'cancelados') then raise exception 'Situação inválida.'; end if;
  return coalesce((
    select jsonb_agg(to_jsonb(t) order by
      case when p_situacao = 'abertos' then t.vencimento end asc,
      case when p_situacao <> 'abertos' then t.criado_em end desc)
    from (
      select p.id, p.numero, p.criado_em, p.cliente_nome, p.cliente_telefone, p.itens, p.subtotal, p.desconto, p.total,
             p.status, f.vencimento, f.observacoes, f.quitado_em,
             privado.fiado_pago(p.id) as pago,
             p.total - privado.fiado_pago(p.id) as saldo,
             coalesce((select jsonb_agg(jsonb_build_object(
                         'id', g.id, 'valor', g.valor, 'forma', g.forma, 'tarifa', g.tarifa, 'maquininha_nome', g.maquininha_nome,
                         'criado_em', g.criado_em, 'estornado_em', g.estornado_em, 'estorno_motivo', g.estorno_motivo)
                       order by g.criado_em)
                       from public.fiado_pagamentos g where g.pedido_id = p.id), '[]'::jsonb) as pagamentos
        from public.fiados f join public.pedidos p on p.id = f.pedido_id
       where case p_situacao
               when 'abertos' then p.status = 'fiado' and f.quitado_em is null
               when 'quitados' then p.status = 'fiado' and f.quitado_em is not null
               else p.status = 'cancelado'
             end
       order by case when p_situacao = 'abertos' then f.vencimento end asc, p.criado_em desc
       limit case when p_situacao = 'abertos' then 1000 else 200 end
    ) t
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.registrar_fiado(jsonb, text, date, text, integer, text) from public, anon;
revoke all on function public.receber_fiado(uuid, integer, text, uuid, text) from public, anon;
revoke all on function public.estornar_pagamento_fiado(uuid, text) from public, anon;
revoke all on function public.cancelar_fiado(uuid) from public, anon;
revoke all on function public.editar_fiado(uuid, date, text, text) from public, anon;
revoke all on function public.listar_fiados(text) from public, anon;
grant execute on function public.registrar_fiado(jsonb, text, date, text, integer, text) to authenticated;
grant execute on function public.receber_fiado(uuid, integer, text, uuid, text) to authenticated;
grant execute on function public.estornar_pagamento_fiado(uuid, text) to authenticated;
grant execute on function public.cancelar_fiado(uuid) to authenticated;
grant execute on function public.editar_fiado(uuid, date, text, text) to authenticated;
grant execute on function public.listar_fiados(text) to authenticated;

-- ---------------------------------------------------------------------
-- Caixa: recebimentos de fiado entram no resumo e no dinheiro da gaveta
-- ---------------------------------------------------------------------
create or replace function public.resumo_caixa(p_caixa uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_caixa public.caixas%rowtype;
  v_vendas jsonb;
  v_dinheiro integer;
  v_supr integer;
  v_sang integer;
  v_fiados jsonb;
  v_fiado_dinheiro integer;
  v_fiado_total integer;
begin
  perform privado.exigir_equipe();
  select * into v_caixa from public.caixas where id = coalesce(p_caixa, privado.caixa_aberto());
  if not found then return null; end if;

  select
    coalesce(jsonb_agg(jsonb_build_object('pagamento', pagamento, 'origem', origem, 'quantidade', qtd, 'total', total)), '[]'::jsonb),
    coalesce(sum(total) filter (where pagamento = 'dinheiro'), 0)
  into v_vendas, v_dinheiro
  from (
    select x ->> 'forma' as pagamento, p.origem, count(distinct p.id) as qtd, sum((x ->> 'valor')::integer) as total
    from public.pedidos p
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(p.pagamentos)='array' then p.pagamentos
           else jsonb_build_array(jsonb_build_object('forma',p.pagamento,'valor',p.total)) end
    ) x
    where p.caixa_id=v_caixa.id and p.status not in ('cancelado', 'fiado')
    group by x ->> 'forma', p.origem
  ) t;

  select coalesce(sum(valor) filter (where tipo='suprimento'),0),
         coalesce(sum(valor) filter (where tipo='sangria'),0)
    into v_supr, v_sang
    from public.caixa_movimentos where caixa_id=v_caixa.id;

  select coalesce(jsonb_agg(jsonb_build_object('pagamento', forma, 'quantidade', qtd, 'total', total)), '[]'::jsonb),
         coalesce(sum(total) filter (where forma = 'dinheiro'), 0),
         coalesce(sum(total), 0)
    into v_fiados, v_fiado_dinheiro, v_fiado_total
    from (
      select forma, count(*) as qtd, sum(valor)::integer as total
        from public.fiado_pagamentos
       where caixa_id = v_caixa.id and estornado_em is null
       group by forma
    ) f;

  return jsonb_build_object(
    'id',v_caixa.id,'aberto_em',v_caixa.aberto_em,'fechado_em',v_caixa.fechado_em,
    'valor_inicial',v_caixa.valor_inicial,'vendas',v_vendas,
    'total_vendas',(select coalesce(sum((x->>'total')::integer),0) from jsonb_array_elements(v_vendas) x),
    'quantidade_vendas',(select count(distinct p.id) from public.pedidos p where p.caixa_id=v_caixa.id and p.status not in ('cancelado', 'fiado')),
    'fiados_recebidos', v_fiados,
    'total_fiados_recebidos', v_fiado_total,
    'suprimentos',v_supr,'sangrias',v_sang,
    'dinheiro_esperado',v_caixa.valor_inicial+v_dinheiro+v_fiado_dinheiro+v_supr-v_sang,
    'valor_contado',v_caixa.valor_contado,
    'movimentos',(select coalesce(jsonb_agg(jsonb_build_object('tipo',tipo,'valor',valor,'descricao',descricao,'criado_em',criado_em) order by criado_em),'[]'::jsonb) from public.caixa_movimentos where caixa_id=v_caixa.id)
  );
end;
$$;

-- ---------------------------------------------------------------------
-- Relatório: tarifas dos recebimentos de fiado entram no lucro, e o
-- relatório mostra quanto foi recebido de fiado no período e quanto falta.
-- ---------------------------------------------------------------------
create or replace function public.relatorio_vendas(p_inicio date, p_fim date)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
  v_de timestamptz := (p_inicio::timestamp at time zone 'America/Sao_Paulo');
  v_ate timestamptz := ((p_fim + 1)::timestamp at time zone 'America/Sao_Paulo');
  v_pagamentos jsonb;
  v_tarifas_fiado bigint;
  v_recebido_fiado bigint;
  v_a_receber bigint;
begin
  perform privado.exigir_admin();
  v_result := public.relatorio_vendas_legado(p_inicio, p_fim);

  select coalesce(jsonb_agg(jsonb_build_object('chave', forma, 'pedidos', quantidade, 'total', total) order by total desc), '[]'::jsonb)
    into v_pagamentos
    from (
      select x ->> 'forma' as forma,
             count(distinct p.id) as quantidade,
             sum((x ->> 'valor')::integer) as total
        from public.pedidos p
        cross join lateral jsonb_array_elements(
          case when jsonb_typeof(p.pagamentos) = 'array' then p.pagamentos
               else jsonb_build_array(jsonb_build_object('forma', p.pagamento, 'valor', p.total)) end
        ) x
       where p.criado_em >= v_de and p.criado_em < v_ate and p.status <> 'cancelado'
       group by x ->> 'forma'
    ) t;

  select coalesce(sum(g.tarifa), 0), coalesce(sum(g.valor), 0)
    into v_tarifas_fiado, v_recebido_fiado
    from public.fiado_pagamentos g
   where g.criado_em >= v_de and g.criado_em < v_ate and g.estornado_em is null;

  select coalesce(sum(p.total - privado.fiado_pago(p.id)), 0)
    into v_a_receber
    from public.fiados f join public.pedidos p on p.id = f.pedido_id
   where p.status = 'fiado' and f.quitado_em is null;

  v_result := jsonb_set(v_result, '{por_pagamento}', v_pagamentos, true);
  v_result := v_result || jsonb_build_object(
    'tarifas', (v_result ->> 'tarifas')::bigint + v_tarifas_fiado,
    'lucro_liquido', (v_result ->> 'lucro_liquido')::bigint - v_tarifas_fiado,
    'tarifas_por_forma', coalesce(v_result -> 'tarifas_por_forma', '[]'::jsonb)
      || case when v_tarifas_fiado > 0
           then jsonb_build_array(jsonb_build_object('chave', 'Recebimentos de fiado', 'pedidos',
                  (select count(*) from public.fiado_pagamentos g where g.criado_em >= v_de and g.criado_em < v_ate and g.estornado_em is null and g.tarifa > 0),
                  'total', v_tarifas_fiado))
           else '[]'::jsonb end,
    'fiado_recebido', v_recebido_fiado,
    'fiado_a_receber', v_a_receber
  );
  return v_result;
end;
$$;

revoke all on function public.relatorio_vendas(date, date) from public, anon;
grant execute on function public.relatorio_vendas(date, date) to authenticated;

-- ---------------------------------------------------------------------
-- Histórico de vendas do Financeiro: aceita filtrar por fiado
-- ---------------------------------------------------------------------
do $$
declare def text;
begin
  def := pg_get_functiondef('public.financeiro_historico_vendas(date,date,integer,text,text,text,text)'::regprocedure);
  def := replace(def, $q$p_status not in ('','novo','confirmado','em_entrega','concluido','cancelado')$q$,
                      $q$p_status not in ('','novo','confirmado','em_entrega','concluido','cancelado','fiado')$q$);
  def := replace(def, $q$p_pagamento not in ('','pix','dinheiro','cartao')$q$,
                      $q$p_pagamento not in ('','pix','dinheiro','cartao','fiado')$q$);
  execute def;
end $$;

notify pgrst, 'reload schema';
