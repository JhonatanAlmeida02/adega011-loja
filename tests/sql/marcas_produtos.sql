-- Marca dos produtos: o cadastro cria a marca pelo nome (sem duplicar por
-- maiúsculas), aplica em todas as variações, renomear a marca atualiza os
-- produtos, tirar a marca apaga a que ficou sem produto, clonar copia a marca
-- e só o admin grava. Rode: psql -v ON_ERROR_STOP=1 -f tests/sql/marcas_produtos.sql
begin;
set local statement_timeout = '25s';
do $test$
declare
  admin_id uuid := (select user_id from public.admins where papel = 'admin' limit 1);
  simples uuid := gen_random_uuid();
  familia uuid := gen_random_uuid();
  v1 uuid := gen_random_uuid();
  v2 uuid := gen_random_uuid();
  copia uuid := gen_random_uuid();
  dados jsonb := '{"nome":"QA Marca Simples","preco":500,"descricao":"","ativo":true,"visibilidade":"visivel","disponivel":true}';
  m uuid;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', admin_id, 'role', 'authenticated')::text, true);

  -- Cria a marca pelo nome (espaços extras somem)
  perform public.salvar_cadastro_produto(simples, dados || '{"marca":"  Baly   Energy "}', '[]', null, '', '[]', '[]');
  select marca_id into m from public.produtos where id = simples;
  if m is null or (select marca from public.produtos where id = simples) <> 'Baly Energy' then raise exception 'FAIL criar marca'; end if;

  -- Mesmo nome com outras maiúsculas usa a mesma marca; variações recebem todas
  perform public.salvar_cadastro_produto(v1, dados || '{"nome":"QA Marca Fam","marca":"BALY ENERGY"}', '[]', familia, 'Sabor',
    jsonb_build_array(jsonb_build_object('id', v1, 'nome', 'Melancia', 'preco', 1500), jsonb_build_object('id', v2, 'nome', 'Tropical', 'preco', 1500)), '[]');
  if (select count(*) from public.marcas where lower(nome) = 'baly energy') <> 1 then raise exception 'FAIL marca duplicada'; end if;
  if (select count(*) from public.produtos where familia_id = familia and marca_id = m and marca = 'Baly Energy') <> 2 then raise exception 'FAIL variações sem marca'; end if;

  -- Sem a chave "marca" (telas antigas) não mexe
  perform public.salvar_cadastro_produto(simples, dados, '[]', null, '', '[]', '[]');
  if (select marca_id from public.produtos where id = simples) is distinct from m then raise exception 'FAIL sem chave apagou'; end if;

  -- Renomear a marca atualiza o nome nos produtos
  update public.marcas set nome = 'Baly' where id = m;
  if (select count(*) from public.produtos where marca_id = m and marca = 'Baly') <> 3 then raise exception 'FAIL renomear'; end if;

  -- Clonar copia a marca (nas variações também)
  perform public.clonar_produto(v1, copia, true, '{}');
  if (select count(*) from public.produtos p where p.familia_id = (select familia_id from public.produtos where id = copia) and p.marca_id = m) <> 2 then
    raise exception 'FAIL clonar sem marca';
  end if;
  delete from public.produtos where familia_id = (select familia_id from public.produtos where id = copia);

  -- Marca longa demais é recusada
  begin
    perform public.salvar_cadastro_produto(simples, dados || jsonb_build_object('marca', repeat('x', 61)), '[]', null, '', '[]', '[]');
    raise exception using errcode = 'XX000', message = 'FAIL marca longa';
  exception when sqlstate 'P0001' then null; end;

  -- Tirar a marca de todos: a marca sem produto some
  perform public.salvar_cadastro_produto(simples, dados || '{"marca":""}', '[]', null, '', '[]', '[]');
  if (select marca_id from public.produtos where id = simples) is not null then raise exception 'FAIL tirar marca'; end if;
  perform public.salvar_cadastro_produto(v1, dados || '{"nome":"QA Marca Fam","marca":null}', '[]', familia, 'Sabor',
    jsonb_build_array(jsonb_build_object('id', v1, 'nome', 'Melancia', 'preco', 1500), jsonb_build_object('id', v2, 'nome', 'Tropical', 'preco', 1500)), '[]');
  if exists (select 1 from public.marcas where id = m) then raise exception 'FAIL marca órfã ficou'; end if;

  -- Ninguém grava direto na tabela de marcas
  set local role authenticated;
  begin
    insert into public.marcas (nome) values ('Hack');
    raise exception using errcode = 'XX000', message = 'FAIL insert direto';
  exception when insufficient_privilege then null; end;
  reset role;

  -- Visitante lê as marcas
  set local role anon;
  perform count(*) from public.marcas;
  reset role;
  raise notice 'OK marcas_produtos';
end;
$test$;
rollback;
