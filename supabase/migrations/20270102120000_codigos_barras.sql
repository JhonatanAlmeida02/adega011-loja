-- Códigos de barras dos produtos.
--
-- Cada produto (ou cada variação, que também é um produto) pode ter vários
-- códigos de barras: EAN da unidade, do fardo, de um fornecedor novo… Um código
-- pertence a um produto só (sem diferenciar maiúsculas) e não pode ser o SKU de
-- outro produto, para que bipar nunca fique ambíguo. O SKU do próprio produto
-- pode ser igual a um dos seus códigos.
--
-- Cadastro: salvar_cadastro_produto aceita p_dados.codigos_barras (produto
-- simples/kit) ou p_variacoes[].codigos_barras (cada variação), uma lista de
-- textos que substitui a lista atual. Sem a chave, nada muda (clientes antigos
-- continuam funcionando). Lista vazia apaga os códigos.
--
-- PDV: public.codigos_pdv() devolve os códigos de barras e os SKUs dos produtos
-- ativos para a equipe (admin e operador), que não lê produto_importacao.

create table if not exists public.produto_codigos_barras (
  id uuid primary key default gen_random_uuid(),
  produto_id uuid not null references public.produtos(id) on delete cascade,
  codigo text not null check (char_length(codigo) between 1 and 100 and codigo !~ '\s'),
  ordem integer not null default 0,
  criado_em timestamptz not null default now()
);
create unique index if not exists produto_codigos_barras_codigo_unico on public.produto_codigos_barras (lower(codigo));
create index if not exists produto_codigos_barras_produto on public.produto_codigos_barras (produto_id, ordem);

alter table public.produto_codigos_barras enable row level security;
revoke all on public.produto_codigos_barras from public, anon, authenticated;
grant select on public.produto_codigos_barras to authenticated;
drop policy if exists produto_codigos_barras_admin on public.produto_codigos_barras;
create policy produto_codigos_barras_admin on public.produto_codigos_barras
  for select to authenticated using ((select public.is_admin()));

