import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import {
  Camera,
  ChevronLeft,
  Eye,
  FileText,
  Loader2,
  Pencil,
  RefreshCw,
  Trash2,
  User,
  X,
} from "lucide-react";
import { buscarCotacaoDetalhe, type Expense } from "@/lib/data";
import { centavos, dividir } from "@/lib/divisao";
import { mutar } from "@/lib/outbox";
import { expensesQuery, membersQuery, tripQuery } from "@/lib/data";
import { categoria } from "@/lib/categorias";
import { dataBRCurta, fmtMoney } from "@/lib/format";
import { apagarDespesa, nomeCompleto, nomeCurto, useUid } from "@/lib/despesas";
import { AvatarPessoa } from "@/components/Pessoa";
import { comprimir } from "@/lib/imagem";
import { impressao } from "@/lib/despesas";
import { transcreverRecibo } from "@/lib/recibo.functions";
import { ehReciboStorage, reciboUrlQuery, subirRecibo, temRecibo } from "@/lib/reciboArquivo";
import { SeletorCartao } from "@/components/SeletorCartao";
import { cartaoDasDespesasQuery } from "@/lib/cartoes";

export const Route = createFileRoute("/trip/$id/despesas/$eid")({
  head: () => ({
    meta: [
      { title: "Despesa — Viagens Organizadas" },
      { name: "description", content: "Quem pagou, a parte de cada um e o comprovante." },
      { property: "og:title", content: "Despesa — Viagens Organizadas" },
      { property: "og:description", content: "Quem pagou, a parte de cada um e o comprovante." },
    ],
  }),
  component: Detalhe,
  errorComponent: ({ error }) => (
    <div role="alert" className="p-6 text-lg">
      {(error as Error).message}
    </div>
  ),
  notFoundComponent: () => <div className="p-6 text-lg">Despesa não encontrada.</div>,
});

