create table if not exists public.login_par (
  par_hash text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  refresh_token text not null,
  criado_em timestamptz not null default now()
);
alter table public.login_par enable row level security;
revoke all on public.login_par from anon, authenticated;
comment on table public.login_par is 'Passagem do login do Google do Safari para o app instalado no iPhone. Cada linha vale 5 min e some ao ser lida.';
