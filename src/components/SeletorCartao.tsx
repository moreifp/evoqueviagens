import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, CreditCard, GripVertical, Plus, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { cartoesQuery, rotuloCartao, type Cartao } from "@/lib/cartoes";
import { mutar } from "@/lib/outbox";
import { novoId } from "@/lib/itens";

/**
 * Botão "Cartão" (com qual cartão eu paguei). Abre uma folha com os meus cartões:
 * tocar escolhe, a lixeira apaga, "Novo cartão" acrescenta (nome/tipo + 4 últimos dígitos)
 * e a alça à esquerda arrasta para mudar a ordem (os da viagem primeiro).
 */
const emOrdem = (a: Cartao, b: Cartao) =>
  (a.ordem ?? Number.MAX_SAFE_INTEGER) - (b.ordem ?? Number.MAX_SAFE_INTEGER) ||
  a.nome.localeCompare(b.nome);

export function SeletorCartao({
  valor,
  onEscolher,
}: {
  valor: string | null;
  onEscolher: (cardId: string | null) => void;
}) {
  const qc = useQueryClient();
  const { data: cartoes = [] } = useQuery(cartoesQuery());
  const [aberto, setAberto] = useState(false);
  const [novo, setNovo] = useState<{ nome: string; final: string } | null>(null);
  const [apagar, setApagar] = useState<string | null>(null);
  const escolhido = cartoes.find((c) => c.id === valor);
  const linhas = useRef(new Map<string, HTMLLIElement>());

  function trocarLista(f: (l: Cartao[]) => Cartao[]) {
    qc.setQueryData<Cartao[]>(cartoesQuery().queryKey, (l) => f(l ?? []));
  }

  async function acrescentar() {
    if (!novo) return;
    const nome = novo.nome.trim();
    const final = novo.final.replace(/\D/g, "");
    if (!nome || (final && final.length !== 4)) return;
    const ordens = cartoes.map((x) => x.ordem).filter((o): o is number => o != null);
    const c: Cartao = {
      id: novoId(),
      nome,
      final: final || null,
      ordem: ordens.length ? Math.max(...ordens) + 1 : null,
    };
    trocarLista((l) => [...l, c].sort(emOrdem));
    setNovo(null);
    onEscolher(c.id);
    setAberto(false);
    try {
      await mutar({
        tipo: "insert",
        tabela: "payment_card",
        valores: { id: c.id, nome: c.nome, final: c.final },
      });
    } catch {
      toast("Não conseguimos guardar o cartão.");
      trocarLista((l) => l.filter((x) => x.id !== c.id));
    }
  }

  // Arrastar pela alça: só a linha arrastada se mexe (segue o dedo) e as outras abrem espaço.
  // A lista não é reordenada durante o gesto (no iPhone isso soltava o dedo e marcava as de cima);
  // a nova ordem é aplicada e gravada ao soltar.
  const [drag, setDrag] = useState<{
    id: string;
    de: number;
    para: number;
    dy: number;
    passo: number;
  } | null>(null);
  const gesto = useRef<{ y0: number; centros: number[]; de: number; passo: number } | null>(null);
  const dragRef = useRef(drag);
  dragRef.current = drag;
  const cartoesRef = useRef(cartoes);
  cartoesRef.current = cartoes;

  function comecar(e: React.PointerEvent, c: Cartao, i: number) {
    e.preventDefault();
    setApagar(null);
    const rects = cartoes.map((x) => linhas.current.get(x.id)?.getBoundingClientRect());
    const r = rects[i];
    if (!r) return;
    const passo = r.height + 8; // altura da linha + espaço entre linhas (space-y-2)
    gesto.current = {
      y0: e.clientY,
      centros: rects.map((x) => (x ? x.top + x.height / 2 : 0)),
      de: i,
      passo,
    };
    setDrag({ id: c.id, de: i, para: i, dy: 0, passo });
  }

  useEffect(() => {
    if (!drag) return;
    const mover = (e: PointerEvent) => {
      const g = gesto.current;
      if (!g) return;
      e.preventDefault();
      const dy = e.clientY - g.y0;
      const centro = g.centros[g.de]! + dy;
      let para = 0;
      g.centros.forEach((c, j) => {
        if (j !== g.de && c < centro) para++;
      });
      setDrag((d) => (d ? { ...d, dy, para } : d));
    };
    const soltar = () => {
      gesto.current = null;
      const d = dragRef.current;
      setDrag(null);
      if (d && d.para !== d.de) void gravarOrdem(d.de, d.para);
    };
    window.addEventListener("pointermove", mover, { passive: false });
    window.addEventListener("pointerup", soltar);
    window.addEventListener("pointercancel", soltar);
    return () => {
      window.removeEventListener("pointermove", mover);
      window.removeEventListener("pointerup", soltar);
      window.removeEventListener("pointercancel", soltar);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drag?.id]);

  async function gravarOrdem(de: number, para: number) {
    const lista = [...cartoesRef.current];
    const [item] = lista.splice(de, 1);
    lista.splice(para, 0, item!);
    const mudados = lista.map((c, i) => ({ c, i })).filter(({ c, i }) => c.ordem !== i);
    trocarLista(() => lista.map((c, i) => ({ ...c, ordem: i })));
    try {
      for (const { c, i } of mudados)
        await mutar({ tipo: "update", tabela: "payment_card", id: c.id, valores: { ordem: i } });
    } catch {
      toast("Não conseguimos guardar a ordem.");
      void qc.invalidateQueries({ queryKey: cartoesQuery().queryKey });
    }
  }

  /** Deslocamento de cada linha durante o arrasto. */
  function deslocamento(i: number) {
    if (!drag) return 0;
    if (i === drag.de) return drag.dy;
    if (drag.de < drag.para && i > drag.de && i <= drag.para) return -drag.passo;
    if (drag.para < drag.de && i >= drag.para && i < drag.de) return drag.passo;
    return 0;
  }

  async function remover(c: Cartao) {
    setApagar(null);
    trocarLista((l) => l.filter((x) => x.id !== c.id));
    if (valor === c.id) onEscolher(null);
    try {
      await mutar({
        tipo: "update",
        tabela: "payment_card",
        id: c.id,
        valores: { deleted_at: new Date().toISOString() },
      });
    } catch {
      toast("Não conseguimos apagar o cartão.");
      void qc.invalidateQueries({ queryKey: cartoesQuery().queryKey });
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setAberto(true)}
        className="tap mt-2 flex min-h-14 w-full items-center gap-3 rounded-2xl border-2 border-border bg-card px-3 text-left"
      >
        <CreditCard size={30} strokeWidth={2.2} className="shrink-0 text-navy" />
        <span className="text-lg font-bold">Cartão</span>
        <span
          className={`flex-1 truncate text-right text-lg ${escolhido ? "font-bold" : "text-muted-foreground"}`}
        >
          {escolhido ? rotuloCartao(escolhido) : "Escolher"}
        </span>
      </button>

      {aberto && (
        <div
          className="fixed inset-0 z-50 flex flex-col justify-end bg-black/40"
          onClick={() => {
            setAberto(false);
            setNovo(null);
            setApagar(null);
          }}
        >
          <div
            className="max-h-[85vh] overflow-y-auto rounded-t-3xl bg-background p-4"
            style={{ paddingBottom: "max(1rem, env(safe-area-inset-bottom))" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center gap-3">
              <CreditCard size={30} strokeWidth={2.2} className="text-navy" />
              <h2 className="flex-1 text-xl font-bold">Cartão</h2>
              <button
                type="button"
                onClick={() => setAberto(false)}
                aria-label="Fechar"
                className="tap flex h-12 w-12 items-center justify-center rounded-full bg-muted"
              >
                <X size={26} strokeWidth={2.2} />
              </button>
            </div>

            <ul
              className={`space-y-2 select-none ${drag ? "[&_button]:pointer-events-none" : ""}`}
              style={{ WebkitUserSelect: "none", WebkitTouchCallout: "none" }}
            >
              {cartoes.map((c, i) => {
                const on = c.id === valor;
                return (
                  <li
                    key={c.id}
                    ref={(el) => {
                      if (el) linhas.current.set(c.id, el);
                      else linhas.current.delete(c.id);
                    }}
                    className={`relative flex items-center gap-2 rounded-2xl bg-background ${drag?.id === c.id ? "z-10 shadow-lg ring-4 ring-teal" : "transition-transform duration-150"}`}
                    style={{ transform: `translateY(${deslocamento(i)}px)` }}
                  >
                    <span
                      role="button"
                      aria-label={`Arrastar ${rotuloCartao(c)}`}
                      onPointerDown={(e) => comecar(e, c, i)}
                      style={{ touchAction: "none" }}
                      className="flex h-14 w-10 shrink-0 cursor-grab items-center justify-center text-muted-foreground active:cursor-grabbing"
                    >
                      <GripVertical size={28} strokeWidth={2.2} />
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        onEscolher(on ? null : c.id);
                        setAberto(false);
                      }}
                      aria-pressed={on}
                      className={`tap flex min-h-14 flex-1 items-center gap-3 rounded-2xl border-2 px-3 text-left text-lg ${on ? "border-navy bg-navy font-bold text-primary-foreground" : "border-border bg-card"}`}
                    >
                      <CreditCard size={24} strokeWidth={2.2} className="shrink-0" />
                      <span className="flex-1 truncate">{rotuloCartao(c)}</span>
                      {on && <Check size={26} strokeWidth={2.6} />}
                    </button>
                    {apagar === c.id ? (
                      <button
                        type="button"
                        onClick={() => void remover(c)}
                        className="tap h-14 rounded-2xl bg-danger px-3 text-base font-bold text-white"
                      >
                        Apagar
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setApagar(c.id)}
                        aria-label={`Apagar ${rotuloCartao(c)}`}
                        className="tap flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border-2 border-border text-danger"
                      >
                        <Trash2 size={24} strokeWidth={2.2} />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>

            {novo ? (
              <div className="mt-3 space-y-2">
                <input
                  autoFocus
                  value={novo.nome}
                  onChange={(e) => setNovo({ ...novo, nome: e.target.value })}
                  placeholder="Tipo, ex.: Visa Itaú"
                  aria-label="Tipo do cartão"
                  maxLength={60}
                  className="h-14 w-full rounded-2xl border-2 border-input bg-background px-3 text-lg"
                />
                <div className="flex gap-2">
                  <input
                    value={novo.final}
                    onChange={(e) =>
                      setNovo({ ...novo, final: e.target.value.replace(/\D/g, "").slice(0, 4) })
                    }
                    onKeyDown={(e) => e.key === "Enter" && void acrescentar()}
                    inputMode="numeric"
                    placeholder="4 últimos"
                    aria-label="4 últimos dígitos"
                    className="h-14 w-36 rounded-2xl border-2 border-input bg-background px-3 text-center text-lg tracking-widest"
                  />
                  <button
                    type="button"
                    disabled={
                      !novo.nome.trim() || (novo.final.length > 0 && novo.final.length !== 4)
                    }
                    onClick={() => void acrescentar()}
                    className="tap flex flex-1 items-center justify-center gap-1 rounded-2xl bg-navy text-lg font-bold text-primary-foreground disabled:opacity-40"
                  >
                    <Check size={24} strokeWidth={2.2} /> Pôr
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setNovo({ nome: "", final: "" })}
                className="tap mt-3 flex min-h-14 w-full items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-border text-lg font-bold"
              >
                <Plus size={26} strokeWidth={2.2} /> Novo cartão
              </button>
            )}
          </div>
        </div>
      )}
    </>
  );
}
