-- 1) Visibilidade "Só no PDV" (pdv): o produto continua ativo e à venda no
--    balcão, mas some do site e do catálogo. A leitura pública (anon e
--    clientes) não o enxerga, e criar_pedido (pedido do site) o recusa.
-- 2) Ordem dos produtos dentro de cada categoria, no site (configuracoes) e no
--    catálogo exportado (catalogo_tema): loja (manual), preco, semelhanca ou
--    marca (mesma marca junta; cada grupo do mais barato ao mais caro).

-- 1) Só no PDV -----------------------------------------------------------------
alter table public.produtos drop constraint if exists produtos_visibilidade_check;
alter table public.produtos add constraint produtos_visibilidade_check
  check (visibilidade in ('automatico', 'visivel', 'oculto', 'pdv'));

-- Quem não é da equipe (a loja) não vê o que é só do PDV
drop policy if exists "produtos_leitura" on public.produtos;
create policy "produtos_leitura" on public.produtos for select to anon, authenticated
  using ((ativo and visibilidade <> 'pdv') or (select public.is_equipe()));

-- Pedido do site: recusa item só do PDV (a função original passa a ser interna)
do $$
begin
  if to_regprocedure('privado.criar_pedido_base(text,text,text,uuid,text,text,integer,text,jsonb,uuid)') is null then
    alter function public.criar_pedido(text, text, text, uuid, text, text, integer, text, jsonb, uuid) set schema privado;
    alter function privado.criar_pedido(text, text, text, uuid, text, text, integer, text, jsonb, uuid) rename to criar_pedido_base;
  end if;
end $$;
revoke all on function privado.criar_pedido_base(text, text, text, uuid, text, text, integer, text, jsonb, uuid) from public, anon, authenticated;

create or replace function public.criar_pedido(
  p_cliente_nome text, p_cliente_telefone text, p_tipo text, p_regiao_id uuid, p_endereco text,
  p_pagamento text, p_troco_para integer, p_observacoes text, p_itens jsonb, p_cotacao_id uuid default null
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
begin
  if jsonb_typeof(p_itens) = 'array' and exists (
    select 1 from jsonb_array_elements(p_itens) e
      join public.produtos p on p.id::text = e ->> 'produto_id'
     where p.visibilidade = 'pdv'
  ) then
    raise exception 'Um dos produtos do carrinho não está mais disponível.';
  end if;
  return privado.criar_pedido_base(p_cliente_nome, p_cliente_telefone, p_tipo, p_regiao_id, p_endereco,
    p_pagamento, p_troco_para, p_observacoes, p_itens, p_cotacao_id);
end;
$$;
revoke all on function public.criar_pedido(text, text, text, uuid, text, text, integer, text, jsonb, uuid) from public;
grant execute on function public.criar_pedido(text, text, text, uuid, text, text, integer, text, jsonb, uuid) to anon, authenticated;

-- 2) Ordem dos produtos ----------------------------------------------------------
alter table public.configuracoes add column if not exists ordem_produtos text not null default 'loja';
alter table public.configuracoes drop constraint if exists configuracoes_ordem_produtos_check;
alter table public.configuracoes add constraint configuracoes_ordem_produtos_check
  check (ordem_produtos in ('loja', 'preco', 'semelhanca', 'marca'));

alter table public.catalogo_tema add column if not exists ordem_produtos text not null default 'loja';
alter table public.catalogo_tema drop constraint if exists catalogo_tema_ordem_produtos_check;
alter table public.catalogo_tema add constraint catalogo_tema_ordem_produtos_check
  check (ordem_produtos in ('loja', 'preco', 'semelhanca', 'marca'));

/** Salva como o catálogo exportado ordena os produtos. */
create or replace function public.salvar_ordem_produtos_catalogo(p_ordem text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform privado.exigir_admin();
  if p_ordem is null or p_ordem not in ('loja', 'preco', 'semelhanca', 'marca') then
    raise exception 'Ordem de produtos inválida.';
  end if;
  insert into public.catalogo_tema (id) values (1) on conflict do nothing;
  update public.catalogo_tema set ordem_produtos = p_ordem, atualizado_em = now() where id = 1;
end;
$$;
revoke all on function public.salvar_ordem_produtos_catalogo(text) from public, anon;
grant execute on function public.salvar_ordem_produtos_catalogo(text) to authenticated;

notify pgrst, 'reload schema';
