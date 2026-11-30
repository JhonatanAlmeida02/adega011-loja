-- Marca dos produtos.
--
-- Tabela de marcas (nome único, sem diferenciar maiúsculas) e a marca no
-- produto: marca_id e o nome (marca), mantido igual ao da tabela por gatilho,
-- para a loja e o painel lerem sem junção. No cadastro a marca é digitada como
-- texto: salvar_cadastro_produto usa a existente ou cria; marca sem produto some.

create table if not exists public.marcas (
  id uuid primary key default gen_random_uuid(),
  nome text not null check (char_length(nome) between 1 and 60 and nome = btrim(nome)),
  criado_em timestamptz not null default now()
);
create unique index if not exists marcas_nome_unico on public.marcas (lower(nome));
alter table public.marcas enable row level security;
drop policy if exists "marcas_leitura" on public.marcas;
create policy "marcas_leitura" on public.marcas for select to anon, authenticated using (true);
revoke all on public.marcas from anon, authenticated;
grant select on public.marcas to anon, authenticated;

alter table public.produtos
  add column if not exists marca_id uuid references public.marcas (id) on delete set null,
  add column if not exists marca text;
create index if not exists produtos_marca_id on public.produtos (marca_id);

/** O nome da marca no produto acompanha a tabela de marcas. */
create or replace function privado.produto_nome_marca()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  new.marca := (select m.nome from public.marcas m where m.id = new.marca_id);
  return new;
end;
$$;
revoke all on function privado.produto_nome_marca() from public, anon, authenticated;
drop trigger if exists produtos_nome_marca on public.produtos;
create trigger produtos_nome_marca before insert or update of marca_id, marca on public.produtos
  for each row execute function privado.produto_nome_marca();

create or replace function privado.marca_renomeada()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.produtos set marca = new.nome where marca_id = new.id;
  return new;
end;
$$;
revoke all on function privado.marca_renomeada() from public, anon, authenticated;
drop trigger if exists marcas_renomeada on public.marcas;
create trigger marcas_renomeada after update of nome on public.marcas
  for each row execute function privado.marca_renomeada();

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

-- Clonar também copia a marca (a função original passa a ser interna)
do $$
begin
  if to_regprocedure('privado.clonar_produto_base(uuid,uuid,boolean,jsonb)') is null then
    alter function public.clonar_produto(uuid, uuid, boolean, jsonb) set schema privado;
    alter function privado.clonar_produto(uuid, uuid, boolean, jsonb) rename to clonar_produto_base;
  end if;
end $$;
revoke all on function privado.clonar_produto_base(uuid, uuid, boolean, jsonb) from public, anon, authenticated;

create or replace function public.clonar_produto(
  p_origem uuid, p_novo uuid, p_incluir_variacoes boolean default true,
  p_fotos jsonb default '{}'::jsonb
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare novo uuid; familia uuid;
begin
  novo := privado.clonar_produto_base(p_origem, p_novo, p_incluir_variacoes, p_fotos);
  select familia_id into familia from public.produtos where id = novo;
  update public.produtos set marca_id = (select marca_id from public.produtos where id = p_origem)
   where (id = novo or (familia is not null and familia_id = familia)) and marca_id is null;
  return novo;
end;
$$;
revoke all on function public.clonar_produto(uuid, uuid, boolean, jsonb) from public, anon;
grant execute on function public.clonar_produto(uuid, uuid, boolean, jsonb) to authenticated;

notify pgrst, 'reload schema';
