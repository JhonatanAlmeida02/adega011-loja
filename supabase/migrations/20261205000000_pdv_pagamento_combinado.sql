-- Pagamento combinado no PDV e cálculo único do dinheiro físico do caixa.
alter table public.pedidos
  add column if not exists pagamentos jsonb;

comment on column public.pedidos.pagamentos is
  'Rateio do pagamento da venda: [{forma, valor}]. NULL mantém compatibilidade com pedidos antigos.';

create or replace function privado.pedidos_tarifa()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  m public.maquininhas%rowtype;
  v_cartao integer := 0;
  v_pix integer := 0;
  v_bp_cartao integer := 0;
  v_bp_pix integer := 0;
  v_tarifa integer := 0;
  v_total_pagamentos integer := 0;
  v_tem_cartao boolean := false;
  v_tem_pix boolean := false;
  mesma_forma boolean;
begin
  if new.status <> 'concluido' then return new; end if;

  if jsonb_typeof(new.pagamentos) = 'array' then
    select
      coalesce(sum((x ->> 'valor')::integer) filter (where x ->> 'forma' = 'cartao'), 0),
      coalesce(sum((x ->> 'valor')::integer) filter (where x ->> 'forma' = 'pix'), 0),
      coalesce(sum((x ->> 'valor')::integer), 0)
    into v_cartao, v_pix, v_total_pagamentos
    from jsonb_array_elements(new.pagamentos) x;
  else
    v_cartao := case when new.pagamento = 'cartao' then new.total else 0 end;
    v_pix := case when new.pagamento = 'pix' then new.total else 0 end;
    v_total_pagamentos := new.total;
  end if;

  v_tem_cartao := v_cartao > 0;
  v_tem_pix := v_pix > 0;

  mesma_forma := TG_OP = 'UPDATE'
    and old.status = 'concluido'
    and old.tarifa_bp is not null
    and new.pagamento is not distinct from old.pagamento
    and new.pagamentos is not distinct from old.pagamentos
    and new.maquininha_id is not distinct from old.maquininha_id
    and new.cartao_tipo is not distinct from old.cartao_tipo;

  if TG_OP = 'UPDATE' and mesma_forma and new.total is not distinct from old.total then
    return new;
  end if;

  if v_tem_cartao then
    select * into m from public.maquininhas where id = new.maquininha_id and ativa;
    if not found then
      select * into m from public.maquininhas
       where (case when new.origem = 'balcao' then padrao_pdv else padrao_site end) and ativa
       limit 1;
    end if;
    if m.id is not null then
      new.maquininha_id := m.id;
      new.cartao_tipo := coalesce(new.cartao_tipo, 'credito');
      v_bp_cartao := case when new.cartao_tipo = 'debito' then m.taxa_debito_bp else m.taxa_credito_bp end;
      new.maquininha_nome := m.nome || case when new.cartao_tipo = 'debito' then ' (débito)' else ' (crédito)' end;
    else
      new.maquininha_id := null;
      new.cartao_tipo := null;
      new.maquininha_nome := null;
    end if;
  else
    new.maquininha_id := null;
    new.cartao_tipo := null;
    new.maquininha_nome := null;
  end if;

  if v_tem_pix then
    v_bp_pix := coalesce((select taxa_pix_bp from public.financeiro_config where id = 1), 0);
  end if;

  v_tarifa :=
    least(round(v_cartao::numeric * v_bp_cartao / 10000), v_cartao)::integer
    + least(round(v_pix::numeric * v_bp_pix / 10000), v_pix)::integer;

  new.tarifa_bp := case when v_total_pagamentos > 0
    then round(v_tarifa::numeric * 10000 / v_total_pagamentos)::integer
    else 0 end;
  new.tarifa := v_tarifa;
  if v_tem_cartao and v_tem_pix and new.maquininha_nome is not null then
    new.maquininha_nome := new.maquininha_nome || ' + Pix';
  elsif not v_tem_cartao and v_tem_pix then
    new.maquininha_nome := 'Pix';
  end if;
  return new;
