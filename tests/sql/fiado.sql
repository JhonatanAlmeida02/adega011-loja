-- Fiado: o estoque sai na hora, não entra no caixa nem no financeiro; cada
-- pagamento (inteiro ou parcela) entra no caixa aberto e no financeiro já sem a
-- tarifa; estorno reabre; cancelar devolve o estoque (só sem pagamentos).
-- Rode: psql -v ON_ERROR_STOP=1 -f tests/sql/fiado.sql
begin;
set local statement_timeout = '25s';
do $test$
declare
  admin_id uuid := (select user_id from public.admins where papel = 'admin' limit 1);
  banco uuid := gen_random_uuid(); gaveta uuid := gen_random_uuid();
  cerveja uuid := gen_random_uuid();
  hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  r jsonb; f jsonb; caixa jsonb; esperado integer; vendas integer;
  pedido uuid; pg_dinheiro uuid; pg_pix uuid;
  l public.financeiro_lancamentos%rowtype;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', admin_id, 'role', 'authenticated')::text, true);
  update public.caixas set fechado_em = now() where fechado_em is null;
  perform public.financeiro_salvar_conta(banco, 'QA Banco Fiado', 'banco', true, true, 0);
  perform public.financeiro_salvar_conta(gaveta, 'QA Gaveta Fiado', 'caixa', false, true, 0, true);
  update public.financeiro_config set taxa_pix_bp = 100 where id = 1; -- Pix 1%

  perform public.salvar_cadastro_produto(cerveja, '{"nome":"QA Cerveja Fiado","preco":1000,"descricao":"","visibilidade":"visivel","disponivel":true}', '[]', null, '', '[]', '[]');
  perform public.ajustar_estoque(cerveja, 'entrada', 10, 'QA');

  -- Sem caixa aberto dá para lançar, mas não para receber
  r := public.registrar_fiado(jsonb_build_array(jsonb_build_object('produto_id', cerveja, 'quantidade', 3)),
                              '  Seu Zé  ', hoje + 7, '(11) 98888-7777', 0, 'paga na sexta');
  pedido := (r ->> 'id')::uuid;
  if (r ->> 'total')::integer <> 3000 or r ->> 'cliente' <> 'Seu Zé' then raise exception 'FAIL lançar: %', r; end if;
  if (select estoque from public.produtos where id = cerveja) <> 7 then raise exception 'FAIL estoque não saiu'; end if;
  if not exists (select 1 from public.estoque_movimentos where pedido_id = pedido and motivo = 'fiado' and quantidade = -3) then raise exception 'FAIL movimento fiado'; end if;
  if not exists (select 1 from public.pedidos where id = pedido and status = 'fiado' and pagamento = 'fiado' and caixa_id is null and cliente_telefone = '11988887777') then raise exception 'FAIL pedido fiado'; end if;
  if exists (select 1 from public.financeiro_lancamentos where pedido_id = pedido) then raise exception 'FAIL fiado entrou no financeiro'; end if;
  begin
    perform public.receber_fiado(pedido, 1000, 'dinheiro');
    raise exception using errcode = 'XX000', message = 'FAIL recebeu sem caixa';
  exception when sqlstate 'P0001' then null; end;

  -- Vencimento no passado é recusado
  begin
    perform public.registrar_fiado(jsonb_build_array(jsonb_build_object('produto_id', cerveja, 'quantidade', 1)), 'Fulano', hoje - 1);
    raise exception using errcode = 'XX000', message = 'FAIL aceitou vencimento passado';
  exception when sqlstate 'P0001' then null; end;
  -- Mais do que tem no estoque é recusado
  begin
    perform public.registrar_fiado(jsonb_build_array(jsonb_build_object('produto_id', cerveja, 'quantidade', 8)), 'Fulano', hoje);
    raise exception using errcode = 'XX000', message = 'FAIL fiado sem estoque';
  exception when sqlstate 'P0001' then null; end;

  -- O status do fiado não muda pela tela de Pedidos
  begin
    update public.pedidos set status = 'concluido' where id = pedido;
    raise exception using errcode = 'XX000', message = 'FAIL concluiu fiado pelo status';
  exception when sqlstate 'P0001' then null; end;

  perform public.abrir_caixa(5000);
  caixa := public.resumo_caixa();
  esperado := (caixa ->> 'dinheiro_esperado')::integer;
  vendas := (caixa ->> 'total_vendas')::integer;
  if esperado <> 5000 or vendas <> 0 then raise exception 'FAIL fiado entrou no caixa: %', caixa; end if;

  -- Parcela em dinheiro: entra na gaveta e na conta do caixa
  r := public.receber_fiado(pedido, 1000, 'dinheiro');
  pg_dinheiro := (r ->> 'id')::uuid;
  if (r ->> 'saldo')::integer <> 2000 or (r ->> 'quitado')::boolean then raise exception 'FAIL parcela: %', r; end if;
  caixa := public.resumo_caixa();
  if (caixa ->> 'dinheiro_esperado')::integer <> 6000 or (caixa ->> 'total_fiados_recebidos')::integer <> 1000
     or (caixa ->> 'total_vendas')::integer <> 0 then raise exception 'FAIL parcela no caixa: %', caixa; end if;
  select * into l from public.financeiro_lancamentos where id = (select lancamento_id from public.fiado_pagamentos where id = pg_dinheiro);
  if l.tipo <> 'entrada' or l.destino_id <> gaveta or l.valor <> 1000 or l.pedido_id <> pedido then raise exception 'FAIL lançamento da parcela: %', row_to_json(l); end if;

  -- Mais do que falta é recusado
  begin
    perform public.receber_fiado(pedido, 2500, 'pix');
    raise exception using errcode = 'XX000', message = 'FAIL recebeu mais que o saldo';
  exception when sqlstate 'P0001' then null; end;

  -- Resto no Pix: conta padrão, sem a tarifa; fiado quitado
  r := public.receber_fiado(pedido, 2000, 'pix');
  pg_pix := (r ->> 'id')::uuid;
  if (r ->> 'tarifa')::integer <> 20 or not (r ->> 'quitado')::boolean or (r ->> 'saldo')::integer <> 0 then raise exception 'FAIL quitar: %', r; end if;
  select * into l from public.financeiro_lancamentos where id = (select lancamento_id from public.fiado_pagamentos where id = pg_pix);
  if l.destino_id <> banco or l.valor <> 1980 then raise exception 'FAIL Pix no financeiro: %', row_to_json(l); end if;
  if (public.resumo_caixa() ->> 'dinheiro_esperado')::integer <> 6000 then raise exception 'FAIL Pix mudou a gaveta'; end if;
  if jsonb_array_length(public.listar_fiados('quitados')) <> 1 or jsonb_array_length(public.listar_fiados('abertos')) <> 0 then raise exception 'FAIL listas'; end if;
  begin
    perform public.receber_fiado(pedido, 1, 'dinheiro');
    raise exception using errcode = 'XX000', message = 'FAIL recebeu fiado pago';
  exception when sqlstate 'P0001' then null; end;

  -- Relatório: venda no dia do fiado, tarifa do Pix no lucro, nada a receber
  r := public.relatorio_vendas(hoje, hoje);
  if (r ->> 'faturamento')::integer <> 3000 or (r ->> 'fiado_recebido')::integer <> 3000 or (r ->> 'fiado_a_receber')::integer <> 0
     or (r ->> 'tarifas')::integer < 20 then raise exception 'FAIL relatório: %', r; end if;

  -- Com pagamentos não cancela
  begin
    perform public.cancelar_fiado(pedido);
    raise exception using errcode = 'XX000', message = 'FAIL cancelou com pagamentos';
  exception when sqlstate 'P0001' then null; end;

  -- Estorno pelo Financeiro reabre o fiado
  perform public.financeiro_estornar(l.id, 'Pix devolvido');
  f := public.listar_fiados('abertos') -> 0;
  if f is null or (f ->> 'saldo')::integer <> 2000 or (f ->> 'pago')::integer <> 1000 then raise exception 'FAIL estorno pelo financeiro: %', f; end if;
  if (public.relatorio_vendas(hoje, hoje) ->> 'fiado_a_receber')::integer <> 2000 then raise exception 'FAIL a receber'; end if;

  -- Estorno pela tela de Fiados tira o dinheiro da gaveta
  perform public.estornar_pagamento_fiado(pg_dinheiro, 'lançado errado');
  if (public.resumo_caixa() ->> 'dinheiro_esperado')::integer <> 5000 then raise exception 'FAIL estorno na gaveta'; end if;
  if (select saldo from public.financeiro_saldos where id = gaveta) <> 0 then raise exception 'FAIL estorno no financeiro'; end if;

  -- Vencimento editável
  perform public.editar_fiado(pedido, hoje + 30, '11 97777-6666', 'novo prazo');
  if not exists (select 1 from public.fiados f join public.pedidos p on p.id = f.pedido_id
                  where f.pedido_id = pedido and f.vencimento = hoje + 30 and p.cliente_telefone = '11977776666') then raise exception 'FAIL editar'; end if;

  -- Cancelar devolve o estoque
  perform public.cancelar_fiado(pedido);
  if (select estoque from public.produtos where id = cerveja) <> 10 then raise exception 'FAIL estoque não voltou'; end if;
  if jsonb_array_length(public.listar_fiados('cancelados')) < 1 then raise exception 'FAIL cancelados'; end if;
  begin
    update public.pedidos set status = 'novo' where id = pedido;
    raise exception using errcode = 'XX000', message = 'FAIL reativou fiado cancelado';
  exception when sqlstate 'P0001' then null; end;

  -- Visitante não lança fiado
  perform set_config('request.jwt.claims', jsonb_build_object('role', 'anon')::text, true);
  set local role anon;
  begin
    perform public.registrar_fiado(jsonb_build_array(jsonb_build_object('produto_id', cerveja, 'quantidade', 1)), 'Fulano', hoje);
    raise exception using errcode = 'XX000', message = 'FAIL anon lançou';
  exception when insufficient_privilege or sqlstate 'P0001' then null; end;
  reset role;
  raise notice 'OK fiado';
end;
$test$;
rollback;
