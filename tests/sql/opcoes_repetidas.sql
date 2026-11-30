-- Opção repetida: no grupo que permite (repetir), 4× a mesma opção conta para o
-- mínimo/máximo, soma o preço e baixa o estoque 4 vezes; no grupo que não
-- permite, continua recusada. Rode: psql -v ON_ERROR_STOP=1 -f tests/sql/opcoes_repetidas.sql
begin;
set local statement_timeout = '25s';
do $test$
declare
  kit uuid := gen_random_uuid();
  gelo uuid := gen_random_uuid();
  grupo uuid := gen_random_uuid();
  coco uuid := gen_random_uuid();
  mel uuid := gen_random_uuid();
  r jsonb; consumo jsonb;
begin
  insert into public.produtos (id, nome, preco, controla_estoque, estoque, unidade_estoque, volume_unidade, unidades_pacote)
    values (gelo, 'QA Gelo Coco', 300, true, 10, 'un', 1, 1);
  insert into public.produtos (id, nome, preco, eh_kit, unidade_estoque) values (kit, 'QA Combo Gelos', 5000, true, 'un');
  insert into public.grupos_opcoes (id, produto_id, nome, minimo, maximo, ordem) values (grupo, kit, 'Gelo de sabor', 4, 4, 0);
  insert into public.opcoes (id, grupo_id, nome, preco, ordem, componente_id, quantidade_consumo)
    values (coco, grupo, 'COCO', 50, 0, gelo, 1), (mel, grupo, 'MELANCIA', 0, 1, null, null);
  if not (select repetir from public.grupos_opcoes where id = grupo) then raise exception 'FAIL padrão repetir'; end if;

  -- 4× coco: aceito, preço 5000 + 4×50, consome 4 gelos
  r := privado.montar_itens(jsonb_build_array(jsonb_build_object('produto_id', kit, 'quantidade', 1,
         'opcoes', jsonb_build_array(coco, coco, coco, coco))));
  if (r ->> 'subtotal')::integer <> 5200 then raise exception 'FAIL preço: %', r ->> 'subtotal'; end if;
  consumo := privado.consumo_itens(r -> 'itens');
  if not exists (select 1 from jsonb_array_elements(consumo) e where (e ->> 'produto_id')::uuid = gelo and (e ->> 'quantidade')::integer = 4) then
    raise exception 'FAIL consumo: %', consumo;
  end if;
  -- 3× coco + 1 melancia também
  perform privado.montar_itens(jsonb_build_array(jsonb_build_object('produto_id', kit, 'quantidade', 1,
         'opcoes', jsonb_build_array(coco, coco, coco, mel))));
  -- 5 escolhas passa do máximo
  begin
    perform privado.montar_itens(jsonb_build_array(jsonb_build_object('produto_id', kit, 'quantidade', 1,
           'opcoes', jsonb_build_array(coco, coco, coco, coco, mel))));
    raise exception using errcode = 'XX000', message = 'FAIL passou do máximo';
  exception when sqlstate 'P0001' then null; end;
  -- Estoque: 3 combos × 4 gelos = 12 > 10
  begin
    perform privado.montar_itens(jsonb_build_array(jsonb_build_object('produto_id', kit, 'quantidade', 3,
           'opcoes', jsonb_build_array(coco, coco, coco, coco))));
    raise exception using errcode = 'XX000', message = 'FAIL vendeu sem estoque';
  exception when sqlstate 'P0001' then null; end;

  -- Combo à venda: 10 gelos de coco ÷ 4 = 2 combos (sem repetir seriam 0: só 1 sabor tem estoque).
  -- A melancia (sem estoque ligado = ilimitada) fica desligada nesta conta.
  update public.opcoes set disponivel = false where id = mel;
  if (select saldo from public.saldos_venda() where produto_id = kit) <> 2 then
    raise exception 'FAIL saldo do combo: %', (select saldo from public.saldos_venda() where produto_id = kit);
  end if;

  -- Grupo sem repetir: recusa
  update public.grupos_opcoes set repetir = false where id = grupo;
  if (select saldo from public.saldos_venda() where produto_id = kit) <> 0 then raise exception 'FAIL saldo sem repetir'; end if;
  update public.opcoes set disponivel = true where id = mel;
  begin
    perform privado.montar_itens(jsonb_build_array(jsonb_build_object('produto_id', kit, 'quantidade', 1,
           'opcoes', jsonb_build_array(coco, coco, mel, mel))));
    raise exception using errcode = 'XX000', message = 'FAIL aceitou repetida sem permitir';
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'Adicional repetido no pedido.' then raise exception 'FAIL mensagem: %', sqlerrm; end if;
  end;
  raise notice 'OK opcoes_repetidas';
end;
$test$;
rollback;