/** Grava a lista de códigos de barras de um produto (substitui a atual). */
create or replace function privado.salvar_codigos_barras(p_produto uuid, p_codigos jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  item jsonb;
  v_codigo text;
  v_dono text;
  v_ordem integer := 0;
  vistos text[] := '{}';
begin
  if p_codigos is null or jsonb_typeof(p_codigos) = 'null' then
    p_codigos := '[]'::jsonb;
  end if;
  if jsonb_typeof(p_codigos) <> 'array' then
    raise exception 'Informe uma lista válida de códigos de barras.';
  end if;
  if jsonb_array_length(p_codigos) > 30 then
    raise exception 'Cadastre no máximo 30 códigos de barras por produto.';
  end if;

  delete from public.produto_codigos_barras where produto_id = p_produto;

  for item in select * from jsonb_array_elements(p_codigos) loop
    if jsonb_typeof(item) <> 'string' then
      raise exception 'Informe cada código de barras como texto.';
    end if;
    v_codigo := nullif(btrim(item #>> '{}'), '');
    continue when v_codigo is null;
    if char_length(v_codigo) > 100 then
      raise exception 'O código de barras pode ter até 100 caracteres.';
    end if;
    if v_codigo ~ '\s' then
      raise exception 'O código de barras % não pode ter espaços.', v_codigo;
    end if;
    if lower(v_codigo) = any(vistos) then
      raise exception 'O código de barras % está repetido.', v_codigo;
    end if;
    vistos := vistos || lower(v_codigo);

    select p.nome into v_dono
      from public.produto_codigos_barras c join public.produtos p on p.id = c.produto_id
     where lower(c.codigo) = lower(v_codigo) and c.produto_id <> p_produto
     limit 1;
    if found then
      raise exception 'O código de barras % já está em uso por "%".', v_codigo, v_dono;
    end if;
    select p.nome into v_dono
      from public.produto_importacao i join public.produtos p on p.id = i.produto_id
     where lower(i.codigo) = lower(v_codigo) and i.produto_id <> p_produto
     limit 1;
    if found then
      raise exception 'O código de barras % já é o SKU de "%".', v_codigo, v_dono;
    end if;

    insert into public.produto_codigos_barras (produto_id, codigo, ordem) values (p_produto, v_codigo, v_ordem);
    v_ordem := v_ordem + 1;
  end loop;
end;
$$;
revoke all on function privado.salvar_codigos_barras(uuid, jsonb) from public, anon, authenticated;

-- O SKU também não pode ser o código de barras de outro produto.
create or replace function privado.salvar_sku(p_produto uuid, p_codigo text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_codigo text := nullif(btrim(coalesce(p_codigo, '')), '');
  v_dono text;
begin
  if v_codigo is not null and char_length(v_codigo) > 100 then
    raise exception 'O SKU pode ter até 100 caracteres.';
  end if;
  if v_codigo is not null then
    select p.nome into v_dono
      from public.produto_importacao i join public.produtos p on p.id = i.produto_id
     where lower(i.codigo) = lower(v_codigo) and i.produto_id <> p_produto
     limit 1;
    if found then
      raise exception 'O SKU % já está em uso por "%".', v_codigo, v_dono;
    end if;
    select p.nome into v_dono
      from public.produto_codigos_barras c join public.produtos p on p.id = c.produto_id
     where lower(c.codigo) = lower(v_codigo) and c.produto_id <> p_produto
     limit 1;
    if found then
      raise exception 'O SKU % já é um código de barras de "%".', v_codigo, v_dono;
    end if;
  end if;

  if exists (select 1 from public.produto_importacao where produto_id = p_produto) then
    update public.produto_importacao set codigo = v_codigo where produto_id = p_produto;
  elsif v_codigo is not null then
    insert into public.produto_importacao (produto_id, codigo, origem)
    values (p_produto, v_codigo, jsonb_build_object('fonte', 'cadastro'));
  end if;
end;
$$;
revoke all on function privado.salvar_sku(uuid, text) from public, anon, authenticated;

-- Mesmo corpo de 20261202000000_promocao_produtos.sql, com os códigos de barras:
-- os códigos antigos dos produtos enviados saem antes de gravar (permite trocar
-- códigos entre variações e trocar SKU por código) e os novos entram no fim.
create or replace function public.salvar_cadastro_produto(
  p_id uuid, p_dados jsonb, p_componentes jsonb, p_familia uuid,
  p_atributo text, p_variacoes jsonb, p_custos jsonb
) returns jsonb language plpgsql security definer set search_path='' as $$
declare resultado jsonb; ids uuid[]; linha jsonb; sku uuid; valor numeric; v_marca uuid; marca_nome text;
begin
  perform privado.exigir_admin();
  perform pg_advisory_xact_lock(11011011);
  if p_custos is null or jsonb_typeof(p_custos)<>'array' then
    raise exception 'Informe uma lista válida de custos.';
  end if;
  if jsonb_array_length(p_custos)>50 then raise exception 'Informe no máximo 50 custos.';end if;
  if exists(select 1 from jsonb_array_elements(p_custos)e group by e->>'produto_id' having count(*)>1) then
    raise exception 'Há custos duplicados para o mesmo produto.';
  end if;
  -- Códigos de barras: libera os antigos antes de gravar SKUs e códigos novos.
  if p_familia is null then
    if p_dados ? 'codigos_barras' then
      delete from public.produto_codigos_barras where produto_id=p_id;
    end if;
  elsif p_variacoes is not null and jsonb_typeof(p_variacoes)='array' then
    delete from public.produto_codigos_barras
     where produto_id in (select (e->>'id')::uuid from jsonb_array_elements(p_variacoes)e where e ? 'codigos_barras');
  end if;
  if p_familia is null then
    resultado:=public.salvar_produto_com_kit(p_id,p_dados,p_componentes);
    ids:=array[p_id];
  else
    resultado:=public.salvar_produto_variacoes(p_familia,p_dados,p_atributo,p_variacoes);
    select array_agg((e->>'id')::uuid) into ids from jsonb_array_elements(resultado)e;
  end if;
  for linha in select * from jsonb_array_elements(p_custos) loop
    sku:=(linha->>'produto_id')::uuid;
    if sku is null or not(sku=any(ids)) then raise exception 'O custo deve pertencer a um produto deste cadastro.';end if;
    if not(linha ? 'custo') or jsonb_typeof(linha->'custo') not in ('number','null') then
      raise exception 'Informe um custo válido em centavos.';
    end if;
    valor:=(linha->>'custo')::numeric;
    if valor is not null and (valor<0 or valor<>trunc(valor) or valor>2147483647) then
      raise exception 'O custo deve ser positivo ou zero, em centavos inteiros.';
    end if;
    if valor is null then
      update public.produto_importacao set custo=null where produto_id=sku;
    else
      insert into public.produto_importacao(produto_id,codigo,custo,origem)
      values(sku,null,valor::integer,'{"cadastro_manual":true}')
      on conflict(produto_id) do update set custo=excluded.custo;
    end if;
  end loop;
  -- Marca (a mesma para todas as variações). Digitada como texto: usa a que já
  -- existe (sem diferenciar maiúsculas) ou cria uma nova. Vazio tira a marca.
  if p_dados ? 'marca' then
    marca_nome:=nullif(btrim(regexp_replace(coalesce(p_dados->>'marca',''),'\s+',' ','g')),'');
    if marca_nome is not null then
      if char_length(marca_nome)>60 then raise exception 'A marca pode ter até 60 caracteres.';end if;
      select id into v_marca from public.marcas where lower(nome)=lower(marca_nome);
      if v_marca is null then insert into public.marcas(nome) values(marca_nome) returning id into v_marca;end if;
    end if;
    update public.produtos set marca_id=v_marca where id=any(ids) and marca_id is distinct from v_marca;
    delete from public.marcas m where not exists(select 1 from public.produtos p where p.marca_id=m.id);
  end if;
  -- Promoção: o preço digitado é o normal; com preço promocional, o produto passa
  -- a cobrar o promocional e guarda o normal em preco_de. Vazio (null) encerra.
  if p_familia is null then
    if p_dados ? 'preco_promocional' then
      perform privado.aplicar_promocao(p_id,(p_dados->>'preco')::integer,p_dados->'preco_promocional');
    end if;
  else
    for linha in select * from jsonb_array_elements(p_variacoes) loop
      if linha ? 'preco_promocional' then
        perform privado.aplicar_promocao((linha->>'id')::uuid,(linha->>'preco')::integer,linha->'preco_promocional');
      end if;
    end loop;
  end if;
  -- Códigos de barras (depois dos SKUs, para conferir conflito com eles)
  if p_familia is null then
    if p_dados ? 'codigos_barras' then
      perform privado.salvar_codigos_barras(p_id,p_dados->'codigos_barras');
    end if;
  else
    for linha in select * from jsonb_array_elements(p_variacoes) loop
      if linha ? 'codigos_barras' then
        perform privado.salvar_codigos_barras((linha->>'id')::uuid,linha->'codigos_barras');
      end if;
    end loop;
  end if;
  if p_familia is null then
    perform privado.salvar_visibilidade_produto(p_id,p_dados);
    select to_jsonb(p) into resultado from public.produtos p where id=p_id;
  else
    for linha in select * from jsonb_array_elements(p_variacoes) loop
      perform privado.salvar_visibilidade_produto((linha->>'id')::uuid,p_dados||linha);
    end loop;
    select jsonb_agg(to_jsonb(p) order by e.ord) into resultado
      from jsonb_array_elements(p_variacoes) with ordinality e(dados,ord)
      join public.produtos p on p.id=(e.dados->>'id')::uuid;
  end if;
  return resultado;
end;
$$;
revoke all on function public.salvar_cadastro_produto(uuid,jsonb,jsonb,uuid,text,jsonb,jsonb) from public,anon;
grant execute on function public.salvar_cadastro_produto(uuid,jsonb,jsonb,uuid,text,jsonb,jsonb) to authenticated;

/** Códigos para bipar no PDV: códigos de barras e SKUs dos produtos ativos. */
create or replace function public.codigos_pdv()
returns table (produto_id uuid, codigo text, tipo text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform privado.exigir_equipe();
  return query
    select c.produto_id, c.codigo, 'barras'::text
      from public.produto_codigos_barras c join public.produtos p on p.id = c.produto_id
     where p.ativo
    union all
    select i.produto_id, i.codigo, 'sku'::text
      from public.produto_importacao i join public.produtos p on p.id = i.produto_id
     where p.ativo and i.codigo is not null;
end;
$$;
revoke all on function public.codigos_pdv() from public, anon;
grant execute on function public.codigos_pdv() to authenticated;

notify pgrst, 'reload schema';