end;
$$;

drop trigger if exists pedidos_tarifa on public.pedidos;
create trigger pedidos_tarifa
before insert or update of status, total, pagamento, pagamentos, maquininha_id, cartao_tipo
on public.pedidos
for each row execute function privado.pedidos_tarifa();

create or replace function public.registrar_venda_balcao_combinada(
  p_itens jsonb,
  p_pagamentos jsonb,
  p_desconto integer default 0,
  p_valor_recebido integer default null,
  p_cliente_nome text default null,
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
  v_montado jsonb;
  v_itens jsonb;
  v_pagamentos jsonb;
  v_subtotal integer;
  v_desconto integer := greatest(coalesce(p_desconto, 0), 0);
  v_total integer;
  v_dinheiro integer := 0;
  v_cartao integer := 0;
  v_id uuid;
  v_numero bigint;
  v_tarifa integer;
  v_maquininha text;
  v_maquininha_id uuid;
  v_forma_1 text;
  v_forma_2 text;
begin
  perform privado.exigir_equipe();
  if v_caixa is null then raise exception 'Abra o caixa antes de vender.'; end if;
  if coalesce(jsonb_typeof(p_pagamentos), '') <> 'array' then
    raise exception 'Informe exatamente duas formas de pagamento.';
  end if;
  if jsonb_array_length(p_pagamentos) <> 2 then
    raise exception 'Informe exatamente duas formas de pagamento.';
  end if;

  select x ->> 'forma' into v_forma_1 from jsonb_array_elements(p_pagamentos) with ordinality t(x,n) where n=1;
  select x ->> 'forma' into v_forma_2 from jsonb_array_elements(p_pagamentos) with ordinality t(x,n) where n=2;
  if coalesce(v_forma_1,'') not in ('pix','cartao','dinheiro')
     or coalesce(v_forma_2,'') not in ('pix','cartao','dinheiro')
     or v_forma_1 = v_forma_2 then
    raise exception 'Escolha duas formas de pagamento diferentes.';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_pagamentos) x
    where coalesce((x ->> 'valor')::integer, 0) <= 0
  ) then raise exception 'Os valores das duas formas devem ser maiores que zero.'; end if;

  v_montado := privado.montar_itens(p_itens);
  v_itens := v_montado -> 'itens';
  v_subtotal := (v_montado ->> 'subtotal')::integer;
  if v_desconto > v_subtotal then raise exception 'O desconto é maior que o valor da venda.'; end if;
  v_total := v_subtotal - v_desconto;

  select
    coalesce(sum((x ->> 'valor')::integer) filter (where x ->> 'forma' = 'dinheiro'), 0),
    coalesce(sum((x ->> 'valor')::integer) filter (where x ->> 'forma' = 'cartao'), 0),
    coalesce(jsonb_agg(jsonb_build_object('forma', x ->> 'forma', 'valor', (x ->> 'valor')::integer) order by n), '[]'::jsonb)
  into v_dinheiro, v_cartao, v_pagamentos
  from jsonb_array_elements(p_pagamentos) with ordinality t(x,n);

  if (select coalesce(sum((x ->> 'valor')::integer),0) from jsonb_array_elements(v_pagamentos) x) <> v_total then
    raise exception 'A soma das formas de pagamento precisa ser igual ao total da venda.';
  end if;
  if v_dinheiro > 0 and p_valor_recebido is not null and p_valor_recebido < v_dinheiro then
    raise exception 'O valor recebido em dinheiro é menor que a parcela em dinheiro.';
  end if;
  if v_cartao > 0 then
    if p_cartao_tipo is not null and p_cartao_tipo not in ('debito','credito') then
      raise exception 'Escolha débito ou crédito.';
    end if;
    if p_maquininha is not null and not exists (select 1 from public.maquininhas where id=p_maquininha and ativa) then
      raise exception 'Escolha uma maquininha ativa.';
    end if;
    v_maquininha_id := coalesce(p_maquininha, (select id from public.maquininhas where padrao_pdv and ativa limit 1));
  elsif p_maquininha is not null or p_cartao_tipo is not null then
    raise exception 'Dados da maquininha só podem ser informados quando houver pagamento no cartão.';
  end if;

  insert into public.pedidos (
    cliente_nome, cliente_telefone, tipo, pagamento, pagamentos, valor_recebido,
    itens, subtotal, taxa, desconto, total, status, origem, caixa_id, atendente,
    maquininha_id, cartao_tipo
  ) values (
    coalesce(nullif(left(btrim(coalesce(p_cliente_nome,'')),80),''),'Balcão'),
    '', 'balcao', v_forma_1, v_pagamentos,
    case when v_dinheiro > 0 then p_valor_recebido end,
    v_itens, v_subtotal, 0, v_desconto, v_total,
    'concluido', 'balcao', v_caixa, auth.uid(), v_maquininha_id,
    case when v_cartao > 0 then coalesce(p_cartao_tipo,'credito') end
  )
  returning id, numero, tarifa, maquininha_nome into v_id, v_numero, v_tarifa, v_maquininha;

  perform privado.baixar_estoque(v_id, v_itens, 'venda_balcao', v_numero);
  return jsonb_build_object(
    'id', v_id, 'numero', v_numero, 'itens', v_itens,
    'subtotal', v_subtotal, 'desconto', v_desconto, 'total', v_total,
    'pagamentos', v_pagamentos, 'tarifa', v_tarifa, 'maquininha', v_maquininha,
    'troco', case when v_dinheiro > 0 and p_valor_recebido is not null then p_valor_recebido-v_dinheiro else 0 end,
    'criado_em', now()
  );