function Detalhe() {
  const { id, eid } = Route.useParams();
  const uid = useUid();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data: trip } = useSuspenseQuery(tripQuery(id));
  const { data: despesas } = useSuspenseQuery(expensesQuery(id));
  const { data: membros } = useSuspenseQuery(membersQuery(id));
  const d = despesas.find((x) => x.id === eid);
  const { data: cartaoDasDespesas } = useQuery(cartaoDasDespesasQuery());
  const euId = membros.find((m) => m.meu)?.person_id ?? null;
  async function escolherCartao(cardId: string | null) {
    qc.setQueryData<Record<string, string | null>>(cartaoDasDespesasQuery().queryKey, (m) => ({
      ...(m ?? {}),
      [eid]: cardId,
    }));
    await mutar({
      tipo: "upsert",
      tabela: "expense_card",
      valores: { expense_id: eid, card_id: cardId, updated_at: new Date().toISOString() },
      onConflict: "expense_id,account_id",
    }).catch(() => toast("Não conseguimos guardar o cartão."));
  }
  const [telaCheia, setTelaCheia] = useState(false);
  const [online, setOnline] = useState(true);
  const [atualizando, setAtualizando] = useState(false);
  const [textoConta, setTextoConta] = useState<string | null>(null);
  const [mostrarTexto, setMostrarTexto] = useState(false);
  const [lendoConta, setLendoConta] = useState(false);
  const lerConta = useServerFn(transcreverRecibo);
  // Recibo: no storage (recibo_path "trip/…", URL assinada de 10 min) ou, no formato antigo, data URL buscada só desta despesa.
  const comRecibo = !!d && temRecibo(d);
  const { data: reciboUrl } = useQuery({
    ...reciboUrlQuery(eid, d?.recibo_path),
    enabled: comRecibo,
  });
  const urlRecibo = comRecibo ? (d?.comprovante_url ?? reciboUrl ?? null) : null;
  // Texto lido fica na própria despesa (recibo_texto). No formato antigo, ligado à foto por uma impressão.
  useEffect(() => {
    if (!d?.recibo_texto) setTextoConta(null);
    else if (ehReciboStorage(d.recibo_path)) setTextoConta(d.recibo_texto);
    else if (d.recibo_path && urlRecibo && d.recibo_path === impressao(urlRecibo))
      setTextoConta(d.recibo_texto);
    else setTextoConta(null);
  }, [d?.recibo_texto, d?.recibo_path, urlRecibo]);
  useEffect(() => {
    const f = () => setOnline(navigator.onLine);
    f();
    window.addEventListener("online", f);
    window.addEventListener("offline", f);
    return () => {
      window.removeEventListener("online", f);
      window.removeEventListener("offline", f);
    };
  }, []);
  const key = expensesQuery(id).queryKey;

  type EstadoRecibo = { recibo_path: string | null; comprovante_url: string | null };
  async function aplicarRecibo(v: EstadoRecibo) {
    if (!d) return;
    qc.setQueryData<Expense[]>(key, (l) =>
      (l ?? []).map((e) =>
        e.id === d.id
          ? { ...e, ...v, tem_comprovante: !!v.comprovante_url, recibo_texto: null }
          : e,
      ),
    );
    await mutar({
      tipo: "update",
      tabela: "expense",
      id: d.id,
      valores: { ...v, recibo_texto: null },
    });
  }

  /** Troca ou tira o recibo. Com internet vai para o storage; sem internet fica em data URL (formato antigo). */
  async function trocarRecibo(novo: Blob | null) {
    if (!d) return;
    const antes: EstadoRecibo = {
      recibo_path: ehReciboStorage(d.recibo_path) ? d.recibo_path : null,
      comprovante_url: ehReciboStorage(d.recibo_path) ? null : (urlRecibo ?? null),
    };
    let v: EstadoRecibo = { recibo_path: null, comprovante_url: null };
    if (novo) {
      const caminho = await subirRecibo(id, d.id, novo);
      if (caminho) v = { recibo_path: caminho, comprovante_url: null };
      else {
        const dataUrl = await new Promise<string>((ok) => {
          const fr = new FileReader();
          fr.onload = () => ok(String(fr.result));
          fr.readAsDataURL(novo);
        });
        v = { recibo_path: null, comprovante_url: dataUrl };
      }
    }
    await aplicarRecibo(v);
    toast(novo ? "Recibo trocado" : "Recibo tirado", {
      duration: 10_000,
      action: { label: "Desfazer", onClick: () => void aplicarRecibo(antes) },
    });
  }

  /** Lê a foto do recibo e vira texto organizado, fácil de ler em tela pequena. Guarda no aparelho para ler offline. */
  async function lerAConta() {
    if (!d || !urlRecibo || lendoConta) return;
    if (textoConta) {
      setMostrarTexto(true);
      return;
    }
    if (!navigator.onLine) {
      toast("Sem internet · a leitura da conta precisa de conexão.");
      return;
    }
    setLendoConta(true);
    try {
      const blob = await (await fetch(urlRecibo)).blob();
      const melhor = await comprimir(
        new File([blob], "recibo.jpg", { type: blob.type || "image/jpeg" }),
        1600,
        0.8,
      ).catch(() => blob);
      const imagem = await new Promise<string>((ok) => {
        const fr = new FileReader();
        fr.onload = () => ok(String(fr.result));
        fr.readAsDataURL(melhor);
      });
      const r = await lerConta({ data: { imagem } });
      if (r.ok) {
        setTextoConta(r.texto);
        setMostrarTexto(true);
        // No storage o caminho já identifica a foto; no formato antigo guarda a impressão.
        const rp = ehReciboStorage(d.recibo_path) ? d.recibo_path : impressao(urlRecibo);
        qc.setQueryData<Expense[]>(key, (l) =>
          (l ?? []).map((e) =>
            e.id === d.id ? { ...e, recibo_texto: r.texto, recibo_path: rp } : e,
          ),
        );
        await mutar({
          tipo: "update",
          tabela: "expense",
          id: d.id,
          valores: { recibo_texto: r.texto, recibo_path: rp },
        }).catch(() => null);
      } else {
        toast(
          r.erro === "config"
            ? "Leitura indisponível agora · tente mais tarde."
            : "Não conseguimos ler a conta. Veja se a foto está nítida e tente de novo.",
        );
      }
    } catch {
      toast("Não conseguimos ler a conta. Veja se a foto está nítida e tente de novo.");
    } finally {
      setLendoConta(false);
    }
  }

  /** Taxa provisória → taxa histórica do dia do gasto. Só com o toque do organizador; vai para o log pelo salvar_despesa. */
  async function atualizarTaxa() {
    if (!d) return;
    setAtualizando(true);
    try {
      const c = await buscarCotacaoDetalhe(d.moeda_original, trip.moeda_base, d.data);
      if (!c) {
        toast.error("Não achamos a cotação agora.");
        return;
      }
      const totalC = Math.round(Number(d.valor_original) * c.taxa * 100);
      const pags = d.pagadores.map((p) => ({
        person_id: p.person_id,
        valor_original: Number(p.valor_original ?? 0),
        c: Math.round(Number(p.valor_original ?? 0) * c.taxa * 100),
      }));
      if (pags.length) pags[pags.length - 1]!.c += totalC - pags.reduce((a, p) => a + p.c, 0);
      const { partes } = dividir(
        totalC,
        d.partes.map((p) => ({ id: p.person_id, peso: Math.max(1, centavos(p.valor_moeda_base)) })),
        "cotas",
      );
      const { pagadores: _p, partes: _s, ...resto } = d;
      const nd = {
        ...resto,
        taxa_cambio: c.taxa,
        valor_moeda_base: totalC / 100,
        taxa_fonte: c.fonte,
        taxa_data: c.data,
        taxa_provisoria: false,
      };
      const pagadoresJ = pags.map((p) => ({
        person_id: p.person_id,
        valor_original: p.valor_original,
        valor_moeda_base: p.c / 100,
      }));
      const partesJ = d.pessoal
        ? []
        : d.partes.map((p) => ({
            person_id: p.person_id,
            peso:
              d.divisao === "valor" ? (partes.get(p.person_id) ?? 0) / 100 : Number(p.peso ?? 1),
            valor_moeda_base: (partes.get(p.person_id) ?? 0) / 100,
          }));
      await mutar({
        tipo: "rpc",
        funcao: "salvar_despesa",
        args: { _d: nd, _pagadores: pagadoresJ, _partes: partesJ },
      });
      await qc.invalidateQueries({ queryKey: key });
      toast.success(`Taxa atualizada · ${c.fonte} · ${dataBRCurta(c.data)}`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setAtualizando(false);
    }
  }
  const voltar = (
    <Link
      to="/trip/$id/despesas"
      params={{ id }}
      aria-label="Voltar"
      className="tap flex flex-col items-center justify-center rounded-xl text-foreground"
    >
      <ChevronLeft size={28} strokeWidth={2.2} />
      <span className="text-xs font-semibold">Voltar</span>
    </Link>
  );
  if (!d)
    return (
      <div className="p-4">
        {voltar}
        <p className="p-4 text-lg">Despesa não encontrada.</p>
      </div>
    );
  const org = uid === trip.owner_id;
  const moeda = trip.moeda_base;
  const c = categoria(d.categoria);
  const Icone = c.Icone;
  const dono = membros.find((m) => m.papel === "owner");

  return (
    <div className="min-h-screen bg-background pb-16">
      <header className="flex items-center gap-2 px-3 py-2">
        {voltar}
        <h1 className="flex-1 truncate text-2xl">{d.descricao}</h1>
      </header>
      <main className="space-y-4 px-4">
        {!org && uid !== undefined && (
          <p className="inline-flex items-center gap-2 rounded-full bg-muted px-3 py-1.5 text-sm font-bold">
            <Eye size={18} strokeWidth={2.2} /> Só leitura
          </p>
        )}

        <section
          className={`rounded-3xl p-5 ${d.pessoal ? "border-2 border-pessoal-border bg-pessoal" : "bg-navy text-primary-foreground"}`}
        >
          <p
            className={`flex items-center gap-2 text-base font-bold ${d.pessoal ? "text-pessoal-foreground" : "opacity-90"}`}
          >
            {d.pessoal ? (
              <User size={24} strokeWidth={2.2} />
            ) : (
              <Icone size={24} strokeWidth={2.2} />
            )}{" "}
            {d.pessoal ? `PESSOAL · ${nomeCurto(membros, d.pessoal_de)}` : c.rotulo} ·{" "}
            {dataBRCurta(d.data)}
          </p>
          <p
            className={`num mt-2 text-[42px] leading-none ${d.pessoal ? "text-pessoal-foreground" : ""}`}
          >
            {fmtMoney(Number(d.valor_moeda_base), moeda)}
          </p>
          {d.moeda_original !== moeda && (
            <p className="mt-2 text-base opacity-90">
              {fmtMoney(Number(d.valor_original), d.moeda_original)} · taxa{" "}
              {String(d.taxa_cambio).replace(".", ",")}
              {d.taxa_fonte ? ` · ${d.taxa_fonte}` : ""}
              {d.taxa_data ? ` · ${dataBRCurta(d.taxa_data)}` : ""}
              {d.taxa_provisoria ? " · provisória" : ""}
            </p>
          )}
          {org && d.taxa_provisoria && online && (
            <button
              disabled={atualizando}
              onClick={() => void atualizarTaxa()}
              className="tap mt-3 flex w-full items-center justify-center gap-2 rounded-xl bg-primary-foreground text-base font-bold text-navy disabled:opacity-60"
            >
              <RefreshCw
                size={22}
                strokeWidth={2.2}
                className={atualizando ? "animate-spin" : ""}
              />{" "}
              Taxa provisória · Atualizar
            </button>
          )}
          {d.pessoal && (
            <p className="mt-2 text-base text-foreground">Não entra na divisão nem no saldo</p>
          )}
        </section>

        <section className="rounded-2xl border border-border bg-card p-4">
          <h2 className="text-lg font-bold">Quem pagou</h2>
          <ul className="mt-2 space-y-2">
            {d.pagadores.map((p) => (
              <li key={p.id} className="flex items-center gap-3">
                <AvatarPessoa nome={nomeCompleto(membros, p.person_id)} foto={null} tamanho={44} />
                <span className="flex-1 text-lg">{nomeCurto(membros, p.person_id)}</span>
                <span className="num text-lg">{fmtMoney(Number(p.valor_moeda_base), moeda)}</span>
              </li>
            ))}
          </ul>
          {euId && uid === trip.owner_id && d.pagadores.some((p) => p.person_id === euId) && (
            <SeletorCartao
              valor={cartaoDasDespesas?.[eid] ?? null}
              onEscolher={(c) => void escolherCartao(c)}
            />
          )}
        </section>

        {!d.pessoal && (
          <section className="rounded-2xl border border-border bg-card p-4">
            <h2 className="text-lg font-bold">
              Parte de cada um ·{" "}
              {d.divisao === "valor"
                ? "por valor"
                : d.divisao === "pct"
                  ? "por %"
                  : d.divisao === "cotas"
                    ? "por cotas"
                    : "igual"}
            </h2>
            <ul className="mt-2 space-y-2">
              {d.partes.map((p) => (
                <li key={p.id} className="flex items-center gap-3">
                  <AvatarPessoa
                    nome={nomeCompleto(membros, p.person_id)}
                    foto={null}
                    tamanho={44}
                  />
                  <span className="flex-1 text-lg">{nomeCurto(membros, p.person_id)}</span>
                  <span className="num text-lg">{fmtMoney(Number(p.valor_moeda_base), moeda)}</span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {urlRecibo && (
          <button
            onClick={() => setTelaCheia(true)}
            aria-label="Ver recibo em tela cheia"
            className="block w-full overflow-hidden rounded-2xl border border-border bg-card"
          >
            <img src={urlRecibo} alt="Recibo" className="max-h-80 w-full object-contain" />
          </button>
        )}
        {urlRecibo && (
          <div>
            <button
              onClick={() => (mostrarTexto ? setMostrarTexto(false) : void lerAConta())}
              disabled={lendoConta}
              aria-expanded={mostrarTexto}
              className="tap flex min-h-14 w-full items-center justify-center gap-2 rounded-2xl border-2 border-border bg-card text-base font-bold text-desp"
            >
              {lendoConta ? (
                <Loader2 size={24} strokeWidth={2.2} className="animate-spin" aria-hidden />
              ) : (
                <FileText size={24} strokeWidth={2.2} aria-hidden />
              )}
              {lendoConta
                ? "Lendo a conta…"
                : mostrarTexto
                  ? "Esconder a conta em texto"
                  : textoConta
                    ? "Ver a conta em texto"
                    : "Ler a conta da foto"}
            </button>
            {mostrarTexto && textoConta && (
              <div className="mt-2 whitespace-pre-wrap rounded-2xl border-2 border-desp-border bg-desp-soft p-4 text-base leading-relaxed text-foreground">
                {textoConta}
              </div>
            )}
          </div>
        )}
        {org && (
          <div className={`grid gap-3 ${comRecibo ? "grid-cols-2" : "grid-cols-1"}`}>
            <label className="tap flex cursor-pointer items-center justify-center gap-2 rounded-2xl border-2 border-border bg-card text-base font-bold">
              <Camera size={24} strokeWidth={2.2} />{" "}
              {comRecibo ? "Trocar recibo" : "Foto do recibo"}
              <input
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  e.target.value = "";
                  void (async () => {
                    // Reduz a foto (máx. 1600 px, JPEG 0,8) antes de guardar, como na nova despesa.
                    const menor = await comprimir(f, 1600, 0.8).catch(() => f as Blob);
                    await trocarRecibo(menor);
                  })();
                }}
              />
            </label>
            {comRecibo && (
              <button
                onClick={() => void trocarRecibo(null)}
                className="tap flex items-center justify-center gap-2 rounded-2xl border-2 border-border bg-card text-base font-bold text-danger"
              >
                <X size={24} strokeWidth={2.2} /> Tirar recibo
              </button>
            )}
          </div>
        )}
        {telaCheia && urlRecibo && (
          <div
            role="dialog"
            aria-label="Recibo"
            className="fixed inset-0 z-50 flex flex-col bg-navy"
          >
            <button
              onClick={() => setTelaCheia(false)}
              className="tap m-3 flex items-center justify-center gap-2 self-end rounded-xl bg-primary-foreground px-4 text-lg font-bold text-navy"
            >
              <X size={26} strokeWidth={2.2} /> Fechar
            </button>
            <img src={urlRecibo} alt="Recibo" className="min-h-0 flex-1 object-contain p-2" />
          </div>
        )}

        <p className="text-sm text-muted-foreground">
          Adicionado por {dono ? nomeCurto(membros, dono.person_id) : "organizador"}
          {d.created_at ? ` · ${dataBRCurta(d.created_at.slice(0, 10))}` : ""}
          {d.editado_em ? ` · editado em ${dataBRCurta(d.editado_em.slice(0, 10))}` : ""}
        </p>

        {org && (
          <div className="grid grid-cols-2 gap-3">
            <Link
              to="/trip/$id/despesas/nova"
              params={{ id }}
              search={{
                editar: d.id,
                itemTipo: "",
                itemId: "",
                descricao: "",
                valor: "",
                moeda: "",
                data: "",
                categoria: "",
                pessoas: "",
                origemNome: "",
              }}
              className="tap flex items-center justify-center gap-2 rounded-2xl border-2 border-border bg-card text-lg font-bold"
            >
              <Pencil size={24} strokeWidth={2.2} /> Editar
            </Link>
            <button
              onClick={async () => {
                await apagarDespesa(qc, id, d.id);
                navigate({ to: "/trip/$id/despesas", params: { id } });
              }}
              className="tap flex items-center justify-center gap-2 rounded-2xl border-2 border-border bg-card text-lg font-bold text-danger"
            >
              <Trash2 size={24} strokeWidth={2.2} /> Apagar
            </button>
          </div>
        )}
      </main>
    </div>
  );
}

/** Impressão curta da foto do recibo (muda quando a foto muda). */
