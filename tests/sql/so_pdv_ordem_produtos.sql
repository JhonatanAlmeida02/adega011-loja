-- "Só no PDV": o visitante não enxerga o produto, o pedido do site o recusa e
-- a equipe continua vendo (PDV). Ordem dos produtos: só valores conhecidos.
-- Rode: psql -v ON_ERROR_STOP=1 -f tests/sql/so_pdv_ordem_produtos.sql
begin;
set local statement_timeout = '25s';
do $test$
declare
  admin_id uuid := (select user_id from public.admins where papel = 'admin' limit 1);
  produto uuid := gen_random_uuid();
  dados jsonb := '{"nome":"QA Só PDV","preco":700,"descricao":"","visibilidade":"pdv","disponivel":true}';
  vistos integer;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', admin_id, 'role', 'authenticated')::text, true);
  perform public.salvar_cadastro_produto(produto, dados, '[]', null, '', '[]', '[]');
  if not exists (select 1 from public.produtos where id = produto and visibilidade = 'pdv' and ativo) then
    raise exception 'FAIL só no PDV precisa continuar ativo (PDV)';
  end if;

  -- Equipe vê
  set local role authenticated;
  select count(*) into vistos from public.produtos where id = produto;
  if vistos <> 1 then raise exception 'FAIL equipe não vê'; end if;
  reset role;

  -- Visitante não vê
  perform set_config('request.jwt.claims', jsonb_build_object('role', 'anon')::text, true);
  set local role anon;
  select count(*) into vistos from public.produtos where id = produto;
  if vistos <> 0 then raise exception 'FAIL visitante vê produto só do PDV'; end if;
  -- e o pedido do site recusa
  begin
    perform public.criar_pedido('Cliente QA', '11999990000', 'retirada', null, null, 'dinheiro', null, null,
      jsonb_build_array(jsonb_build_object('produto_id', produto, 'quantidade', 1)), null);
    raise exception using errcode = 'XX000', message = 'FAIL pedido do site aceitou item só do PDV';
  exception when sqlstate 'P0001' then
    if sqlerrm not like '%não está mais disponível%' then raise exception 'FAIL mensagem: %', sqlerrm; end if;
  end;
  reset role;

  -- Ordem dos produtos
  perform set_config('request.jwt.claims', jsonb_build_object('sub', admin_id, 'role', 'authenticated')::text, true);
  perform public.salvar_ordem_produtos_catalogo('marca');
  if (select ordem_produtos from public.catalogo_tema where id = 1) <> 'marca' then raise exception 'FAIL salvar ordem catálogo'; end if;
  begin
    perform public.salvar_ordem_produtos_catalogo('aleatorio');
    raise exception using errcode = 'XX000', message = 'FAIL ordem inválida aceita';
  exception when sqlstate 'P0001' then null; end;
  begin
    update public.configuracoes set ordem_produtos = 'aleatorio' where id = 1;
    raise exception using errcode = 'XX000', message = 'FAIL config aceitou ordem inválida';
  exception when check_violation then null; end;
  update public.configuracoes set ordem_produtos = 'marca' where id = 1;
  raise notice 'OK so_pdv_ordem_produtos';
end;
$test$;
rollback;
