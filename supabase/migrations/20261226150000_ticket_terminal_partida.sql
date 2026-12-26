-- Terminal de embarque lido da reserva (ou digitado), para o cartão azul do voo.
-- O status ao vivo (flight_status.terminal_partida) continua tendo prioridade quando existe.
alter table public.ticket add column if not exists terminal_partida text;
