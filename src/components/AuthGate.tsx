import { TravaFaceId } from "@/components/TravaFaceId";
import { useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import { LogIn, Chrome } from "lucide-react";
import { toast } from "sonner";
import { useServerFn } from "@tanstack/react-start";
import { useQueryClient } from "@tanstack/react-query";
import { garantirMinhaFicha } from "@/lib/compartilhar.functions";
import { buscarLogin } from "@/lib/loginPar.functions";

export function AuthGate({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [pronto, setPronto] = useState(false);

  const garantir = useServerFn(garantirMinhaFicha);
  const qc = useQueryClient();

  useEffect(() => {
    let vivo = true;
    let garantido = false;
    let erroRede = false;
    async function aplicar(s: Session | null, evento?: string) {
      // Sem internet, nunca derruba para a tela de login: usa a sessão guardada no aparelho.
      if (!s && (!navigator.onLine || erroRede)) s = sessaoGuardada();
      if (!s && evento && evento !== "SIGNED_OUT" && !navigator.onLine) return;
      if (s && !garantido && navigator.onLine) {
        garantido = true;
        garantir()
          .then(() => {
            void qc.invalidateQueries({ queryKey: ["pessoas"] });
            void qc.invalidateQueries({ queryKey: ["minha-pessoa"] });
          })
          .catch((e) => {
            garantido = false;
            console.error(e);
            // Login vencido/recusado pelo servidor com internet: limpa e pede para entrar de novo.
            if (navigator.onLine && /unauthorized|invalid token|jwt/i.test(String((e as Error)?.message ?? e))) {
              void sairDeVez();
            }
          });
      }
      if (vivo) {
        setSession(s);
        setPronto(true);
      }
    }
    const semRede = setTimeout(() => {
      if (!navigator.onLine) void aplicar(sessaoGuardada());
    }, 1500);
    // Erro de rede (Wi-Fi de avião sem internet, portal) conta como offline: usa a sessão guardada.
    const deRede = (e: unknown) =>
      /fetch|network|timeout|abort|load failed/i.test(String((e as Error)?.message ?? e));
    supabase.auth
      .getSession()
      .then(({ data, error }) => {
        if (error && deRede(error)) erroRede = true;
        return aplicar(data.session ?? (erroRede ? sessaoGuardada() : null));
      })
      .catch((e) => {
        erroRede = deRede(e);
        return aplicar(sessaoGuardada());
      });
    const { data: sub } = supabase.auth.onAuthStateChange((e, s) => {
      // Refresh que falhou por rede dispara SIGNED_OUT sem sessão: não derruba se houver sessão guardada.
      if (!s && e !== "SIGNED_OUT") erroRede = true;
      // Sessão recusada pelo servidor (renovação inválida) com internet: pede login de novo.
      if (e === "SIGNED_OUT" && navigator.onLine) erroRede = false;
      setTimeout(() => aplicar(s, e), 0);
    });
    // Internet voltou: renova a sessão (se não der, aí sim pede login).
    const voltou = () => {
      void supabase.auth.getSession().then(({ data }) => aplicar(data.session));
    };
    window.addEventListener("online", voltou);
    return () => {
      vivo = false;
      clearTimeout(semRede);
      sub.subscription.unsubscribe();
      window.removeEventListener("online", voltou);
    };
  }, []);

  if (!pronto) {
    return <div className="min-h-screen bg-background" />;
  }
  if (!session) return <Entrar />;
  return <TravaFaceId>{children}</TravaFaceId>;
}

/** Sessão salva pelo login no aparelho (mesmo vencida), para o modo leitura sem internet. */
function sessaoGuardada(): Session | null {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i) ?? "";
      if (!/^sb-.+-auth-token$/.test(k)) continue;
      const v = JSON.parse(localStorage.getItem(k) ?? "null") as
        Session | { currentSession?: Session } | null;
      const s =
        (v && "access_token" in v
          ? v
          : (v as { currentSession?: Session } | null)?.currentSession) ?? null;
      if (s?.user) return s as Session;
    }
  } catch {
    /* sem storage */
  }
  return null;
}

const CHAVE_PAR = "evoque-login-par";

/** Aberto pelo ícone da tela de início do iPhone (app instalado). */
function appInstalado(): boolean {
  if (typeof window === "undefined") return false;
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const standalone =
    window.matchMedia?.("(display-mode: standalone)").matches ||
    (navigator as unknown as { standalone?: boolean }).standalone === true;
  return ios && !!standalone;
}

