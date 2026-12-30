-- Ordem dos cartões na folha "Cartão" (o Fausto arrasta para pôr primeiro os da viagem).
alter table public.payment_card add column if not exists ordem integer;
