-- Cartão usado pelo dono da conta numa despesa que ele pagou (total ou parcial).
-- Privado: só a conta dona vê os próprios cartões e qual usou — os outros participantes da viagem não.
-- Guarda só o nome/tipo e os 4 últimos dígitos, nunca o número inteiro.
create table if not exists public.payment_card (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null default auth.uid(),
  nome text not null check (char_length(nome) between 1 and 60),
  final text check (final is null or final ~ '^[0-9]{4}$'),
  created_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index if not exists payment_card_account_idx on public.payment_card (account_id) where deleted_at is null;

create table if not exists public.expense_card (
  expense_id uuid not null references public.expense(id) on delete cascade,
  account_id uuid not null default auth.uid(),
  card_id uuid references public.payment_card(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (expense_id, account_id)
);

alter table public.payment_card enable row level security;
alter table public.expense_card enable row level security;

create policy payment_card_dono on public.payment_card for all to authenticated
  using (account_id = (select auth.uid())) with check (account_id = (select auth.uid()));
create policy expense_card_dono on public.expense_card for all to authenticated
  using (account_id = (select auth.uid()))
  with check (
    account_id = (select auth.uid())
    and (card_id is null or exists (select 1 from public.payment_card c where c.id = card_id and c.account_id = (select auth.uid())))
  );

grant select, insert, update on public.payment_card to authenticated;
grant select, insert, update, delete on public.expense_card to authenticated;
