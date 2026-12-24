import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { CheckCircle2, XCircle, Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { depositarLogin } from "@/lib/loginPar.functions";

/**
 * Volta do Google quando o login começou no app instalado no iPhone.
 * Esta tela abre na janela do Safari: entrega a sessão ao app e se desliga.
 */
export const Route = createFileRoute("/entrar-google")({
  component: EntrarGoogle,
  head: () => ({ meta: [{ title: "Entrar — Viagens Organizadas" }, { name: "robots", content: "noindex" }] }),
});

function apagarSessaoLocal() {
  try {
    const chaves: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i) ?? "";
      if (/^sb-.+-auth-token/.test(k)) chaves.push(k);
    }
    chaves.forEach((k) => localStorage.removeItem(k));
  } catch {
    /* sem storage */
  }
}

function EntrarGoogle() {
  const depositar = useServerFn(depositarLogin);
  const [estado, setEstado] = useState<"esperando" | "pronto" | "erro">("esperando");

  useEffect(() => {
    const par = new URLSearchParams(window.location.search).get("par") ?? "";
    (async () => {
      try {
        const { data } = await supabase.auth.getSession();
        const s = data.session;
        if (!par || !s?.refresh_token) throw new Error("sem sessão");
        // O Google voltou dentro do próprio app (mesmo aparelho e mesmo armazenamento):
        // o login já ficou salvo aqui, então é só abrir o app.
        let meu: { par?: string } | null = null;
        try {
          meu = JSON.parse(localStorage.getItem("evoque-login-par") ?? "null");
        } catch {
          meu = null;
        }
        const noApp =
          window.matchMedia?.("(display-mode: standalone)").matches ||
          (navigator as unknown as { standalone?: boolean }).standalone === true;
        if (meu?.par === par || noApp) {
          localStorage.removeItem("evoque-login-par");
          window.location.replace("/");
          return;
        }
        // Esta janela não fica logada: quem usa a sessão é o app.
        supabase.auth.stopAutoRefresh();
        await depositar({ data: { par, refreshToken: s.refresh_token } });
        apagarSessaoLocal();
        setEstado("pronto");
        // Algumas versões do iPhone deixam fechar a janela sozinha.
        setTimeout(() => window.close(), 800);
      } catch {
        apagarSessaoLocal();
        setEstado("erro");
      }
    })();
  }, []);

  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-6 bg-background px-6 text-center">
      {estado === "esperando" && <Loader2 size={72} className="animate-spin text-primary" />}
      {estado === "pronto" && (
        <>
          <CheckCircle2 size={96} className="text-green-600" />
          <p className="text-2xl font-bold">Pronto!</p>
          <p className="text-xl">Volte para o app Viagens Organizadas: ele entra sozinho.</p>
          <a href="/" className="tap gradient-hero shadow-medium mt-2 flex w-full max-w-sm items-center justify-center rounded-2xl text-xl font-bold">
            Abrir o app
          </a>
        </>
      )}
      {estado === "erro" && (
        <>
          <XCircle size={96} className="text-destructive" />
          <p className="text-2xl font-bold">Não deu certo</p>
          <p className="text-xl">Volte para o app e toque em Entrar com Google de novo.</p>
        </>
      )}
    </div>
  );
}
