"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { Check } from "lucide-react";
import { Badge, Botao, Campo, Card, CardHeader, cx, inputCls } from "@/components/ui";
import { formatarReais } from "@/domain/dinheiro";
import { ROTULO_MEIO, type MeioRecebimento } from "@/domain/venda";
import { conferirNegociacao } from "@/server/actions/negociacoes";
import type { DetalheConferencia, PendenciaConferencia } from "@/server/queries/negociacoes";
import { dataCurta } from "../../viagens/formatos";
import { useAcao } from "../../viagens/[id]/acao";
import { ResumoDaAplicacao } from "../../viagens/[id]/negociacao";
import { VencimentosDasParcelas } from "../../viagens/[id]/vencimentos";
import { TabelaComparacao } from "../../viagens/[id]/versoes/comparacao";
import { urlDoArquivo } from "../faturas/url";

// Detalhe da conferência da negociação (spec §6.9, §7.4): a comparação estratégica com a aprovada anterior, o que a
// aplicação fez, as pendências (sem bloquear) e "Marcar como conferida", com nota e os vencimentos das parcelas em
// aberto (o formulário da conferência da etapa 2). Tudo chega pronto do servidor.

const link = "font-semibold text-verde underline decoration-verde/30 underline-offset-[3px] hover:decoration-verde";

/** A frase da pendência com o link no fim (quando a frase já termina com o rótulo, o rótulo vira o link). */
function ComLink({ texto, rotulo, href }: { texto: string; rotulo: string; href: string }) {
  const antes = texto.endsWith(rotulo) ? texto.slice(0, -rotulo.length) : `${texto}. `;
  return (
    <>
      {antes}
      <Link href={href} className={link}>{rotulo}</Link>
    </>
  );
}

function Pendencia({ p, viagemId }: { p: PendenciaConferencia; viagemId: string }) {
  switch (p.tipo) {
    case "reembolso":
      return <ComLink texto={p.texto} rotulo="Registrar reembolso" href={p.href} />;
    case "passageiro_sem_documento":
      return <ComLink texto={p.texto} rotulo="Abrir a ficha do cliente" href={p.href} />;
    case "dailies_nomes_antigos":
      return <ComLink texto={p.texto} rotulo="Abrir os dailies" href={`/viagens/${viagemId}/dailies`} />;
    case "fatura_desatualizada":
      return <ComLink texto={p.texto} rotulo="Reemitir" href={urlDoArquivo({ situacao: "desatualizadas", pagina: 1 })} />;
    default:
      return <>{p.texto}</>;
  }
}

function Bloco({ titulo, eyebrow, children }: { titulo: string; eyebrow?: string; children: ReactNode }) {
  return (
    <Card>
      <CardHeader title={titulo} eyebrow={eyebrow} />
      <div className="px-6 pb-6 pt-3">{children}</div>
    </Card>
  );
}

export function DetalheDaNegociacao({ d, nomes }: { d: DetalheConferencia; nomes: Record<string, string> }) {
  const l = d.linha;
  return (
    <div className="min-w-0 space-y-5">
      <div className="border-b border-linha pb-5">
        <p className="num text-[13px] font-bold text-verde">
          <Link href={`/viagens/${l.viagemId}`} className="hover:underline">{l.codigo}</Link> · V{l.numero}
        </p>
        <h1 className="titulo mt-1 text-[28px] leading-tight text-texto sm:text-[30px]">{l.cliente}</h1>
        <p className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
          <Badge tom="terracota">Negociação com o cliente</Badge>
          <Badge tom="cinza">{l.depoisDaVenda ? "Depois da venda" : "Antes da venda"}</Badge>
          {l.conferida ? <Badge tom="agua">Conferida</Badge> : <Badge tom="ouro">A conferir</Badge>}
        </p>
        <p className="mt-2 text-[14px] text-cinza">
          Enviada por {l.enviadoPor}. {l.aprovadaAutomaticamente ? "Aprovada sem o Diretor" : "Aprovada pelo Diretor"}
          {l.aprovadaEm ? ` em ${dataCurta(l.aprovadaEm)}` : ""}.
        </p>
        {l.motivo && <p className="mt-2 max-w-[72ch] text-[14px] text-texto"><b className="font-semibold">Motivo:</b> {l.motivo}</p>}
      </div>

      {d.comparacao ? (
        <TabelaComparacao c={d.comparacao} />
      ) : (
        <p className="text-[14px] text-cinza">Sem versão aprovada anterior para comparar.</p>
      )}

      <Bloco titulo="O que a aplicação fez" eyebrow={d.aplicacao ? "Na venda, quando a versão foi aplicada." : undefined}>
        {d.aplicacao ? (
          <ResumoDaAplicacao plano={d.aplicacao} nomes={nomes} feita />
        ) : (
          <p className="text-[14px] text-cinza">Negociação antes da venda: não havia venda para aplicar.</p>
        )}
      </Bloco>

      <Bloco titulo="Pendências" eyebrow="Não bloqueiam a conferência: a conferência registra que o financeiro viu cada uma.">
        {d.pendencias.length === 0 ? (
          <p className="text-[14px] text-cinza">Nenhuma pendência.</p>
        ) : (
          <ul className="space-y-2">
            {d.pendencias.map((p, i) => (
              <li key={i} className="flex items-start gap-2.5 text-[14px] text-texto">
                <span className="mt-[7px] h-[7px] w-[7px] shrink-0 rounded-full bg-ouro" aria-hidden />
                <span className="min-w-0">
                  <Pendencia p={p} viagemId={l.viagemId} />
                </span>
              </li>
            ))}
          </ul>
        )}
      </Bloco>

      {l.conferida ? (
        <Card className="p-6">
          <p className="flex items-start gap-2 text-[14.5px] font-semibold text-texto">
            <Check size={18} className="mt-0.5 shrink-0 text-agua" />
            {l.conferida.por ? `Conferida por ${l.conferida.por} em ${dataCurta(l.conferida.em)}` : "Anterior ao registro de conferência"}
          </p>
          {d.notaConferencia && <p className="mt-2 whitespace-pre-wrap text-[14px] text-texto">Nota: {d.notaConferencia}</p>}
        </Card>
      ) : (
        <FormConferir d={d} />
      )}
    </div>
  );
}

