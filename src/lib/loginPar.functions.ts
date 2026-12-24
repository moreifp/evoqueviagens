import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { adminClient, sha256Hex } from "./cadastro.server";

/**
 * Login do Google no app instalado no iPhone (ícone da tela de início).
 * O iPhone faz o login do Google numa janela do Safari, que não divide o login com o app.
 * O app cria um "par" secreto; a janela do Safari deixa aqui a sessão com esse par;
 * o app busca e entra. Cada passagem vale 5 minutos e é apagada ao ser lida.
 */
const PAR = z.string().regex(/^[A-Za-z0-9_-]{40,100}$/);
const VALIDADE_MS = 5 * 60 * 1000;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export const depositarLogin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ par: PAR, refreshToken: z.string().min(8).max(200) }).parse(d))
  .handler(async ({ data, context }) => {
    const db = (await adminClient()) as Db;
    const parHash = await sha256Hex(data.par);
    await db.from("login_par").delete().lt("criado_em", new Date(Date.now() - VALIDADE_MS).toISOString());
    const { error } = await db
      .from("login_par")
      .upsert({ par_hash: parHash, user_id: context.userId, refresh_token: data.refreshToken, criado_em: new Date().toISOString() });
    if (error) throw new Error("Não deu certo agora.");
    return { ok: true };
  });

export const buscarLogin = createServerFn({ method: "POST" })
  .inputValidator((d) => z.object({ par: PAR }).parse(d))
  .handler(async ({ data }) => {
    const db = (await adminClient()) as Db;
    const parHash = await sha256Hex(data.par);
    const { data: linha } = await db
      .from("login_par")
      .delete()
      .eq("par_hash", parHash)
      .gte("criado_em", new Date(Date.now() - VALIDADE_MS).toISOString())
      .select("refresh_token")
      .maybeSingle();
    return { refreshToken: (linha?.refresh_token as string | undefined) ?? null };
  });
