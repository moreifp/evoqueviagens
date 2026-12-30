import { queryOptions } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

// Cartões do dono da conta (nome/tipo + 4 últimos dígitos) e qual foi usado em cada despesa.
// Tabelas privadas (RLS por conta): os outros participantes da viagem não veem.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as unknown as { from: (t: string) => any };

export type Cartao = { id: string; nome: string; final: string | null; ordem: number | null };

export const cartoesQuery = () =>
  queryOptions({
    queryKey: ["cartoes"],
    queryFn: async (): Promise<Cartao[]> => {
      const { data, error } = await db
        .from("payment_card")
        .select("id, nome, final, ordem")
        .is("deleted_at", null)
        .order("ordem", { ascending: true, nullsFirst: false })
        .order("nome");
      if (error) throw error;
      return data ?? [];
    },
  });

/** expense_id → card_id das despesas em que marquei o cartão. */
export const cartaoDasDespesasQuery = () =>
  queryOptions({
    queryKey: ["cartao-despesa"],
    queryFn: async (): Promise<Record<string, string | null>> => {
      const { data, error } = await db.from("expense_card").select("expense_id, card_id");
      if (error) throw error;
      return Object.fromEntries(
        ((data ?? []) as { expense_id: string; card_id: string | null }[]).map((r) => [
          r.expense_id,
          r.card_id,
        ]),
      );
    },
  });

export const rotuloCartao = (c: Cartao | undefined | null) =>
  c ? (c.final ? `${c.nome} ·${c.final}` : c.nome) : "";
