-- Códigos de barras: vários por produto (e por variação), sem repetir entre
-- produtos nem colidir com o SKU de outro produto; sem a chave nada muda; lista
-- vazia apaga; trocar códigos entre variações no mesmo salvamento funciona;
-- excluir o produto apaga os códigos; o PDV (admin e operador) recebe códigos e
-- SKUs dos produtos ativos; só o admin lê a tabela e grava.
-- Rode: psql -v ON_ERROR_STOP=1 -f tests/sql/codigos_barras.sql
begin;
set local statement_timeout = '25s';
do $test$
declare
  admin_id uuid := (select user_id from public.admins where papel = 'admin' limit 1);
  operador_id uuid := (select user_id from public.admins where papel = 'operador' limit 1);
  cerveja uuid := gen_random_uuid();
  vodka uuid := gen_random_uuid();
  oculto uuid := gen_random_uuid();
  familia uuid := gen_random_uuid();
  v1 uuid := gen_random_uuid();
  v2 uuid := gen_random_uuid();
  dados jsonb := '{"nome":"QA Cerveja Barras","preco":800,"descricao":"","visibilidade":"visivel","disponivel":true}';
  fam jsonb := '{"nome":"QA Energético Barras","preco":1200,"descricao":"","visibilidade":"visivel","disponivel":true}';
  lista text[];
  n integer;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', admin_id, 'role', 'authenticated')::text, true);

  -- Vários códigos por produto, na ordem digitada, sem espaços nas pontas; SKU igual a um código do próprio produto é aceito
  perform public.salvar_cadastro_produto(cerveja, dados || '{"codigo":"QA-CERV-350","codigos_barras":[" 7890000000011 ","7890000000028","QA-CERV-350"]}', '[]', null, '', '[]', '[]');
  select array_agg(codigo order by ordem) into lista from public.produto_codigos_barras where produto_id = cerveja;
  if lista is distinct from array['7890000000011','7890000000028','QA-CERV-350'] then raise exception 'FAIL gravar vários: %', lista; end if;

  -- Sem a chave "codigos_barras" (telas antigas) não mexe
  perform public.salvar_cadastro_produto(cerveja, dados || '{"codigo":"QA-CERV-350"}', '[]', null, '', '[]', '[]');
  if (select count(*) from public.produto_codigos_barras where produto_id = cerveja) <> 3 then raise exception 'FAIL sem chave apagou'; end if;

  -- Editar substitui a lista
  perform public.salvar_cadastro_produto(cerveja, dados || '{"codigo":"QA-CERV-350","codigos_barras":["7890000000028","7890000000035"]}', '[]', null, '', '[]', '[]');
  select array_agg(codigo order by ordem) into lista from public.produto_codigos_barras where produto_id = cerveja;
  if lista is distinct from array['7890000000028','7890000000035'] then raise exception 'FAIL substituir: %', lista; end if;

  -- Mesmo código em outro produto é recusado (sem diferenciar maiúsculas) e nada do salvamento fica
  perform public.salvar_cadastro_produto(vodka, dados || '{"nome":"QA Vodka Barras","codigo":"QA-VODKA"}', '[]', null, '', '[]', '[]');
  begin
    perform public.salvar_cadastro_produto(vodka, dados || '{"nome":"QA Vodka MUDOU","codigo":"QA-VODKA","codigos_barras":["7890000000035"]}', '[]', null, '', '[]', '[]');
    raise exception using errcode = 'XX000', message = 'FAIL código repetido entre produtos aceito';
  exception when sqlstate 'P0001' then
    if sqlerrm not like '%já está em uso por "QA Cerveja Barras"%' then raise exception 'FAIL mensagem repetido: %', sqlerrm; end if;
  end;
  if (select nome from public.produtos where id = vodka) <> 'QA Vodka Barras' then raise exception 'FAIL salvamento parcial com código repetido'; end if;
  begin
    perform public.salvar_cadastro_produto(vodka, dados || '{"nome":"QA Vodka Barras","codigos_barras":["qa-cerv-350"]}', '[]', null, '', '[]', '[]');
    raise exception using errcode = 'XX000', message = 'FAIL código igual a código de outro (maiúsculas) aceito';
  exception when sqlstate 'P0001' then null; end;

  -- Código igual ao SKU de outro produto é recusado, e o contrário também
  begin
    perform public.salvar_cadastro_produto(cerveja, dados || '{"codigos_barras":["qa-vodka"]}', '[]', null, '', '[]', '[]');
    raise exception using errcode = 'XX000', message = 'FAIL código igual ao SKU de outro aceito';
  exception when sqlstate 'P0001' then
    if sqlerrm not like '%já é o SKU de "QA Vodka Barras"%' then raise exception 'FAIL mensagem SKU: %', sqlerrm; end if;
  end;
  begin
    perform public.salvar_cadastro_produto(vodka, dados || '{"nome":"QA Vodka Barras","codigo":"7890000000028"}', '[]', null, '', '[]', '[]');
    raise exception using errcode = 'XX000', message = 'FAIL SKU igual a código de outro aceito';
  exception when sqlstate 'P0001' then
    if sqlerrm not like '%já é um código de barras de "QA Cerveja Barras"%' then raise exception 'FAIL mensagem SKU x código: %', sqlerrm; end if;
  end;

  -- Repetido na mesma lista, com espaço no meio ou longo demais é recusado
  begin
    perform public.salvar_cadastro_produto(vodka, dados || '{"nome":"QA Vodka Barras","codigos_barras":["111","111"]}', '[]', null, '', '[]', '[]');
    raise exception using errcode = 'XX000', message = 'FAIL repetido na lista aceito';
  exception when sqlstate 'P0001' then null; end;
  begin
    perform public.salvar_cadastro_produto(vodka, dados || '{"nome":"QA Vodka Barras","codigos_barras":["789 000"]}', '[]', null, '', '[]', '[]');
    raise exception using errcode = 'XX000', message = 'FAIL código com espaço aceito';
  exception when sqlstate 'P0001' then null; end;
  begin
    perform public.salvar_cadastro_produto(vodka, dados || jsonb_build_object('nome', 'QA Vodka Barras', 'codigos_barras', jsonb_build_array(repeat('9', 101))), '[]', null, '', '[]', '[]');
    raise exception using errcode = 'XX000', message = 'FAIL código longo aceito';
  exception when sqlstate 'P0001' then null; end;

  -- Lista vazia apaga; vazios na lista são ignorados
  perform public.salvar_cadastro_produto(vodka, dados || '{"nome":"QA Vodka Barras","codigos_barras":["", "7891111111111"]}', '[]', null, '', '[]', '[]');
  if (select count(*) from public.produto_codigos_barras where produto_id = vodka) <> 1 then raise exception 'FAIL vazios na lista'; end if;
  perform public.salvar_cadastro_produto(vodka, dados || '{"nome":"QA Vodka Barras","codigos_barras":[]}', '[]', null, '', '[]', '[]');
  if exists (select 1 from public.produto_codigos_barras where produto_id = vodka) then raise exception 'FAIL lista vazia não apagou'; end if;

  -- Variações: cada uma com seus códigos; trocar os códigos entre elas no mesmo salvamento funciona
  perform public.salvar_cadastro_produto(v1, fam, '[]', familia, 'Sabor', jsonb_build_array(
    jsonb_build_object('id', v1, 'nome', 'Melancia', 'preco', 1200, 'codigo', 'QA-EN-MEL', 'codigos_barras', jsonb_build_array('7892222222221', '7892222222222')),
    jsonb_build_object('id', v2, 'nome', 'Tropical', 'preco', 1200, 'codigo', 'QA-EN-TRO', 'codigos_barras', jsonb_build_array('7893333333331'))), '[]');
  if (select count(*) from public.produto_codigos_barras where produto_id = v1) <> 2
     or (select count(*) from public.produto_codigos_barras where produto_id = v2) <> 1 then raise exception 'FAIL variações'; end if;
  perform public.salvar_cadastro_produto(v1, fam, '[]', familia, 'Sabor', jsonb_build_array(
    jsonb_build_object('id', v1, 'nome', 'Melancia', 'preco', 1200, 'codigo', 'QA-EN-MEL', 'codigos_barras', jsonb_build_array('7893333333331')),
    jsonb_build_object('id', v2, 'nome', 'Tropical', 'preco', 1200, 'codigo', 'QA-EN-TRO', 'codigos_barras', jsonb_build_array('7892222222221', '7892222222222'))), '[]');
  if (select produto_id from public.produto_codigos_barras where codigo = '7893333333331') <> v1
     or (select count(*) from public.produto_codigos_barras where produto_id = v2) <> 2 then raise exception 'FAIL trocar entre variações'; end if;
  -- Variação sem a chave mantém os seus
  perform public.salvar_cadastro_produto(v1, fam, '[]', familia, 'Sabor', jsonb_build_array(
    jsonb_build_object('id', v1, 'nome', 'Melancia', 'preco', 1200, 'codigos_barras', '[]'::jsonb),
    jsonb_build_object('id', v2, 'nome', 'Tropical', 'preco', 1200)), '[]');
  if exists (select 1 from public.produto_codigos_barras where produto_id = v1)
     or (select count(*) from public.produto_codigos_barras where produto_id = v2) <> 2 then raise exception 'FAIL variação sem chave'; end if;
  -- Mesmo código em duas variações é recusado
  begin
    perform public.salvar_cadastro_produto(v1, fam, '[]', familia, 'Sabor', jsonb_build_array(
      jsonb_build_object('id', v1, 'nome', 'Melancia', 'preco', 1200, 'codigos_barras', jsonb_build_array('7892222222221')),
      jsonb_build_object('id', v2, 'nome', 'Tropical', 'preco', 1200, 'codigos_barras', jsonb_build_array('7892222222221'))), '[]');
    raise exception using errcode = 'XX000', message = 'FAIL mesmo código em duas variações aceito';
  exception when sqlstate 'P0001' then null; end;

  -- PDV: admin e operador recebem códigos de barras e SKUs dos produtos ativos; inativo fica de fora
  perform public.salvar_cadastro_produto(oculto, dados || '{"nome":"QA Oculto Barras","visibilidade":"oculto","ativo":false,"codigo":"QA-OCULTO","codigos_barras":["7894444444444"]}', '[]', null, '', '[]', '[]');
  if (select ativo from public.produtos where id = oculto) then raise exception 'FAIL fixture oculto'; end if;
  if not exists (select 1 from public.codigos_pdv() c where c.produto_id = cerveja and c.codigo = '7890000000035' and c.tipo = 'barras')
     or not exists (select 1 from public.codigos_pdv() c where c.produto_id = cerveja and c.codigo = 'QA-CERV-350' and c.tipo = 'sku')
     or not exists (select 1 from public.codigos_pdv() c where c.produto_id = v2 and c.codigo = '7892222222222') then raise exception 'FAIL codigos_pdv admin'; end if;
  if exists (select 1 from public.codigos_pdv() c where c.produto_id = oculto) then raise exception 'FAIL codigos_pdv trouxe inativo'; end if;

  perform set_config('request.jwt.claims', jsonb_build_object('sub', operador_id, 'role', 'authenticated')::text, true);
  select count(*) into n from public.codigos_pdv() c where c.produto_id in (cerveja, v2);
  if n < 4 then raise exception 'FAIL codigos_pdv operador: %', n; end if;
  begin
    perform public.salvar_cadastro_produto(vodka, dados || '{"nome":"QA Vodka Barras","codigos_barras":["1"]}', '[]', null, '', '[]', '[]');
    raise exception using errcode = 'XX000', message = 'FAIL operador gravou código';
  exception when sqlstate 'P0001' then null; end;

  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  begin
    perform * from public.codigos_pdv();
    raise exception using errcode = 'XX000', message = 'FAIL anônimo leu códigos do PDV';
  exception when sqlstate 'P0001' then null; end;

  -- Excluir o produto apaga os códigos
  delete from public.produtos where id = cerveja;
  if exists (select 1 from public.produto_codigos_barras where produto_id = cerveja) then raise exception 'FAIL códigos órfãos'; end if;
  raise notice 'OK codigos_barras';
