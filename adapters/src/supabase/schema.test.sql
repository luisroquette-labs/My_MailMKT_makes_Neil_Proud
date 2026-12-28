begin;

do $$
begin
  if not exists (
    select 1 from pg_indexes
     where schemaname = 'public' and tablename = 'nurture_email_log'
       and indexdef like '%(lead_id)%'
  ) then
    raise exception '7.12: falta indice por lead_id';
  end if;
end $$;

do $$
declare
  v_args jsonb := '{"html":"<p>conteudo sintetico</p>","subject":"teste","emailType":"teste"}';
  v_pending jsonb;
begin
  perform public.reserve_nurture_email_outbox('regressao-pendente', v_args, 'teste', array['origem']);

  select to_jsonb(p) into v_pending
    from public.list_nurture_email_outbox_pending() p
   where p.idempotency_key = 'regressao-pendente';
  if v_pending is null or v_pending ? 'email_args'
     or not (v_pending ?& array['idempotency_key', 'created_at', 'last_attempt_at']) then
    raise exception '7.6: listagem deve retornar apenas metadados';
  end if;
  if public.claim_nurture_email_outbox('regressao-pendente') is distinct from v_args then
    raise exception '7.6: reivindicacao deve preservar o conteudo';
  end if;
  if has_function_privilege('anon', 'public.list_nurture_email_outbox_pending()', 'execute')
     or has_function_privilege('authenticated', 'public.list_nurture_email_outbox_pending()', 'execute')
     or not has_function_privilege('service_role', 'public.list_nurture_email_outbox_pending()', 'execute') then
    raise exception '7.6: listagem deve continuar restrita ao service_role';
  end if;
end $$;

do $$
declare
  v_args jsonb := '{"html":"<p>conteudo sintetico</p>","subject":"teste","emailType":"teste"}';
  v_row public.nurture_email_outbox%rowtype;
begin
  perform public.reserve_nurture_email_outbox('regressao-concluir', v_args, 'teste', array['origem']);
  perform public.reserve_nurture_email_outbox('regressao-descartar', v_args, 'teste', array['origem']);
  perform public.reserve_nurture_email_outbox('regressao-pendente', v_args, 'teste', array['origem']);
  perform public.complete_nurture_email_outbox('regressao-concluir', 'entrega-teste');
  select * into v_row from public.nurture_email_outbox where idempotency_key = 'regressao-concluir';
  if v_row.email_args is distinct from (v_args - 'html') or v_row.sent_at is null
     or v_row.resend_id is distinct from 'entrega-teste' or v_row.source <> 'teste'
     or v_row.source_ids <> array['origem'] or v_row.created_at is null then
    raise exception '7.4: conclusao deve remover somente HTML e preservar metadados';
  end if;
  if public.claim_nurture_email_outbox('regressao-concluir') is not null
     or public.reserve_nurture_email_outbox('regressao-concluir', v_args, 'teste', '{}') then
    raise exception '7.4: conclusao deve preservar idempotencia';
  end if;

  perform public.discard_nurture_email_outbox('regressao-descartar');
  select * into v_row from public.nurture_email_outbox where idempotency_key = 'regressao-descartar';
  if v_row.email_args is distinct from (v_args - 'html') or v_row.dead_letter_at is null
     or v_row.source <> 'teste' or v_row.source_ids <> array['origem']
     or v_row.created_at is null then
    raise exception '7.4: descarte deve remover somente HTML e preservar metadados';
  end if;
  if public.claim_nurture_email_outbox('regressao-descartar') is not null
     or public.reserve_nurture_email_outbox('regressao-descartar', v_args, 'teste', '{}') then
    raise exception '7.4: descarte deve preservar idempotencia';
  end if;

  select * into v_row from public.nurture_email_outbox where idempotency_key = 'regressao-pendente';
  if v_row.email_args is distinct from v_args then
    raise exception '7.4: conteudo pendente deve permanecer intacto';
  end if;
end $$;

rollback;
