import { toast } from "sonner";
import type { Acerto, Expense, Membro } from "./data";
import { CATEGORIAS } from "./categorias";
import { centavos } from "./divisao";

/** Tabela no formato do Splitwise: cada coluna de pessoa = quanto pagou − sua parte (positivo = tem a receber). */
export function montarTabela(
  nomeViagem: string,
  despesas: Expense[],
  acertos: Acerto[],
  membros: Membro[],
  moeda: string,
) {
  // Só quem aparece em alguma despesa ou acerto (convidados que não entraram em nada ficam de fora).
  const envolvidos = new Set<string>();
  for (const d of despesas)
    if (!d.pessoal) for (const p of [...d.pagadores, ...d.partes]) envolvidos.add(p.person_id);
  for (const a of acertos) envolvidos.add(a.de_person_id).add(a.para_person_id);
  const ordem = [
    ...membros.map((m) => m.person_id).filter((p) => envolvidos.has(p)),
    ...[...envolvidos].filter((p) => !membros.some((m) => m.person_id === p)),
  ];
  const nome = (p: string) => membros.find((m) => m.person_id === p)?.nome ?? "Alguém";
  const cabecalho = [
    "Data",
    "Descrição",
    "Categoria",
    "Custo",
    "Pago por",
    "Moeda",
    ...ordem.map(nome),
  ];
  type Linha = {
    data: string;
    desc: string;
    cat: string;
    pagou: string;
    custo: number;
    efeito: Record<string, number>;
  };
  const linhas: Linha[] = [];
  for (const d of despesas) {
    const ef: Record<string, number> = {};
    if (!d.pessoal) {
      for (const p of d.pagadores)
        ef[p.person_id] = (ef[p.person_id] ?? 0) + centavos(p.valor_moeda_base);
      for (const p of d.partes)
        ef[p.person_id] = (ef[p.person_id] ?? 0) - centavos(p.valor_moeda_base);
    }
    const cat = CATEGORIAS.find((c) => c.id === d.categoria)?.rotulo ?? d.categoria;
    linhas.push({
      data: d.data,
      desc: d.descricao,
      cat: d.pessoal ? `Pessoal · ${nome(d.pessoal_de ?? "")}` : cat,
      pagou: [...new Set(d.pagadores.map((p) => p.person_id))].map(nome).join(" e "),
      custo: centavos(d.valor_moeda_base),
      efeito: ef,
    });
  }
  for (const a of acertos) {
    const c = centavos(a.valor_moeda_base);
    linhas.push({
      data: a.data,
      desc: `${nome(a.de_person_id)} pagou ${nome(a.para_person_id)}`,
      cat: "Pagamento",
      pagou: nome(a.de_person_id),
      custo: c,
      efeito: { [a.de_person_id]: c, [a.para_person_id]: -c },
    });
  }
  linhas.sort((a, b) => a.data.localeCompare(b.data));
  // Saldo = soma de cada coluna (bate com as linhas; cada linha soma zero entre os participantes).
  const saldos: Record<string, number> = {};
  for (const l of linhas)
    for (const [p, v] of Object.entries(l.efeito)) saldos[p] = (saldos[p] ?? 0) + v;
  const corpo = linhas.map((l) => [
    l.data,
    l.desc,
    l.cat,
    l.custo / 100,
    l.pagou,
    moeda,
    ...ordem.map((p) => (l.efeito[p] ?? 0) / 100),
  ]);
  const hoje = new Date().toISOString().slice(0, 10);
  // Custo total = soma das despesas (os acertos "X pagou Y" não são custo da viagem).
  const custoTotal = despesas.reduce((s, d) => s + centavos(d.valor_moeda_base), 0);
  const total = [
    hoje,
    "Saldo total",
    "",
    custoTotal / 100,
    "",
    moeda,
    ...ordem.map((p) => (saldos[p] ?? 0) / 100),
  ];
  const arquivo = `${nomeViagem
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/gi, "-")
    .toLowerCase()}_${hoje}_despesas`;
  return { titulo: nomeViagem, cabecalho, corpo, total, arquivo };
}

