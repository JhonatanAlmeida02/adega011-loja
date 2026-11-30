-- Promoção: o cadastro grava o preço normal em preco_de e cobra o promocional;
-- vale por variação; vazio encerra; promocional >= normal é recusado; mudar o
-- preço para cima do normal encerra sozinho; o pedido do site cobra o promocional.
-- Rode: psql -v ON_ERROR_STOP=1 -f tests/sql/promocao_produtos.sql
begin;
set local statement_timeout = '25s';
do $test$
declare
  admin_id uuid := (select user_id from public.admins where papel = 'admin' limit 1);
  simples uuid := gen_random_uuid();
  familia uuid := gen_random_uuid();
  v1 uuid := gen_random_uuid();
  v2 uuid := gen_random_uuid();
  dados jsonb := '{"nome":"QA Promo","preco":1000,"descricao":"","visibilidade":"visivel","disponivel":true}';
  n integer;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', admin_id, 'role', 'authenticated')::text, true);

  -- Simples em promoção: cobra 800, "de" 1000
  perform public.salvar_cadastro_produto(simples, dados || '{"preco_promocional":800}', '[]', null, '', '[]', '[]');
  if not exists (select 1 from public.produtos where id = simples and preco = 800 and preco_de = 1000) then raise exception 'FAIL promo simples'; end if;
  -- Salvar de novo com o mesmo normal mantém
  perform public.salvar_cadastro_produto(simples, dados || '{"preco_promocional":750}', '[]', null, '', '[]', '[]');
  if not exists (select 1 from public.produtos where id = simples and preco = 750 and preco_de = 1000) then raise exception 'FAIL trocar promo'; end if;
  -- Promocional maior ou igual ao normal é recusado
  begin
    perform public.salvar_cadastro_produto(simples, dados || '{"preco_promocional":1000}', '[]', null, '', '[]', '[]');
    raise exception using errcode = 'XX000', message = 'FAIL aceitou promo igual';
  exception when sqlstate 'P0001' then null; end;
  -- Vazio encerra
  perform public.salvar_cadastro_produto(simples, dados || '{"preco_promocional":null}', '[]', null, '', '[]', '[]');
  if not exists (select 1 from public.produtos where id = simples and preco = 1000 and preco_de is null) then raise exception 'FAIL encerrar pelo cadastro'; end if;

  -- Variações: só a primeira em promoção
  perform public.salvar_cadastro_produto(v1, dados || '{"nome":"QA Promo Fam"}', '[]', familia, 'Sabor',
    jsonb_build_array(jsonb_build_object('id', v1, 'nome', 'A', 'preco', 2000, 'preco_promocional', 1500),
                      jsonb_build_object('id', v2, 'nome', 'B', 'preco', 2000, 'preco_promocional', null)), '[]');
  if not exists (select 1 from public.produtos where id = v1 and preco = 1500 and preco_de = 2000)
     or not exists (select 1 from public.produtos where id = v2 and preco = 2000 and preco_de is null) then
    raise exception 'FAIL promo por variação';
  end if;

  -- Mudar o preço para cima do normal encerra sozinho (gatilho)
  update public.produtos set preco = 2500 where id = v1;
  if (select preco_de from public.produtos where id = v1) is not null then raise exception 'FAIL gatilho'; end if;

  -- encerrar_promocao volta ao preço normal
  perform public.salvar_cadastro_produto(simples, dados || '{"preco_promocional":900}', '[]', null, '', '[]', '[]');
  n := public.encerrar_promocao(array[simples, v2]);
  if n <> 1 or not exists (select 1 from public.produtos where id = simples and preco = 1000 and preco_de is null) then raise exception 'FAIL encerrar_promocao'; end if;

  -- Só o admin encerra
  perform set_config('request.jwt.claims', jsonb_build_object('role', 'anon')::text, true);
  set local role anon;
  begin
    perform public.encerrar_promocao(array[simples]);
    raise exception using errcode = 'XX000', message = 'FAIL anon encerrou';
  exception when insufficient_privilege or sqlstate 'P0001' then null; end;
  reset role;
  raise notice 'OK promocao_produtos';
end;
$test$;
rollback;