end;
$$;

revoke all on function public.registrar_venda_balcao_combinada(jsonb,jsonb,integer,integer,text,uuid,text) from public, anon;
grant execute on function public.registrar_venda_balcao_combinada(jsonb,jsonb,integer,integer,text,uuid,text) to authenticated;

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
    where p.caixa_id=v_caixa.id and p.status <> 'cancelado'
    group by x ->> 'forma', p.origem
  ) t;

  select coalesce(sum(valor) filter (where tipo='suprimento'),0),
         coalesce(sum(valor) filter (where tipo='sangria'),0)
    into v_supr, v_sang
    from public.caixa_movimentos where caixa_id=v_caixa.id;

  return jsonb_build_object(
    'id',v_caixa.id,'aberto_em',v_caixa.aberto_em,'fechado_em',v_caixa.fechado_em,
    'valor_inicial',v_caixa.valor_inicial,'vendas',v_vendas,
    'total_vendas',(select coalesce(sum((x->>'total')::integer),0) from jsonb_array_elements(v_vendas) x),
    'quantidade_vendas',(select count(distinct p.id) from public.pedidos p where p.caixa_id=v_caixa.id and p.status <> 'cancelado'),
    'suprimentos',v_supr,'sangrias',v_sang,
    'dinheiro_esperado',v_caixa.valor_inicial+v_dinheiro+v_supr-v_sang,
    'valor_contado',v_caixa.valor_contado,
    'movimentos',(select coalesce(jsonb_agg(jsonb_build_object('tipo',tipo,'valor',valor,'descricao',descricao,'criado_em',criado_em) order by criado_em),'[]'::jsonb) from public.caixa_movimentos where caixa_id=v_caixa.id)
  );
end;
$$;

revoke all on function public.resumo_caixa(uuid) from public, anon;
grant execute on function public.resumo_caixa(uuid) to authenticated;

-- Mantém o relatório financeiro existente e corrige apenas a distribuição por forma.
alter function public.relatorio_vendas(date, date) rename to relatorio_vendas_legado;

create function public.relatorio_vendas(p_inicio date, p_fim date)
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

  return jsonb_set(v_result, '{por_pagamento}', v_pagamentos, true);
end;
$$;

revoke all on function public.relatorio_vendas(date, date) from public, anon;
grant execute on function public.relatorio_vendas(date, date) to authenticated;

notify pgrst, 'reload schema';
