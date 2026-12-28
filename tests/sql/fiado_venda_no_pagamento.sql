-- Fiado nos relatórios: a venda conta no dia de cada pagamento (valor, custo,
-- desconto e tarifa proporcionais); garrafas e contagem de vendas no dia da
-- quitação; estorno tira do dia do pagamento; fiado cancelado nunca aparece.
-- Rode: psql -v ON_ERROR_STOP=1 -f tests/sql/fiado_venda_no_pagamento.sql
begin;
set local statement_timeout = '25s';
do $test$
declare
  admin_id uuid := (select user_id from public.admins where papel = 'admin' limit 1);
  banco uuid := gen_random_uuid(); gaveta uuid := gen_random_uuid();
  cerveja uuid := gen_random_uuid();
  hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  d1 date := hoje - 40; d2 date := hoje - 38; d3 date := hoje - 35;
  r jsonb; top jsonb; pedido uuid; outro uuid; pg_dinheiro uuid; pg_pix uuid;
  meio_dia time := '12:00';
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', admin_id, 'role', 'authenticated')::text, true);
  update public.caixas set fechado_em = now() where fechado_em is null;
  perform public.financeiro_salvar_conta(banco, 'QA Banco Relatório Fiado', 'banco', true, true, 0);
  perform public.financeiro_salvar_conta(gaveta, 'QA Gaveta Relatório Fiado', 'caixa', false, true, 0, true);
  update public.financeiro_config set taxa_pix_bp = 100 where id = 1; -- Pix 1%

  -- Cerveja a R$ 10,00 com custo de R$ 6,00
  perform public.salvar_cadastro_produto(cerveja, '{"nome":"QA Cerveja Relatório Fiado","preco":1000,"descricao":"","visibilidade":"visivel","disponivel":true}',
    '[]', null, '', '[]', jsonb_build_array(jsonb_build_object('produto_id', cerveja, 'custo', 600)));
  perform public.ajustar_estoque(cerveja, 'entrada', 10, 'QA');

  -- Registro (dia 1): nada no relatório de vendas, só no "a receber"
  r := public.registrar_fiado(jsonb_build_array(jsonb_build_object('produto_id', cerveja, 'quantidade', 3)), 'QA Cliente Relatório', hoje + 7);
  pedido := (r ->> 'id')::uuid;
  update public.pedidos set criado_em = ((d1 + meio_dia) at time zone 'America/Sao_Paulo') where id = pedido;
  r := public.relatorio_vendas(d1, d1);
  if (r ->> 'faturamento')::integer <> 0 or (r ->> 'custo_produtos')::integer <> 0 or (r ->> 'pedidos')::integer <> 0
     or (r ->> 'fiado_a_receber')::integer < 3000 or jsonb_array_length(r -> 'top_produtos') <> 0
     or jsonb_array_length(r -> 'por_pagamento') <> 0 then raise exception 'FAIL registro faturou: %', r; end if;

  -- Pagamento parcial (dia 2): R$ 10,00 em dinheiro, custo proporcional, garrafas ainda não
  perform public.abrir_caixa(0);
  r := public.receber_fiado(pedido, 1000, 'dinheiro');
  pg_dinheiro := (r ->> 'id')::uuid;
  update public.fiado_pagamentos set criado_em = ((d2 + meio_dia) at time zone 'America/Sao_Paulo') where id = pg_dinheiro;
  r := public.relatorio_vendas(d2, d2);
  if (r ->> 'faturamento')::integer <> 1000 or (r ->> 'custo_produtos')::integer <> 600 or (r ->> 'pedidos')::integer <> 0
     or (r ->> 'lucro_bruto')::integer <> 400 or (r ->> 'fiado_recebido')::integer <> 1000
     then raise exception 'FAIL parcial no dia do pagamento: %', r; end if;
  if (r -> 'por_pagamento') <> jsonb_build_array(jsonb_build_object('chave', 'dinheiro', 'pedidos', 1, 'total', 1000))
     then raise exception 'FAIL forma do parcial: %', r -> 'por_pagamento'; end if;
  top := (r -> 'top_produtos') -> 0;
  if (top ->> 'quantidade')::integer <> 0 or (top ->> 'total')::integer <> 1000 or (top ->> 'custo')::integer <> 600
     then raise exception 'FAIL garrafas contaram antes de quitar: %', top; end if;
  if ((r -> 'por_dia') -> 0 ->> 'dia')::date <> d2 then raise exception 'FAIL dia do parcial: %', r -> 'por_dia'; end if;
  if (public.relatorio_vendas(d1, d1) ->> 'faturamento')::integer <> 0 then raise exception 'FAIL dia do registro mudou'; end if;

  -- Quitação (dia 3): R$ 20,00 no Pix (tarifa R$ 0,20), garrafas e uma venda nesse dia
  r := public.receber_fiado(pedido, 2000, 'pix');
  pg_pix := (r ->> 'id')::uuid;
  if not (r ->> 'quitado')::boolean then raise exception 'FAIL não quitou: %', r; end if;
  update public.fiado_pagamentos set criado_em = ((d3 + meio_dia) at time zone 'America/Sao_Paulo') where id = pg_pix;
  r := public.relatorio_vendas(d3, d3);
  if (r ->> 'faturamento')::integer <> 2000 or (r ->> 'custo_produtos')::integer <> 1200 or (r ->> 'pedidos')::integer <> 1
     or (r ->> 'tarifas')::integer <> 20 or (r ->> 'ticket_medio')::integer <> 2000
     or (r ->> 'lucro_liquido')::integer <> 2000 - 1200 - 20 - (r ->> 'despesas')::integer
     then raise exception 'FAIL quitação: %', r; end if;
  top := (r -> 'top_produtos') -> 0;
  if (top ->> 'quantidade')::integer <> 3 or (top ->> 'total')::integer <> 2000 then raise exception 'FAIL garrafas na quitação: %', top; end if;
  if (r -> 'tarifas_por_forma') -> 0 ->> 'chave' <> 'Pix' then raise exception 'FAIL tarifa do Pix: %', r -> 'tarifas_por_forma'; end if;

  -- Período inteiro: soma igual ao fiado, uma venda, três garrafas
  r := public.relatorio_vendas(d1, d3);
  if (r ->> 'faturamento')::integer <> 3000 or (r ->> 'custo_produtos')::integer <> 1800 or (r ->> 'pedidos')::integer <> 1
     or ((r -> 'top_produtos') -> 0 ->> 'quantidade')::integer <> 3 then raise exception 'FAIL período inteiro: %', r; end if;
  -- Período que pega só o segundo pagamento
  if (public.relatorio_vendas(d2 + 1, d3) ->> 'faturamento')::integer <> 2000 then raise exception 'FAIL período parcial'; end if;

  -- Estorno do Pix: sai do dia em que foi recebido e volta a dever
  perform public.estornar_pagamento_fiado(pg_pix, 'QA estorno');
  r := public.relatorio_vendas(d3, d3);
  if (r ->> 'faturamento')::integer <> 0 or (r ->> 'tarifas')::integer <> 0 or (r ->> 'pedidos')::integer <> 0
     then raise exception 'FAIL estorno ficou no relatório: %', r; end if;
  if (public.relatorio_vendas(d2, d2) ->> 'faturamento')::integer <> 1000 then raise exception 'FAIL estorno mexeu no outro dia'; end if;
  if (public.relatorio_vendas(hoje, hoje) ->> 'fiado_a_receber')::integer < 2000 then raise exception 'FAIL estorno não voltou ao a receber'; end if;

  -- Fiado cancelado nunca entra no relatório de vendas
  r := public.registrar_fiado(jsonb_build_array(jsonb_build_object('produto_id', cerveja, 'quantidade', 1)), 'QA Outro Relatório', hoje + 7);
  outro := (r ->> 'id')::uuid;
  update public.pedidos set criado_em = ((d1 + meio_dia) at time zone 'America/Sao_Paulo') where id = outro;
  perform public.cancelar_fiado(outro);
  r := public.relatorio_vendas(d1, d1);
  if (r ->> 'faturamento')::integer <> 0 or (r ->> 'cancelados')::integer <> 1 then raise exception 'FAIL cancelado no relatório: %', r; end if;

  raise notice 'OK fiado no relatório pela data do pagamento';
end;
$test$;
rollback;
