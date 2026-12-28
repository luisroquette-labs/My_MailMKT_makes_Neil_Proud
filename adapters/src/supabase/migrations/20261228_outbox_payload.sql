begin;

create index if not exists nurture_email_log_lead_id_idx on public.nurture_email_log (lead_id);

create or replace function public.complete_nurture_email_outbox(
  p_idempotency_key text, p_resend_id text
) returns void language plpgsql security definer set search_path = public as $$
begin
  update public.nurture_email_outbox
     set sent_at = now(), resend_id = p_resend_id, email_args = email_args - 'html'
   where idempotency_key = p_idempotency_key;
end $$;

create or replace function public.discard_nurture_email_outbox(
  p_idempotency_key text
) returns void language plpgsql security definer set search_path = public as $$
begin
  update public.nurture_email_outbox
     set dead_letter_at = now(), email_args = email_args - 'html'
   where idempotency_key = p_idempotency_key;
end $$;

drop function if exists public.list_nurture_email_outbox_pending();
create or replace function public.list_nurture_email_outbox_pending()
returns table (
  idempotency_key text,
  created_at timestamptz, last_attempt_at timestamptz
) language sql security definer set search_path = public as $$
  select o.idempotency_key, o.created_at, o.last_attempt_at
    from public.nurture_email_outbox o
   where o.sent_at is null and o.dead_letter_at is null
$$;

revoke execute on function public.complete_nurture_email_outbox(text, text) from public, anon, authenticated;
revoke execute on function public.discard_nurture_email_outbox(text) from public, anon, authenticated;
revoke execute on function public.list_nurture_email_outbox_pending() from public, anon, authenticated;
grant execute on function public.complete_nurture_email_outbox(text, text) to service_role;
grant execute on function public.discard_nurture_email_outbox(text) to service_role;
grant execute on function public.list_nurture_email_outbox_pending() to service_role;

update public.nurture_email_outbox
   set email_args = email_args - 'html'
 where (sent_at is not null or dead_letter_at is not null)
   and email_args ? 'html';

commit;
