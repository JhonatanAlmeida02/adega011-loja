-- Fiado: a venda conta nos relatórios no dia em que o cliente paga.
--
-- Antes, o fiado entrava inteiro no faturamento, no custo, no lucro e nos mais
-- vendidos no dia em que foi lançado. Agora:
--   * o pedido de fiado (status 'fiado') sai da base do relatório;
--   * cada pagamento não estornado entra no dia em que foi recebido, com o
--     valor pago, na forma usada (dinheiro, Pix ou cartão) e com custo,
--     desconto e taxa proporcionais (valor pago ÷ total do fiado);
--   * as garrafas (mais vendidos) e a contagem de vendas entram no dia do
--     pagamento que quita o fiado, porque fração de garrafa não faz sentido;
--   * a tarifa do recebimento já entra pela base, como numa venda comum.
-- Estornar um pagamento tira o valor do dia em que ele foi recebido, como uma
-- venda cancelada. Caixa e financeiro não mudam (já eram pela data do pagamento).

create or replace function public.relatorio_vendas_legado(p_inicio date, p_fim date)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_de timestamptz := (p_inicio::timestamp at time zone 'America/Sao_Paulo');
  v_ate timestamptz := ((p_fim + 1)::timestamp at time zone 'America/Sao_Paulo');
begin
  perform privado.exigir_admin();
  if p_inicio is null or p_fim is null or p_fim < p_inicio or p_fim - p_inicio > 366 then
    raise exception 'Período inválido.';
  end if;

  return (
    with base as (
      -- Vendas comuns: pela data do pedido
      select p.itens, p.total::numeric as total, p.desconto::numeric as desconto, p.taxa::numeric as taxa,
             p.status, p.tarifa, p.maquininha_nome, p.pagamento, p.origem, p.criado_em,
             1::numeric as fracao, true as conta_venda
        from public.pedidos p
       where p.criado_em >= v_de and p.criado_em < v_ate and p.status not in ('cancelado', 'fiado')
      union all
      -- Fiado: cada pagamento válido, pela data do pagamento
      select p.itens, g.valor::numeric, p.desconto::numeric * g.valor / p.total, coalesce(p.taxa, 0)::numeric * g.valor / p.total,
             'concluido', g.tarifa, g.maquininha_nome, g.forma, p.origem, g.criado_em,
             g.valor::numeric / p.total,
             f.quitado_em is not null and g.id = (
               select u.id from public.fiado_pagamentos u
                where u.pedido_id = g.pedido_id and u.estornado_em is null
                order by u.criado_em desc, u.id desc limit 1)
        from public.fiado_pagamentos g
        join public.fiados f on f.pedido_id = g.pedido_id
        join public.pedidos p on p.id = g.pedido_id
       where g.estornado_em is null and g.criado_em >= v_de and g.criado_em < v_ate
         and p.status = 'fiado' and p.total > 0
    ),
    itens as (
      select i ->> 'nome' as nome,
             (i ->> 'produto_id')::uuid as produto_id,
             (i ->> 'quantidade')::integer as qtd,
             case when base.conta_venda then (i ->> 'quantidade')::integer else 0 end as qtd_vendida,
             base.fracao,
             (i ->> 'preco')::integer * (i ->> 'quantidade')::integer * base.fracao as total,
             case when jsonb_typeof(i -> 'opcoes') = 'array' then i -> 'opcoes' else '[]'::jsonb end as opcoes
        from base, jsonb_array_elements(base.itens) i
    ),
    -- Custo de uma unidade base (un ou ml) de cada produto
    custo_base as (
      select p.id, c.custo::numeric / p.volume_unidade as unitario
        from public.produtos p join public.produto_importacao c on c.produto_id = p.id
       where c.custo is not null
    ),
    custos as (
      select it.*,
             coalesce(
               -- Kit: sempre a soma dos componentes (custo automático)
               (select c.custo from public.produto_importacao c join public.produtos p on p.id = c.produto_id
                 where c.produto_id = it.produto_id and c.custo is not null and not p.eh_kit),
               (select sum(k.quantidade * cb.unitario)
                  from public.kit_componentes k join custo_base cb on cb.id = k.componente_id
                 where k.kit_id = it.produto_id)
             ) as custo_proprio,
             (select sum(o.quantidade_consumo * cb.unitario)
                from jsonb_array_elements(it.opcoes) e
                join public.opcoes o on o.id = (case when jsonb_typeof(e) = 'object' then e ->> 'id' else e #>> '{}' end)::uuid
                join custo_base cb on cb.id = o.componente_id) as custo_opcoes
        from itens it
    ),
    produtos_vendidos as (
      select coalesce(round(sum(qtd * fracao * (coalesce(custo_proprio, 0) + coalesce(custo_opcoes, 0)))), 0)::bigint as custo,
             coalesce(round(sum(total) filter (where custo_proprio is null and custo_opcoes is null)), 0)::bigint as sem_custo
        from custos
    ),
    despesas as (
      select coalesce(nullif(btrim(l.categoria), ''), 'Sem categoria') as categoria, sum(l.valor)::bigint as total
        from public.financeiro_lancamentos l
       where l.tipo = 'saida' and l.data between p_inicio and p_fim
         and lower(btrim(l.categoria)) not like 'fornecedor%'
         and not exists (select 1 from public.financeiro_lancamentos e where e.estorno_de = l.id)
       group by 1
    ),
    totais as (
      select coalesce(round((select sum(total) from base)), 0)::bigint as faturamento,
             (select count(*) from base where conta_venda) as pedidos,
             (select custo from produtos_vendidos) as custo,
             (select sem_custo from produtos_vendidos) as sem_custo,
             coalesce((select sum(total) from despesas), 0)::bigint as despesas,
             coalesce((select sum(tarifa) from base where status = 'concluido'), 0)::bigint as tarifas
    )
    select jsonb_build_object(
      'faturamento', t.faturamento,
      'pedidos', t.pedidos,
      'ticket_medio', case when t.pedidos > 0 then round(t.faturamento::numeric / t.pedidos) else 0 end,
      'descontos', coalesce(round((select sum(desconto) from base)), 0),
      'taxas_entrega', coalesce(round((select sum(taxa) from base)), 0),
      'cancelados', (select count(*) from public.pedidos
                      where criado_em >= v_de and criado_em < v_ate and status = 'cancelado'),
      'custo_produtos', t.custo,
      'vendas_sem_custo', t.sem_custo,
      'despesas', t.despesas,
      'despesas_por_categoria', coalesce((select jsonb_agg(jsonb_build_object('categoria', categoria, 'total', total) order by total desc) from despesas), '[]'::jsonb),
      'lucro_bruto', t.faturamento - t.custo,
      'tarifas', t.tarifas,
      'tarifas_por_forma', coalesce((select jsonb_agg(jsonb_build_object('chave', chave, 'pedidos', n, 'total', tt) order by tt desc)
                                      from (select coalesce(maquininha_nome, case when pagamento = 'pix' then 'Pix' else 'Cartão' end) chave,
                                                   count(*) n, sum(tarifa) tt
                                              from base where status = 'concluido' and tarifa > 0 group by 1) x), '[]'::jsonb),
      'lucro_liquido', t.faturamento - t.custo - t.tarifas - t.despesas,
      'por_origem', coalesce((select jsonb_agg(jsonb_build_object('chave', origem, 'pedidos', n, 'total', tt) order by tt desc)
                               from (select origem, count(*) filter (where conta_venda) n, round(sum(total))::bigint tt
                                       from base group by origem) x), '[]'::jsonb),
      'por_pagamento', coalesce((select jsonb_agg(jsonb_build_object('chave', pagamento, 'pedidos', n, 'total', tt) order by tt desc)
                                  from (select pagamento, count(*) n, round(sum(total))::bigint tt from base group by pagamento) x), '[]'::jsonb),
      'por_dia', coalesce((select jsonb_agg(jsonb_build_object('dia', dia, 'pedidos', n, 'total', tt) order by dia)
                            from (select (criado_em at time zone 'America/Sao_Paulo')::date dia,
                                         count(*) filter (where conta_venda) n, round(sum(total))::bigint tt
                                    from base group by 1) x), '[]'::jsonb),
      'top_produtos', coalesce((select jsonb_agg(jsonb_build_object('nome', nome, 'quantidade', q, 'total', tt, 'custo', custo) order by q desc, tt desc)
                                 from (
                                   select nome, sum(qtd_vendida) q, round(sum(total))::bigint tt,
                                     case when bool_or(custo_proprio is null and custo_opcoes is null) then null
                                       else round(sum(qtd * fracao * (coalesce(custo_proprio, 0) + coalesce(custo_opcoes, 0))))::bigint end as custo
                                   from custos group by nome order by q desc, tt desc limit 10
                                 ) x), '[]'::jsonb)
    )
    from totais t
  );
end;
$$;

-- ---------------------------------------------------------------------
-- Relatório final: por forma de pagamento sem o pedido de fiado (cada
-- pagamento entra na forma usada). A tarifa dos recebimentos já vem da base.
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
  v_recebido_fiado bigint;
  v_a_receber bigint;
begin
  perform privado.exigir_admin();
  v_result := public.relatorio_vendas_legado(p_inicio, p_fim);

  select coalesce(jsonb_agg(jsonb_build_object('chave', forma, 'pedidos', quantidade, 'total', total) order by total desc), '[]'::jsonb)
    into v_pagamentos
    from (
      select forma, count(distinct origem_id) as quantidade, sum(valor)::bigint as total
        from (
          select x ->> 'forma' as forma, p.id as origem_id, (x ->> 'valor')::integer as valor
            from public.pedidos p
            cross join lateral jsonb_array_elements(
              case when jsonb_typeof(p.pagamentos) = 'array' then p.pagamentos
                   else jsonb_build_array(jsonb_build_object('forma', p.pagamento, 'valor', p.total)) end
            ) x
           where p.criado_em >= v_de and p.criado_em < v_ate and p.status not in ('cancelado', 'fiado')
          union all
          select g.forma, g.id, g.valor
            from public.fiado_pagamentos g join public.pedidos p on p.id = g.pedido_id
           where g.criado_em >= v_de and g.criado_em < v_ate and g.estornado_em is null and p.status = 'fiado'
        ) u
       group by forma
    ) t;

  select coalesce(sum(g.valor), 0)
    into v_recebido_fiado
    from public.fiado_pagamentos g join public.pedidos p on p.id = g.pedido_id
   where g.criado_em >= v_de and g.criado_em < v_ate and g.estornado_em is null and p.status = 'fiado';

  select coalesce(sum(p.total - privado.fiado_pago(p.id)), 0)
    into v_a_receber
    from public.fiados f join public.pedidos p on p.id = f.pedido_id
   where p.status = 'fiado' and f.quitado_em is null;

  v_result := jsonb_set(v_result, '{por_pagamento}', v_pagamentos, true);
  return v_result || jsonb_build_object('fiado_recebido', v_recebido_fiado, 'fiado_a_receber', v_a_receber);
end;
$$;

revoke all on function public.relatorio_vendas_legado(date, date) from public, anon;
revoke all on function public.relatorio_vendas(date, date) from public, anon;
grant execute on function public.relatorio_vendas(date, date) to authenticated;

notify pgrst, 'reload schema';