function traduzErro(msg: string): { texto: string; espera?: number } {
  const m = msg.toLowerCase();
  const seg = /after (\d+) seconds?/.exec(m);
  if (seg || m.includes("rate limit") || m.includes("too many")) {
    const s = seg?.[1] ? parseInt(seg[1], 10) : 60;
    return { texto: "Aguarde um minuto antes de tentar de novo.", espera: s };
  }
  if (m.includes("invalid login credentials")) return { texto: "E-mail ou senha incorretos." };
  if (m.includes("email not confirmed"))
    return { texto: "Confirme seu e-mail: abra o link que mandamos para você e entre de novo." };
  if (m.includes("user already registered") || m.includes("already been registered"))
    return { texto: "Já existe uma conta com este e-mail. Toque em Entrar." };
  if (m.includes("password should be at least"))
    return { texto: "A senha precisa ter pelo menos 8 caracteres." };
  if (m.includes("invalid email") || m.includes("unable to validate email"))
    return { texto: "Digite um e-mail válido." };
  if (m.includes("network") || m.includes("failed to fetch"))
    return { texto: "Sem conexão. Verifique a internet e tente de novo." };
  return { texto: "Não deu certo agora. Tente de novo em instantes." };
}

function Entrar() {
  const [email, setEmail] = useState("");
  const [senha, setSenha] = useState("");
  const [modo, setModo] = useState<"entrar" | "criar">("entrar");
  // No app instalado no iPhone, só o botão do Google aparece: o iPhone preenchia
  // sozinho uma senha antiga nos campos e dava "e-mail ou senha incorretos".
  const [soGoogle, setSoGoogle] = useState(false);
  useEffect(() => setSoGoogle(appInstalado()), []);
  const [carregando, setCarregando] = useState(false);
  const [espera, setEspera] = useState(0);
  const convite = typeof window !== "undefined" && window.location.pathname.startsWith("/convite/");

  const buscar = useServerFn(buscarLogin);

  // App instalado no iPhone: o Google abre numa janela do Safari, que não divide o login
  // com o app. A janela deixa a sessão no servidor com um código secreto (par) e o app busca.
  async function esperarPar(par: string, desde: number) {
    while (Date.now() - desde < 5 * 60 * 1000) {
      if (localStorage.getItem(CHAVE_PAR) !== JSON.stringify({ par, desde })) return;
      let refreshToken: string | null = null;
      try {
        refreshToken = (await buscar({ data: { par } })).refreshToken;
      } catch {
        // Conexão cortada ao abrir o Google ou app no fundo: tenta de novo daqui a pouco.
        refreshToken = null;
      }
      if (refreshToken) {
        localStorage.removeItem(CHAVE_PAR);
        const { error } = await supabase.auth.refreshSession({ refresh_token: refreshToken });
        if (error) {
          setCarregando(false);
          toast.error("Não deu certo agora. Tente de novo em instantes.");
        }
        return;
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
    localStorage.removeItem(CHAVE_PAR);
    setCarregando(false);
  }

  useEffect(() => {
    // O app foi reaberto no meio do login: continua esperando.
    try {
      const v = JSON.parse(localStorage.getItem(CHAVE_PAR) ?? "null") as { par: string; desde: number } | null;
      if (v?.par && Date.now() - v.desde < 5 * 60 * 1000) {
        setCarregando(true);
        void esperarPar(v.par, v.desde);
      } else localStorage.removeItem(CHAVE_PAR);
    } catch {
      /* sem storage */
    }
  }, []);

  async function entrarSocial(provedor: "google") {
    if (carregando) return;
    setCarregando(true);
    if (appInstalado()) {
      try {
        const bytes = crypto.getRandomValues(new Uint8Array(32));
        const par = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
        const desde = Date.now();
        localStorage.setItem(CHAVE_PAR, JSON.stringify({ par, desde }));
        const { data, error } = await supabase.auth.signInWithOAuth({
          provider: provedor,
          options: {
            redirectTo: `${window.location.origin}/entrar-google?par=${par}`,
            skipBrowserRedirect: true,
          },
        });
        if (error || !data.url) throw error ?? new Error("sem url");
        void esperarPar(par, desde);
        window.location.href = data.url;
      } catch {
        localStorage.removeItem(CHAVE_PAR);
        setCarregando(false);
        toast.error("Não deu certo agora. Tente de novo em instantes.");
      }
      return;
    }
    try {
      // O Supabase leva para o Google e volta para esta mesma tela já logado.
      const { error } = await supabase.auth.signInWithOAuth({
        provider: provedor,
        options: { redirectTo: window.location.href },
      });
      if (error) {
        setCarregando(false);
        toast.error("Não deu certo agora. Tente de novo em instantes.");
      }
    } catch {
      setCarregando(false);
      toast.error("Não deu certo agora. Tente de novo em instantes.");
    }
  }

  useEffect(() => {
    if (espera <= 0) return;
    const t = setTimeout(() => setEspera((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [espera]);

  async function enviar(e: React.FormEvent) {
    e.preventDefault();
    if (espera > 0 || carregando) return;
    setCarregando(true);
    if (modo === "criar") {
      const { data, error } = await supabase.auth.signUp({
        email,
        password: senha,
        options: { emailRedirectTo: window.location.href },
      });
      setCarregando(false);
      if (error) {
        const { texto, espera: s } = traduzErro(error.message);
        if (s) setEspera(s);
        if (texto.includes("Já existe")) setModo("entrar");
        toast.error(texto);
        return;
      }
      // Com a confirmação de e-mail ligada, a conta só abre depois do link.
      if (!data.session) toast.success("Pronto. Enviamos um link para o seu e-mail: abra para confirmar e entrar.");
      return;
    }
    const { data, error } = await supabase.auth.signInWithPassword({ email, password: senha });
    setCarregando(false);
    if (error) {
      const { texto, espera: s } = traduzErro(error.message);
      if (s) setEspera(s);
      toast.error(texto);
      return;
    }
    if (!data.session) toast.error("Não deu certo agora. Tente de novo em instantes.");
  }

  return (
    <div className="min-h-screen bg-background px-5 pt-16 pb-10">
      <div className="mx-auto w-full max-w-md">
        <div className="gradient-hero shadow-medium mb-8 flex h-32 items-center gap-4 rounded-2xl px-6">
          <img src="/icon-192.png" alt="" width={72} height={72} className="h-[72px] w-[72px] shrink-0 rounded-full" />
          <h1 className="text-3xl leading-tight">Viagens Organizadas</h1>
        </div>
        <p className="mb-6 text-lg text-foreground">
          {convite
            ? "Você recebeu um convite. Entre ou crie sua conta para continuar."
            : "Seus documentos, fidelidades e viagens, só seus. Compartilhe com quem quiser."}
        </p>

        <button
          type="button"
          onClick={() => entrarSocial("google")}
          disabled={carregando}
          className="tap mb-6 flex w-full items-center justify-center gap-3 rounded-2xl border-2 border-input bg-card text-xl font-bold text-foreground shadow-soft disabled:opacity-60"
        >
          <Chrome size={28} strokeWidth={2.2} />
          {carregando ? "Entrando com Google…" : "Entrar com Google"}
        </button>

        {soGoogle ? (
          <button
            type="button"
            onClick={() => setSoGoogle(false)}
            className="tap mt-2 w-full rounded-xl text-base font-semibold text-muted-foreground underline"
          >
            Entrar com e-mail e senha
          </button>
        ) : (
        <>
        <form onSubmit={enviar} className="space-y-4">
          <label className="block">
            <span className="text-base font-semibold">E-mail</span>
            <input
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="tap mt-2 w-full rounded-xl border-2 border-input bg-card px-4 text-lg text-foreground"
            />
          </label>
          <label className="block">
            <span className="text-base font-semibold">Senha</span>
            <input
              type="password"
              required
              autoComplete={modo === "entrar" ? "current-password" : "new-password"}
              value={senha}
              onChange={(e) => setSenha(e.target.value)}
              className="tap mt-2 w-full rounded-xl border-2 border-input bg-card px-4 text-lg text-foreground"
            />
          </label>

          <button
            type="submit"
            disabled={carregando || espera > 0}
            className="gradient-hero shadow-medium tap flex w-full items-center justify-center gap-3 rounded-2xl text-xl font-bold disabled:opacity-60"
          >
            <LogIn size={28} strokeWidth={2.2} />
            {espera > 0 ? `Aguarde ${espera}s` : modo === "entrar" ? "Entrar" : "Criar minha conta"}
          </button>
          {espera > 0 && (
            <p className="text-center text-base text-muted-foreground">
              Muitas tentativas seguidas. Tente de novo em {espera} segundos.
            </p>
          )}
        </form>

        <button
          onClick={() => setModo(modo === "entrar" ? "criar" : "entrar")}
          className="tap mt-4 w-full rounded-xl text-base font-semibold text-accent underline"
        >
          {modo === "entrar" ? "Não tenho conta · criar agora" : "Já tenho conta · entrar"}
        </button>
        </>
        )}
      </div>
    </div>
  );
}

/** Apaga a sessão guardada no aparelho e volta para a tela de entrar. */
export async function sairDeVez() {
  try {
    await supabase.auth.signOut({ scope: "local" });
  } catch {
    /* segue limpando */
  }
  try {
    for (const k of Object.keys(localStorage)) if (/^sb-.+-auth-token$/.test(k)) localStorage.removeItem(k);
  } catch {
    /* sem storage */
  }
  window.location.replace("/");
}
