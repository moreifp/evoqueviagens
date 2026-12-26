import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { Check, Mail, Plus, Trash2 } from "lucide-react";
import { Link } from "@tanstack/react-router";
import { ColarEmailAgencia } from "@/components/ColarEmailAgencia";
import { anexarPrivado, type Original } from "@/lib/emailAgencia";
import {
  BAGAGEM_VAZIA,
  mesmaBagagem,
  pegarBagagem,
  temBagagem,
  textoBagagem,
  type Bagagem,
} from "@/lib/bagagem";
import type { Trecho } from "@/lib/reserva-ai.functions";
import {
  membersQuery,
  roteiroQuery,
  ticketsQuery,
  type ItemRoteiro,
  type Passageiro,
  type Ticket,
} from "@/lib/data";
import { fusoLocal } from "@/lib/format";
import { localParaUtc, utcParaLocal } from "@/lib/fuso";
import { aviso, montarOpsVoo, enviar, naTela, noRoteiro, novoId } from "@/lib/itens";
import { achadosDoCache, avisarNovoAchado } from "@/lib/auditoria";
import { Campo, inputCls } from "@/components/Form";
import { CampoAeroporto } from "@/components/CampoAeroporto";
import { TrocarFuso } from "@/components/TrocarFuso";
import type { Op } from "@/lib/outbox";
import { baixa, lerEdicao } from "@/lib/caixaClaude";
import { PreencherArquivo, casarPessoa } from "@/components/PreencherArquivo";
import type { Leitura } from "@/lib/reserva-ai.functions";
import { anexarImportado, dataLocal } from "@/lib/importAnexo";
import { carregarAeroportos, porIata } from "@/lib/aeroportos";
import { chaveVoo, mesmoVoo } from "@/lib/voo";

type Pax = {
  id: string;
  person_id: string;
  nome_no_bilhete: string;
  assento: string;
  eticket: string;
  localizador?: string;
  classe?: string;
  bag?: Bagagem | null;
};
/** Dados pessoais lidos de uma foto/PDF/e-mail, para o "mesmo voo do organizador". */
export type PessoalLido = {
  nome_no_bilhete?: string;
  assento?: string;
  eticket?: string;
  localizador?: string;
};

