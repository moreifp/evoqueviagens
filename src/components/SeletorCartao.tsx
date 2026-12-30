import { useRef, useState } from "react";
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
  const [arrastando, setArrastando] = useState<string | null>(null);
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

  // Arrastar pela alça: a linha segue o dedo; ao soltar, grava a nova ordem.
  function moverPara(clientY: number) {
    if (!arrastando) return;
    const ids = cartoes.map((c) => c.id);
    let alvo = ids.length - 1;
    for (let i = 0; i < ids.length; i++) {
      const r = linhas.current.get(ids[i]!)?.getBoundingClientRect();
      if (r && clientY < r.top + r.height / 2) {
        alvo = i;
        break;
      }
    }
    const de = ids.indexOf(arrastando);
    if (de < 0 || de === alvo) return;
    trocarLista((l) => {
      const n = [...l];
      const [item] = n.splice(de, 1);
      n.splice(alvo, 0, item!);
      return n;
    });
  }
  async function soltar() {
    if (!arrastando) return;
    setArrastando(null);
    const mudados = cartoes.map((c, i) => ({ c, i })).filter(({ c, i }) => c.ordem !== i);
    if (!mudados.length) return;
    trocarLista((l) => l.map((c, i) => ({ ...c, ordem: i })));
    try {
      for (const { c, i } of mudados)
        await mutar({ tipo: "update", tabela: "payment_card", id: c.id, valores: { ordem: i } });
    } catch {
      toast("Não conseguimos guardar a ordem.");
      void qc.invalidateQueries({ queryKey: cartoesQuery().queryKey });
    }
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

            <ul className="space-y-2">
              {cartoes.map((c) => {
                const on = c.id === valor;
                return (
                  <li
                    key={c.id}
                    ref={(el) => {
                      if (el) linhas.current.set(c.id, el);
                      else linhas.current.delete(c.id);
                    }}
                    className={`flex items-center gap-2 rounded-2xl ${arrastando === c.id ? "relative z-10 shadow-lg ring-4 ring-teal" : ""}`}
                  >
                    <button
                      type="button"
                      aria-label={`Arrastar ${rotuloCartao(c)}`}
                      onPointerDown={(e) => {
                        e.preventDefault();
                        e.currentTarget.setPointerCapture(e.pointerId);
                        setApagar(null);
                        setArrastando(c.id);
                      }}
                      onPointerMove={(e) => arrastando === c.id && moverPara(e.clientY)}
                      onPointerUp={() => void soltar()}
                      onPointerCancel={() => void soltar()}
                      style={{ touchAction: "none" }}
                      className="flex h-14 w-10 shrink-0 cursor-grab items-center justify-center text-muted-foreground active:cursor-grabbing"
                    >
                      <GripVertical size={28} strokeWidth={2.2} />
                    </button>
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
