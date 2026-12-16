-- Documento do tipo "Outro" (fora do cofre) não salvava: o tipo não estava na lista permitida.
alter table public.traveler_document drop constraint if exists traveler_document_tipo_chk;
alter table public.traveler_document add constraint traveler_document_tipo_chk check (tipo = any (array['passaporte','visto','esta','eta_canada','eta_uk','etias','k_eta','outro_visto','rg','cnh','pid','vacina','outra_vacina','seguro','global_entry','outro']::text[]));