export function FormBilhete({
  tripId,
  inicial,
  copiarDe,
  para,
  onMesmoVoo,
}: {
  tripId: string;
  inicial?: Ticket;
  copiarDe?: Ticket;
  para?: string;
  onMesmoVoo?: (ticketId: string, lido: PessoalLido) => void;
}) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: membros } = useSuspenseQuery(membersQuery(tripId));
  const ativos = membros.filter((m) => m.status !== "recusado" && m.status !== "saiu");
  const [f, setF] = useState(() => ({
    tipo: inicial?.tipo ?? "voo",
    companhia: inicial?.companhia ?? "",
    numero: inicial?.numero ?? "",
    localizador: inicial?.localizador ?? "",
    grupo_reserva: inicial?.grupo_reserva ?? copiarDe?.grupo_reserva ?? "",
    origem_iata: inicial?.origem_iata ?? "",
    destino_iata: inicial?.destino_iata ?? "",
    terminal_partida: inicial?.terminal_partida ?? "",
    origem_cidade: inicial?.origem_cidade ?? "",
    destino_cidade: inicial?.destino_cidade ?? "",
    partida_tz: inicial?.partida_tz ?? fusoLocal(),
    chegada_tz: inicial?.chegada_tz ?? fusoLocal(),
    partida: inicial ? utcParaLocal(inicial.partida_utc, inicial.partida_tz) : "",
    chegada: inicial ? utcParaLocal(inicial.chegada_utc, inicial.chegada_tz) : "",
  }));
  const { data: todosBilhetes } = useSuspenseQuery(ticketsQuery(tripId));
  const [pax, setPax] = useState<Pax[]>(() =>
    !inicial && !copiarDe && para
      ? [
          {
            id: novoId(),
            person_id: para,
            nome_no_bilhete: "",
            assento: "",
            eticket: "",
            localizador: "",
            classe: "",
          },
        ]
      : (inicial?.passageiros ?? copiarDe?.passageiros ?? []).map((p) => ({
          id: inicial ? p.id : novoId(),
          person_id: p.person_id,
          nome_no_bilhete: p.nome_no_bilhete ?? "",
          assento: p.assento ?? "",
          eticket: p.eticket ?? "",
          localizador: p.localizador ?? "",
          classe: p.classe ?? "",
          bag: null as Bagagem | null,
        })),
  );
  const [bag, setBag] = useState<Bagagem>(() => {
    const base = pegarBagagem(inicial ?? copiarDe);
    if (temBagagem(base)) return base;
    const p0 = (inicial ?? copiarDe)?.passageiros?.[0];
    return p0 ? pegarBagagem(p0) : BAGAGEM_VAZIA;
  });
  // Modo da bagagem: "todos" (uma regra para o voo inteiro) ou "individual" (cada passageiro tem a sua, ex.: executiva × econômica).
  const [modoBag, setModoBag] = useState<"todos" | "individual">(() => {
    const src = (inicial ?? copiarDe)?.passageiros ?? [];
    const base = pegarBagagem(inicial ?? copiarDe);
    return src.some((q) => {
      const b = pegarBagagem(q);
      return temBagagem(b) && !mesmaBagagem(b, base);
    })
      ? "individual"
      : "todos";
  });
  // Passageiros com bagagem diferente do padrão do bilhete ficam com ajuste próprio.
  useEffect(() => {
    const src = inicial?.passageiros ?? copiarDe?.passageiros ?? [];
    setPax((l) =>
      l.map((x) => {
        const o = src.find((q) => q.person_id === x.person_id);
        const b = o ? pegarBagagem(o) : null;
        return b && temBagagem(b) && !mesmaBagagem(b, bag) ? { ...x, bag: b } : x;
      }),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [original, setOriginal] = useState<Original | null>(null);
  const [proposta, setProposta] = useState<{ mudancas: string[]; aplicar: () => void } | null>(
    null,
  );
  const [salvando, setSalvando] = useState(false);
  const [claude, setClaude] = useState<{ inboxId: string; id: string } | null>(null);
  useEffect(() => {
    if (inicial) return;
    const ed = lerEdicao(tripId, "voo");
    if (ed) {
      const p = ed.payload as unknown as { id: string; valores: Ticket; passageiros: Passageiro[] };
      const v = p.valores;
      setClaude({ inboxId: ed.inboxId, id: p.id });
      setF({
        tipo: v.tipo,
        companhia: v.companhia ?? "",
        numero: v.numero ?? "",
        localizador: v.localizador ?? "",
        grupo_reserva: v.grupo_reserva ?? "",
        origem_iata: v.origem_iata ?? "",
        destino_iata: v.destino_iata ?? "",
        terminal_partida: v.terminal_partida ?? "",
        origem_cidade: v.origem_cidade ?? "",
        destino_cidade: v.destino_cidade ?? "",
        partida_tz: v.partida_tz,
        chegada_tz: v.chegada_tz,
        partida: utcParaLocal(v.partida_utc, v.partida_tz),
        chegada: utcParaLocal(v.chegada_utc, v.chegada_tz),
      });
      setPax(
        p.passageiros.map((x) => ({
          id: x.id,
          person_id: x.person_id,
          nome_no_bilhete: x.nome_no_bilhete ?? "",
          assento: x.assento ?? "",
          eticket: x.eticket ?? "",
        })),
      );
      return;
    }
    const raw = sessionStorage.getItem(`evoque-import-${tripId}`);
    if (!raw) return;
    sessionStorage.removeItem(`evoque-import-${tripId}`);
    aplicar(JSON.parse(raw) as Leitura);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inicial, tripId]);
  function aplicar(x: Leitura) {
    const origem = (x.origem_iata ?? "").toUpperCase().slice(0, 3);
    const destino = (x.destino_iata ?? "").toUpperCase().slice(0, 3);
    setF((v) => ({
      ...v,
      tipo: x.tipo === "trem" || x.tipo === "onibus" ? x.tipo : "voo",
      companhia: x.companhia ?? "",
      numero: x.numero ?? "",
      localizador: x.localizador ?? "",
      origem_iata: origem,
      destino_iata: destino,
      terminal_partida: x.terminal_partida ?? "",
      origem_cidade: x.origem_cidade ?? "",
      destino_cidade: x.destino_cidade ?? "",
      partida: dataLocal(x.inicio),
      chegada: dataLocal(x.fim),
    }));
    // Fuso vem do aeroporto: sem isso a hora lida seria gravada no fuso do aparelho.
    void carregarAeroportos()
      .then((lista) => {
        const o = origem ? porIata(lista, origem) : undefined;
        const d = destino ? porIata(lista, destino) : undefined;
        setF((v) => ({
          ...v,
          partida_tz: o?.tz ?? v.partida_tz,
          chegada_tz: d?.tz ?? v.chegada_tz,
          origem_cidade: v.origem_cidade || o?.cidade || "",
          destino_cidade: v.destino_cidade || d?.cidade || "",
        }));
      })
      .catch(() => undefined);
    const lidos = (x.passageiros ?? []).length
      ? x.passageiros
      : (x.pessoas ?? []).map((nome) => ({ nome, assento: null, eticket: null }));
    // Aberto pela aba de uma pessoa com um só passageiro no bilhete: é dela, sem adivinhar pelo nome.
    const novos = lidos.flatMap((p) => {
      const pid = para && lidos.length === 1 ? para : casarPessoa(p.nome, membros);
      return pid
        ? [
            {
              id: novoId(),
              person_id: pid,
              nome_no_bilhete: p.nome.toUpperCase(),
              assento: p.assento ?? "",
              eticket: p.eticket ?? "",
              localizador: x.localizador ?? "",
              classe: "",
            },
          ]
        : [];
    });
    if (novos.length)
      setPax(novos.filter((p, i) => novos.findIndex((q) => q.person_id === p.person_id) === i));
    if (x.bagagem && temBagagem(x.bagagem)) setBag(pegarBagagem(x.bagagem));
    // Mesmo nº de voo e mesma data de um trecho do organizador → vira "mesmo voo" sozinho.
    if (para && onMesmoVoo && x.numero && x.inicio) {
      const dono = membros.find((m) => m.papel === "owner")?.person_id;
      const casa = (b: Ticket) => {
        try {
          return mesmoVoo(b, {
            companhia: x.companhia ?? null,
            numero: x.numero,
            partida_utc: localParaUtc(dataLocal(x.inicio), b.partida_tz),
            partida_tz: b.partida_tz,
            grupo_reserva: x.localizador ?? null,
          });
        } catch {
          return false;
        }
      };
      const t =
        dono && dono !== para
          ? todosBilhetes.find((b) => b.passageiros.some((q) => q.person_id === dono) && casa(b))
          : undefined;
      if (t) {
        const eu = lidos.find((p) => casarPessoa(p.nome, membros) === para);
        toast.success(
          `Mesmo voo de ${membros.find((m) => m.person_id === dono)?.apelido || "organizador"} · ${t.numero}`,
        );
        onMesmoVoo(t.id, {
          nome_no_bilhete: eu?.nome?.toUpperCase(),
          assento: eu?.assento ?? undefined,
          eticket: eu?.eticket ?? undefined,
          localizador: x.localizador ?? undefined,
        });
      }
    }
  }

  /** Edição: junta o e-mail da agência só nos campos vazios e mostra o que mudaria. */
  function mesclar(trechos: Trecho[], o: Original) {
    const num = (f.numero || "").replace(/\D/g, "");
    const t =
      trechos.find((x) => num && (x.numero ?? "").replace(/\D/g, "") === num) ??
      trechos.find(
        (x) =>
          (x.origem_iata ?? "").toUpperCase() === f.origem_iata &&
          (x.destino_iata ?? "").toUpperCase() === f.destino_iata,
      ) ??
      (trechos.length === 1 ? trechos[0] : undefined);
    if (!t) return toast.error("Não achei este voo no e-mail.");
    const mud: string[] = [];
    const campos: Partial<typeof f> = {};
    if (!f.localizador && t.localizador) {
      campos.localizador = t.localizador;
      mud.push(`Localizador: ${t.localizador}`);
    }
    if (!f.terminal_partida && t.terminal_partida) {
      campos.terminal_partida = t.terminal_partida;
      mud.push(`Terminal: ${t.terminal_partida}`);
    }
    if (!f.companhia && t.companhia) {
      campos.companhia = t.companhia;
      mud.push(`Companhia: ${t.companhia}`);
    }
    if (!f.numero && t.numero) {
      campos.numero = t.numero;
      mud.push(`Número: ${t.numero}`);
    }
    const novaBag = { ...bag };
    if (t.bagagem)
      for (const k of Object.keys(novaBag) as (keyof Bagagem)[])
        if (novaBag[k] == null && t.bagagem[k] != null)
          (novaBag as Record<string, unknown>)[k] = t.bagagem[k];
    if (!mesmaBagagem(novaBag, bag)) mud.push(`Bagagem: ${textoBagagem(novaBag)}`);
    const novoPax = pax.map((p) => {
      const lido = t.passageiros.find((q) => casarPessoa(q.nome, membros) === p.person_id);
      if (!lido) return p;
      const n = { ...p };
      if (!p.assento && lido.assento) {
        n.assento = lido.assento;
        mud.push(`Assento de ${nomeDoc(p.person_id)}: ${lido.assento}`);
      }
      if (!p.eticket && lido.eticket) {
        n.eticket = lido.eticket;
        mud.push(`E-ticket de ${nomeDoc(p.person_id)}: •••${lido.eticket.slice(-4)}`);
      }
      if (!p.nome_no_bilhete && lido.nome) {
        n.nome_no_bilhete = lido.nome.toUpperCase();
        mud.push(`Nome no bilhete: ${lido.nome.toUpperCase()}`);
      }
      return n;
    });
    // O e-mail colado sempre vira um anexo privado do bilhete, mesmo sem dados novos.
    if (!mud.length) {
      if (inicial?.id) {
        void anexarPrivado(tripId, [inicial.id], o)
          .then(() => {
            void qc.invalidateQueries({ queryKey: ["anexos", tripId] });
            toast.success(
              "Nada novo nos campos — guardei uma cópia do e-mail nos anexos do bilhete (só você vê).",
            );
          })
          .catch((e: Error) => toast.error(`Não deu para guardar o e-mail: ${e.message}`));
      } else {
        setOriginal(o);
        toast("Nada novo nos campos — a cópia do e-mail será anexada ao salvar.");
      }
      return;
    }
    setProposta({
      mudancas: mud,
      aplicar: () => {
        setF((v) => ({ ...v, ...campos }));
        setBag(novaBag);
        setPax(novoPax);
        setOriginal(o);
        setProposta(null);
        toast.success("Campos preenchidos. Toque em Salvar mudanças.");
      },
    });
  }
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setF((v) => ({ ...v, [k]: e.target.value }));
  const nomeDoc = (pid: string) => {
    const m = membros.find((x) => x.person_id === pid);
    return m ? m.nome_como_no_documento || m.nome : "";
  };

  async function salvar(e: React.FormEvent) {
    e.preventDefault();
    if (!f.partida || !f.chegada) return toast.error("Preencha partida e chegada.");
    setSalvando(true);
    const antesAchados = achadosDoCache(qc, tripId);
    const id = inicial?.id ?? claude?.id ?? novoId();
    const valores = {
      tipo: f.tipo,
      companhia: f.companhia.trim() || null,
      numero: f.numero.trim() || null,
      localizador: f.localizador.trim() || null,
      grupo_reserva: f.grupo_reserva.trim() || null,
      origem_iata: f.origem_iata ? f.origem_iata.toUpperCase().slice(0, 3) : null,
      destino_iata: f.destino_iata ? f.destino_iata.toUpperCase().slice(0, 3) : null,
      terminal_partida: f.terminal_partida.trim() || null,
      origem_cidade: f.origem_cidade.trim() || null,
      destino_cidade: f.destino_cidade.trim() || null,
      partida_utc: localParaUtc(f.partida, f.partida_tz),
      partida_tz: f.partida_tz,
      chegada_utc: localParaUtc(f.chegada, f.chegada_tz),
      chegada_tz: f.chegada_tz,
      ...bag,
    };
    const paxRows = pax
      .filter((p) => p.person_id)
      .map((p) => ({
        id: p.id,
        person_id: p.person_id,
        nome_no_bilhete: p.nome_no_bilhete.trim() || null,
        assento: p.assento.trim() || null,
        eticket: p.eticket.trim() || null,
        localizador: p.localizador?.trim() || null,
        classe: p.classe?.trim() || null,
        ...(p.bag ?? bag),
      }));
    // Aviso: já existe bilhete da mesma pessoa, companhia, voo e data.
    const chaveNova = chaveVoo({ ...(inicial ?? {}), ...valores } as unknown as Ticket);
    if (chaveNova) {
      const repetidos = paxRows.filter((p) =>
        todosBilhetes.some(
          (b) =>
            b.id !== id &&
            chaveVoo(b) === chaveNova &&
            (b.passageiros ?? []).some((x) => x.person_id === p.person_id),
        ),
      );
      if (repetidos.length) {
        const nomes = repetidos
          .map((p) => membros.find((m) => m.person_id === p.person_id)?.apelido || nomeDoc(p.person_id))
          .join(", ");
        if (!window.confirm(`${nomes} já tem bilhete neste voo (${valores.companhia ?? ""} ${valores.numero ?? ""}, mesma data). Salvar mesmo assim?`)) {
          setSalvando(false);
          return;
        }
      }
    }
    const ops: Op[] = montarOpsVoo({
      tripId,
      id,
      valores: claude ? ({ ...valores, origem: "agente" } as typeof valores) : valores,
      passageiros: paxRows,
      inicial,
    });
    if (claude) ops.push(baixa(claude.inboxId, "confirmado", id, tripId));
    // Voo agrupado: horário/companhia mudam em todos os registros do mesmo voo (dados pessoais não).
    const irmaos =
      inicial && chaveVoo(inicial)
        ? todosBilhetes.filter((b) => b.id !== id && chaveVoo(b) === chaveVoo(inicial))
        : [];
    const CAMPOS_VOO = [
      "tipo",
      "companhia",
      "numero",
      "origem_iata",
      "destino_iata",
      "terminal_partida",
      "origem_cidade",
      "destino_cidade",
      "partida_utc",
      "partida_tz",
      "chegada_utc",
      "chegada_tz",
    ] as const;
    for (const b of irmaos) {
      const mud: Record<string, unknown> = {};
      for (const k of CAMPOS_VOO)
        if (
          valores[k] !== (inicial as Record<string, unknown>)[k] &&
          valores[k] !== (b as Record<string, unknown>)[k]
        )
          mud[k] = valores[k];
      if (Object.keys(mud).length) {
        ops.push({ tipo: "update", tabela: "ticket", id: b.id, valores: mud });
        naTela<Ticket>(qc, ticketsQuery(tripId).queryKey, (l) =>
          l.map((x) => (x.id === b.id ? { ...x, ...mud } : x)),
        );
      }
    }

    // Aparece na tela na hora.
    const novo: Ticket = {
      ...(inicial ??
        ({
          anexo_url: null,
          assento: null,
          nome_no_bilhete: null,
          criado_por: null,
        } as unknown as Ticket)),
      id,
      trip_id: tripId,
      ...valores,
      passageiros: paxRows.map(
        (p) => ({ ...p, ticket_id: id, loyalty_account_id: null }) as Passageiro,
      ),
    } as Ticket;
    naTela<Ticket>(qc, ticketsQuery(tripId).queryKey, (l) =>
      [...l.filter((x) => x.id !== id), novo].sort((a, b) =>
        a.partida_utc.localeCompare(b.partida_utc),
      ),
    );
    const item: ItemRoteiro = {
      item_tipo: "ticket",
      item_id: id,
      subtipo: valores.tipo,
      titulo: `${valores.origem_iata ?? valores.origem_cidade ?? "?"} → ${valores.destino_iata ?? valores.destino_cidade ?? "?"}`,
      inicio_utc: valores.partida_utc,
      inicio_tz: valores.partida_tz,
      fim_utc: valores.chegada_utc,
      fim_tz: valores.chegada_tz,
      cidade: valores.destino_cidade,
      origem_iata: valores.origem_iata,
      destino_iata: valores.destino_iata,
      companhia: valores.companhia,
      numero: valores.numero,
      pessoas: paxRows.map((p) => ({
        id: p.person_id,
        nome: membros.find((m) => m.person_id === p.person_id)?.apelido || nomeDoc(p.person_id),
      })),
      detalhe: true,
      editar: true,
    };
    noRoteiro(qc, tripId, item);

    try {
      const r = await enviar(ops);
      if (original)
        await anexarPrivado(tripId, [id], original).catch((e: Error) =>
          toast.error(`Voo salvo, mas o e-mail não subiu: ${e.message}`),
        );
      await anexarImportado(tripId, "ticket", id).catch((e: Error) =>
        toast.error(`Voo salvo, mas o anexo não subiu: ${e.message}`),
      );
      toast.success(aviso(r, "Bilhete salvo"));
      avisarNovoAchado(antesAchados, achadosDoCache(qc, tripId), () =>
        navigate({ to: "/trip/$id/revisao", params: { id: tripId } }),
      );
      if (r === "salvo") void qc.invalidateQueries({ queryKey: ["roteiro", tripId] });
      if (claude) void qc.invalidateQueries({ queryKey: ["caixa-claude"] });
      navigate({ to: "/trip/$id/bilhetes", params: { id: tripId } });
    } catch (err) {
      toast.error((err as Error).message || "Não deu para salvar.");
      void qc.invalidateQueries({ queryKey: ["tickets", tripId] });
      void qc.invalidateQueries({ queryKey: ["roteiro", tripId] });
      setSalvando(false);
    }
  }

  return (
    <form onSubmit={salvar} className="space-y-4 px-4 pt-4">
      {!inicial && <PreencherArquivo tripId={tripId} esperado="voo" onLido={aplicar} para={para} />}
      {!inicial && (
        <p className="text-base text-muted-foreground">
          A foto acima lê um voo só. Ida e volta ou vários voos? Use o botão abaixo: ele lê todos os
          trechos da foto, PDF ou e-mail de uma vez.
        </p>
      )}
      {!inicial && (
        <Link
          to="/trip/$id/bilhetes/email"
          params={{ id: tripId }}
          search={para ? { para } : {}}
          className="tap flex w-full items-center justify-center gap-3 rounded-2xl border-2 border-accent text-lg font-bold text-accent"
        >
          <Mail size={26} strokeWidth={2.2} /> Ida e volta · foto, PDF ou e-mail
        </Link>
      )}
      {inicial && <ColarEmailAgencia compacto onLido={mesclar} />}
      {proposta && (
        <div role="status" className="space-y-3 rounded-2xl border-2 border-accent bg-card p-4">
          <p className="text-xl font-bold">
            O e-mail preenche {proposta.mudancas.length} campo
            {proposta.mudancas.length > 1 ? "s" : ""} vazio{proposta.mudancas.length > 1 ? "s" : ""}
            :
          </p>
          <ul className="list-disc space-y-1 pl-6 text-lg">
            {proposta.mudancas.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={proposta.aplicar}
              className="gradient-hero tap rounded-xl text-lg font-bold"
            >
              Usar
            </button>
            <button
              type="button"
              onClick={() => setProposta(null)}
              className="tap rounded-xl border-2 border-border text-lg font-bold"
            >
              Não usar
            </button>
          </div>
        </div>
      )}
      <Campo rotulo="Tipo">
        <select value={f.tipo} onChange={set("tipo")} className={inputCls}>
          <option value="voo">Voo</option>
          <option value="trem">Trem</option>
          <option value="onibus">Ônibus</option>
          <option value="carro">Carro</option>
          <option value="transfer">Transfer</option>
        </select>
      </Campo>
      <div className="grid grid-cols-2 gap-3">
        <Campo rotulo="Companhia">
          <input
            value={f.companhia}
            onChange={set("companhia")}
            placeholder="TP"
            className={inputCls}
          />
        </Campo>
        <Campo rotulo="Número">
          <input value={f.numero} onChange={set("numero")} placeholder="88" className={inputCls} />
        </Campo>
      </div>
      <Campo rotulo="Localizador">
        <input
          value={f.localizador}
          onChange={set("localizador")}
          className={`${inputCls} mono-code`}
        />
      </Campo>

      {f.tipo === "voo" ? (
        <div className="grid grid-cols-2 gap-3">
          <CampoAeroporto
            rotulo="De"
            iata={f.origem_iata}
            onEscolher={(a) =>
              setF((v) => ({
                ...v,
                origem_iata: a.iata,
                origem_cidade: a.cidade ?? v.origem_cidade,
                partida_tz: a.tz ?? v.partida_tz,
              }))
            }
          />
          <CampoAeroporto
            rotulo="Para"
            iata={f.destino_iata}
            onEscolher={(a) =>
              setF((v) => ({
                ...v,
                destino_iata: a.iata,
                destino_cidade: a.cidade ?? v.destino_cidade,
                chegada_tz: a.tz ?? v.chegada_tz,
              }))
            }
          />
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3">
          <Campo rotulo="Cidade saída">
            <input value={f.origem_cidade} onChange={set("origem_cidade")} className={inputCls} />
          </Campo>
          <Campo rotulo="Cidade chegada">
            <input value={f.destino_cidade} onChange={set("destino_cidade")} className={inputCls} />
          </Campo>
        </div>
      )}

      {f.tipo === "voo" && (
        <Campo rotulo="Terminal de embarque">
          <input
            value={f.terminal_partida}
            onChange={set("terminal_partida")}
            placeholder="Ex.: 3"
            maxLength={10}
            className={inputCls}
          />
        </Campo>
      )}

      <div>
        <Campo rotulo="Partida (hora local)">
          <input
            type="datetime-local"
            required
            value={f.partida}
            onChange={set("partida")}
            className={inputCls}
          />
        </Campo>
        <TrocarFuso
          valor={f.partida_tz}
          onChange={(tz) => setF((v) => ({ ...v, partida_tz: tz }))}
        />
      </div>
      <div>
        <Campo rotulo="Chegada (hora local)">
          <input
            type="datetime-local"
            required
            value={f.chegada}
            onChange={set("chegada")}
            className={inputCls}
          />
        </Campo>
        <TrocarFuso
          valor={f.chegada_tz}
          onChange={(tz) => setF((v) => ({ ...v, chegada_tz: tz }))}
        />
      </div>

      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-2" role="group" aria-label="Regra de bagagem">
          <button
            type="button"
            aria-pressed={modoBag === "todos"}
            onClick={() => setModoBag("todos")}
            className={`tap rounded-xl border-2 text-lg font-bold ${modoBag === "todos" ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card"}`}
          >
            Vale para todos
          </button>
          <button
            type="button"
            aria-pressed={modoBag === "individual"}
            onClick={() => setModoBag("individual")}
            className={`tap rounded-xl border-2 text-lg font-bold ${modoBag === "individual" ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card"}`}
          >
            Individual por pessoa
          </button>
        </div>
        {modoBag === "individual" && (
          <p className="text-base text-muted-foreground">
            Cada passageiro tem a própria bagagem — útil quando uns vão de executiva e outros de
            econômica. Preencha em cada pessoa abaixo.
          </p>
        )}
      </div>

      {modoBag === "todos" && (
        <CamposBagagem titulo="Bagagem (vale para todos)" valor={bag} onChange={setBag} />
      )}

      <section className="space-y-3">
        <h2 className="text-xl">Passageiros</h2>
        {pax.map((p, i) => (
          <div key={p.id} className="space-y-3 rounded-2xl border-2 border-border bg-card p-4">
            <Campo rotulo={`Passageiro ${i + 1}`}>
              <select
                value={p.person_id}
                onChange={(e) => {
                  const pid = e.target.value;
                  setPax((l) =>
                    l.map((x) =>
                      x.id === p.id
                        ? {
                            ...x,
                            person_id: pid,
                            nome_no_bilhete: x.nome_no_bilhete || nomeDoc(pid),
                          }
                        : x,
                    ),
                  );
                }}
                className={inputCls}
              >
                <option value="">Escolher…</option>
                {ativos.map((m) => (
                  <option key={m.person_id} value={m.person_id}>
                    {m.apelido || m.nome}
                    {m.kind === "dependent" ? " (dependente)" : ""}
                  </option>
                ))}
              </select>
            </Campo>
            <Campo rotulo="Nome no bilhete">
              <input
                value={p.nome_no_bilhete}
                onChange={(e) =>
                  setPax((l) =>
                    l.map((x) => (x.id === p.id ? { ...x, nome_no_bilhete: e.target.value } : x)),
                  )
                }
                className={inputCls}
              />
            </Campo>
            <div className="grid grid-cols-2 gap-3">
              <Campo rotulo="Assento">
                <input
                  value={p.assento}
                  onChange={(e) =>
                    setPax((l) =>
                      l.map((x) => (x.id === p.id ? { ...x, assento: e.target.value } : x)),
                    )
                  }
                  className={inputCls}
                />
              </Campo>
              <Campo rotulo="E-ticket">
                <input
                  value={p.eticket}
                  onChange={(e) =>
                    setPax((l) =>
                      l.map((x) => (x.id === p.id ? { ...x, eticket: e.target.value } : x)),
                    )
                  }
                  className={`${inputCls} mono-code`}
                />
              </Campo>
              <Campo rotulo="Localizador dele(a)">
                <input
                  value={p.localizador ?? ""}
                  onChange={(e) =>
                    setPax((l) =>
                      l.map((x) =>
                        x.id === p.id ? { ...x, localizador: e.target.value.toUpperCase() } : x,
                      ),
                    )
                  }
                  className={`${inputCls} mono-code`}
                />
              </Campo>
              <Campo rotulo="Classe">
                <input
                  value={p.classe ?? ""}
                  onChange={(e) =>
                    setPax((l) =>
                      l.map((x) => (x.id === p.id ? { ...x, classe: e.target.value } : x)),
                    )
                  }
                  placeholder="Econômica"
                  className={inputCls}
                />
              </Campo>
            </div>
            {modoBag === "individual" ? (
              <CamposBagagem
                titulo="Bagagem desta pessoa"
                valor={p.bag ?? bag}
                onChange={(b) =>
                  setPax((l) => l.map((x) => (x.id === p.id ? { ...x, bag: b } : x)))
                }
              />
            ) : p.bag ? (
              <div className="space-y-2">
                <CamposBagagem
                  titulo="Bagagem desta pessoa"
                  valor={p.bag}
                  onChange={(b) =>
                    setPax((l) => l.map((x) => (x.id === p.id ? { ...x, bag: b } : x)))
                  }
                />
                <button
                  type="button"
                  onClick={() =>
                    setPax((l) => l.map((x) => (x.id === p.id ? { ...x, bag: null } : x)))
                  }
                  className="tap w-full rounded-xl border-2 border-border text-lg font-bold"
                >
                  Usar a bagagem padrão
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() =>
                  setPax((l) => l.map((x) => (x.id === p.id ? { ...x, bag: { ...bag } } : x)))
                }
                className="tap w-full rounded-xl border-2 border-border text-lg font-bold"
              >
                Ajustar bagagem {textoBagagem(bag) ? `(${textoBagagem(bag)})` : ""}
              </button>
            )}
            <button
              type="button"
              onClick={() => setPax((l) => l.filter((x) => x.id !== p.id))}
              className="tap flex w-full items-center justify-center gap-2 rounded-xl border-2 border-border text-lg font-bold text-destructive"
            >
              <Trash2 size={24} strokeWidth={2.2} /> Tirar passageiro
            </button>
          </div>
        ))}
        <button
          type="button"
          onClick={() =>
            setPax((l) => [
              ...l,
              { id: novoId(), person_id: "", nome_no_bilhete: "", assento: "", eticket: "" },
            ])
          }
          className="tap flex w-full items-center justify-center gap-2 rounded-2xl border-2 border-accent text-lg font-bold text-accent"
        >
          <Plus size={26} strokeWidth={2.2} /> Adicionar passageiro
        </button>
      </section>

      <Campo rotulo="Liga ida e volta (código da reserva, opcional)">
        <input
          value={f.grupo_reserva}
          onChange={set("grupo_reserva")}
          className={`${inputCls} mono-code`}
        />
      </Campo>

      <button
        type="submit"
        disabled={salvando}
        className="gradient-hero shadow-medium tap flex w-full items-center justify-center gap-3 rounded-2xl text-xl font-bold"
      >
        <Check size={28} strokeWidth={2.2} />
        {inicial ? "Salvar mudanças" : "Salvar bilhete"}
      </button>
    </form>
  );
}

function CamposBagagem({
  titulo,
  valor,
  onChange,
}: {
  titulo: string;
  valor: Bagagem;
  onChange: (b: Bagagem) => void;
}) {
  const num = (k: keyof Bagagem) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const t = e.target.value.replace(",", ".");
    onChange({ ...valor, [k]: t === "" ? null : Number(t) });
  };
  const v = (k: keyof Bagagem) => (valor[k] == null ? "" : String(valor[k]));
  return (
    <fieldset className="space-y-3 rounded-2xl border-2 border-border bg-card p-4">
      <legend className="px-1 text-xl font-bold">{titulo}</legend>
      <div className="grid grid-cols-2 gap-3">
        <Campo rotulo="Mão · quantas">
          <input
            inputMode="numeric"
            value={v("bag_mao_qtd")}
            onChange={num("bag_mao_qtd")}
            className={inputCls}
          />
        </Campo>
        <Campo rotulo="Mão · kg">
          <input
            inputMode="decimal"
            value={v("bag_mao_kg")}
            onChange={num("bag_mao_kg")}
            className={inputCls}
          />
        </Campo>
        <Campo rotulo="Despachadas · quantas">
          <input
            inputMode="numeric"
            value={v("bag_desp_qtd")}
            onChange={num("bag_desp_qtd")}
            className={inputCls}
          />
        </Campo>
        <Campo rotulo="Kg por mala">
          <input
            inputMode="decimal"
            value={v("bag_desp_kg")}
            onChange={num("bag_desp_kg")}
            className={inputCls}
          />
        </Campo>
      </div>
      <Campo rotulo="Item pessoal (bolsa/mochila)">
        <select
          value={valor.item_pessoal == null ? "" : valor.item_pessoal ? "sim" : "nao"}
          onChange={(e) =>
            onChange({
              ...valor,
              item_pessoal: e.target.value === "" ? null : e.target.value === "sim",
            })
          }
          className={inputCls}
        >
          <option value="">Não informado</option>
          <option value="sim">Sim</option>
          <option value="nao">Não</option>
        </select>
      </Campo>
      {textoBagagem(valor) && (
        <p className="text-base font-semibold text-muted-foreground">{textoBagagem(valor)}</p>
      )}
    </fieldset>
  );
}