function FormConferir({ d }: { d: DetalheConferencia }) {
  const acao = useAcao();
  const [nota, setNota] = useState("");
  const [datas, setDatas] = useState<Record<string, string>>({});
  const venda = d.venda;
  // Vencimentos só na venda já conferida com parcelas em aberto; a completar, os vencimentos são de "Venda a completar".
  const comVencimentos = venda !== null && !venda.aCompletar && venda.parcelasEmAberto.length > 0;
  const parcelas = comVencimentos
    ? venda.parcelasEmAberto.map((p) => ({
        id: p.id,
        numero: p.numero,
        totalParcelas: p.totalParcelas,
        valor: BigInt(p.valor),
        rotuloMeio: ROTULO_MEIO[p.meio as MeioRecebimento] ?? p.meio,
        status: "a_receber" as const,
        vencimento: p.vencimento,
      }))
    : [];
  const mudouVencimento = parcelas.some((p) => datas[p.id] !== undefined && datas[p.id] !== p.vencimento);

  function conferir() {
    const texto = nota.trim();
    acao.executar(() =>
      conferirNegociacao(d.linha.versaoId, {
        ...(texto ? { nota: texto } : {}),
        // O conjunto exato das abertas, só quando algum vencimento mudou (a venda a completar recusa o campo).
        ...(comVencimentos && mudouVencimento ? { parcelas: parcelas.map((p) => ({ id: p.id, vencimento: datas[p.id] ?? p.vencimento })) } : {}),
      }),
    );
  }

  return (
    <Card>
      <CardHeader title="Marcar como conferida" eyebrow="Confere esta versão e as negociações anteriores desta viagem ainda a conferir." />
      <form
        className="space-y-4 px-6 pb-6 pt-3 text-[14px]"
        onSubmit={(e) => {
          e.preventDefault();
          conferir();
        }}
      >
        {venda?.aCompletar && (
          <p className="rounded-[5px] border border-ouro bg-ouro/15 px-3 py-2 text-[13.5px] text-texto">
            A venda ainda está a completar: os vencimentos e os dados da fatura ficam em{" "}
            <Link href={`/viagens/${d.linha.viagemId}`} className={link}>Venda a completar</Link>. Aqui a conferência só registra.
          </p>
        )}
        {comVencimentos && venda && (
          <div className="space-y-3">
            <p className="text-[13px] text-cinza">Vencimentos das parcelas em aberto. Valor e meio não mudam; as datas, a partir do aceite e em ordem.</p>
            <VencimentosDasParcelas
              parcelas={parcelas}
              aceiteEm={venda.aceiteEm}
              datas={datas}
              aoMudar={setDatas}
              marcaErro={acao.campos.parcelas ? "!border-ouro bg-ouro/15" : ""}
            />
          </div>
        )}
        <Campo label="Nota (opcional)">
          <textarea
            rows={3}
            maxLength={500}
            value={nota}
            onChange={(e) => setNota(e.target.value)}
            className={cx(inputCls, acao.campos.nota && "!border-ouro bg-ouro/15")}
            placeholder="O que foi visto, combinado ou deixado para depois"
          />
        </Campo>
        {acao.erro && (
          <p role="alert" className="rounded-[5px] border border-ouro bg-ouro/15 px-3 py-2 text-[13px] text-texto">
            {acao.erro}
            {Object.values(acao.campos).filter((m) => m !== acao.erro).length > 0 && `: ${[...new Set(Object.values(acao.campos))].join("; ")}`}
          </p>
        )}
        <Botao type="submit" disabled={acao.pendente}>
          <Check size={16} /> Marcar como conferida
        </Botao>
        <p className="text-[12.5px] text-cinza">
          Total ao cliente {d.linha.totalDe ? `de ${formatarReais(BigInt(d.linha.totalDe))} ` : ""}para {formatarReais(BigInt(d.linha.totalPara))}.
        </p>
      </form>
    </Card>
  );
}
