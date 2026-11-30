-- Promoção nos produtos.
--
-- preco continua sendo o preço cobrado (site, PDV, kits, pedidos). Em promoção,
-- preco é o promocional e preco_de guarda o preço normal ("de R$ X por R$ Y").
-- Se preco deixar de ser menor que preco_de, a promoção acaba sozinha (gatilho).
-- No cadastro: p_dados.preco (normal) + p_dados.preco_promocional (ou na linha
-- de cada variação). encerrar_promocao volta ao preço normal.
-- configuracoes.promocoes_primeiro: no site, promoções no topo de cada categoria.

alter table public.produtos add column if not exists preco_de integer
  check (preco_de is null or preco_de between 1 and 100000000);

create or replace function privado.promocao_valida()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if new.preco_de is not null and (new.preco is null or new.preco_de <= new.preco) then
    new.preco_de := null;
  end if;
  return new;
end;
$$;
revoke all on function privado.promocao_valida() from public, anon, authenticated;
drop trigger if exists produtos_promocao on public.produtos;
create trigger produtos_promocao before insert or update of preco, preco_de on public.produtos
  for each row execute function privado.promocao_valida();

/** Aplica (ou encerra) a promoção de um SKU a partir do preço normal digitado. */
create or replace function privado.aplicar_promocao(p_id uuid, p_normal integer, p_promo jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare promo integer;
begin
  if p_promo is null or jsonb_typeof(p_promo) = 'null' then
    update public.produtos set preco_de = null where id = p_id and preco_de is not null;
    return;
  end if;
  if jsonb_typeof(p_promo) <> 'number' or (p_promo #>> '{}')::numeric <> trunc((p_promo #>> '{}')::numeric) then
    raise exception 'Informe um preço promocional válido.';
  end if;
  promo := (p_promo #>> '{}')::integer;
  if p_normal is null or promo < 1 or promo >= p_normal then
    raise exception 'O preço promocional precisa ser menor que o preço normal.';
  end if;
  update public.produtos set preco = promo, preco_de = p_normal where id = p_id;
end;
$$;
revoke all on function privado.aplicar_promocao(uuid, integer, jsonb) from public, anon, authenticated;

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

/** Tira da promoção (volta ao preço normal). */
create or replace function public.encerrar_promocao(p_ids uuid[])
returns integer language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  perform privado.exigir_admin();
  if p_ids is null or cardinality(p_ids) > 100 then raise exception 'Escolha de 1 a 100 produtos.'; end if;
  update public.produtos set preco = preco_de, preco_de = null where id = any(p_ids) and preco_de is not null;
  get diagnostics n = row_count;
  return n;
end;
$$;
revoke all on function public.encerrar_promocao(uuid[]) from public, anon;
grant execute on function public.encerrar_promocao(uuid[]) to authenticated;

alter table public.configuracoes add column if not exists promocoes_primeiro boolean not null default false;

notify pgrst, 'reload schema';