type Tabela = ReturnType<typeof montarTabela>;

function baixar(blob: Blob, nome: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = nome;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/**
 * Entrega o relatório. No iPhone (app na tela de início) o "download" não faz nada, então usa a
 * folha de compartilhar do aparelho (Salvar em Arquivos, WhatsApp, Mail…). Montar o arquivo leva
 * um instante e o iPhone recusa a folha sem toque recente: aí aparece o aviso com o botão "Enviar",
 * que abre a folha dentro do novo toque. Sem folha de compartilhar: PDF abre numa aba, Excel baixa.
 */
async function entregar(blob: Blob, nome: string) {
  const file = new File([blob], nome, { type: blob.type });
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
  if (nav.share && nav.canShare?.({ files: [file] })) {
    const compartilhar = () => nav.share({ files: [file], title: nome });
    try {
      await compartilhar();
      return;
    } catch (e) {
      const n = (e as Error)?.name;
      if (n === "AbortError") return; // a pessoa fechou a folha
      if (n === "NotAllowedError") {
        toast("Relatório pronto", {
          duration: 30_000,
          action: {
            label: "Enviar",
            onClick: () => void compartilhar().catch(() => baixar(blob, nome)),
          },
        });
        return;
      }
    }
  }
  if (blob.type === "application/pdf") {
    const url = URL.createObjectURL(blob);
    if (window.open(url, "_blank")) return;
  }
  baixar(blob, nome);
}

/** Carrega as bibliotecas antes do toque (deixa o botão rápido e o toque "fresco" no iPhone). */
export function prepararExportacao() {
  void import("exceljs").catch(() => {});
  void import("jspdf").catch(() => {});
  void import("jspdf-autotable").catch(() => {});
}

async function comAviso(f: () => Promise<void>) {
  const id = toast.loading("Montando o relatório…");
  try {
    await f();
    toast.dismiss(id);
  } catch (e) {
    console.error("Relatório", e);
    toast.error(
      navigator.onLine
        ? "Não conseguimos montar o relatório."
        : "Sem internet: abra as despesas uma vez com internet e tente de novo.",
      { id },
    );
  }
}

export const baixarExcel = (t: Tabela) =>
  comAviso(async () => {
    const { default: ExcelJS } = await import("exceljs");
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet(t.titulo.slice(0, 31) || "Despesas");
    const cab = ws.addRow(t.cabecalho);
    cab.font = { bold: true };
    ws.addRow([]);
    t.corpo.forEach((r) => ws.addRow(r));
    ws.addRow([]);
    ws.addRow(t.total).font = { bold: true };
    ws.columns.forEach((c, i) => {
      c.width = i === 1 ? 36 : i === 2 ? 20 : 14;
      if (i === 3 || i >= 6) c.numFmt = "#,##0.00";
    });
    const buf = await wb.xlsx.writeBuffer();
    await entregar(
      new Blob([buf], {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      }),
      `${t.arquivo}.xlsx`,
    );
  });

export const baixarPdf = (t: Tabela) =>
  comAviso(async () => {
    const { jsPDF } = await import("jspdf");
    const { default: autoTable } = await import("jspdf-autotable");
    const doc = new jsPDF({ orientation: "landscape", unit: "pt", format: "a4" });
    const n = (v: unknown) =>
      typeof v === "number"
        ? v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
        : String(v ?? "");
    doc.setFontSize(16);
    doc.text(t.titulo, 40, 40);
    autoTable(doc, {
      startY: 56,
      head: [t.cabecalho],
      body: t.corpo.map((r) => r.map(n)),
      foot: [t.total.map(n)],
      styles: { fontSize: 9, cellPadding: 4 },
      headStyles: { fillColor: [12, 28, 44] },
      footStyles: { fillColor: [37, 96, 106] },
      columnStyles: Object.fromEntries(
        t.cabecalho.map((_, i) => [i, { halign: i === 3 || i >= 6 ? "right" : "left" }]),
      ),
    });
    await entregar(doc.output("blob"), `${t.arquivo}.pdf`);
  });