end;
$test$;

-- Permissão direta na tabela: operador não lê nem grava; admin lê
create temp table qa_equipe on commit drop as
  select (select user_id from public.admins where papel = 'admin' limit 1) as admin_id,
         (select user_id from public.admins where papel = 'operador' limit 1) as operador_id;
grant select on qa_equipe to authenticated;
select set_config('request.jwt.claims', jsonb_build_object('sub', operador_id, 'role', 'authenticated')::text, true) from qa_equipe;
set local role authenticated;
do $$ begin
  if exists (select 1 from public.produto_codigos_barras) then raise exception 'FAIL operador leu a tabela'; end if;
  begin
    insert into public.produto_codigos_barras (produto_id, codigo) values (gen_random_uuid(), 'QA-DIRETO');
    raise exception using errcode = 'XX000', message = 'FAIL gravou direto na tabela';
  exception when insufficient_privilege then null; end;
end $$;
select set_config('request.jwt.claims', jsonb_build_object('sub', admin_id, 'role', 'authenticated')::text, true) from qa_equipe;
do $$ begin
  if not exists (select 1 from public.produto_codigos_barras) then raise exception 'FAIL admin não leu a tabela'; end if;
end $$;
reset role;
rollback;
select 'PASS: vários códigos por produto e variação, sem repetir nem colidir com SKU, troca entre variações, PDV para a equipe, só admin lê e grava. Fixtures desfeitas.' as resultado;
