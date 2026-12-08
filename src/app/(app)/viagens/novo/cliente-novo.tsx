"use client";

import { digitarComMascara, mascararTelefone } from "@/domain/mascaras";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { Trash2 } from "lucide-react";
import { Badge, Botao, Campo, Card, CardHeader, Select, inputCls } from "@/components/ui";
import { FILIAIS, type Filial } from "@/domain/perfis";
import { criarViagemComClienteNovo } from "@/server/actions/viagens";

type Resposta = Awaited<ReturnType<typeof criarViagemComClienteNovo>>;
type EmUso = Extract<Resposta, { telefoneEmUso: unknown }>["telefoneEmUso"][number];

type Acompanhante = { chave: string; nome: string };

const MSG_CAMPOS = "Corrija os campos indicados";

let proximaChave = 0;
const novaChave = () => `acomp-${++proximaChave}`;

/**
 * Atalho da "Nova viagem": cliente em pré-cadastro (nome e telefone) e a viagem, salvos juntos.
 * Telefone já usado por outro cliente: mostra quem é e deixa usar esse cliente ou criar outro mesmo assim.
 */
export function FormularioViagemClienteNovo({ filial: filialInicial, nome: nomeInicial, telefone: telefoneInicial }: { filial: Filial; nome: string; telefone: string }) {
  const router = useRouter();
  const [nome, setNome] = useState(nomeInicial);
  const [telefone, setTelefone] = useState(telefoneInicial);
  const [filial, setFilial] = useState<Filial>(filialInicial);
  const [acompanhantes, setAcompanhantes] = useState<Acompanhante[]>([]);
  const [destino, setDestino] = useState("");
  const [inicio, setInicio] = useState("");
  const [fim, setFim] = useState("");
  const [internacional, setInternacional] = useState(true);
  const [observacoes, setObservacoes] = useState("");
  const [erros, setErros] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [emUso, setEmUso] = useState<EmUso[] | null>(null);
  const [pendente, iniciar] = useTransition();
  // `pendente` só vale depois do render: um segundo clique antes dele criaria outro cliente.
  const emVoo = useRef(false);

  function limpar(...chaves: string[]) {
    setErros((e) => {
      if (!chaves.some((k) => k in e)) return e;
      const r = { ...e };
      for (const k of chaves) delete r[k];
      return r;
    });
  }

  /** Mexer nas linhas muda os índices: os erros por linha deixam de valer. */
  function limparErrosDeAcompanhantes() {
    setErros((e) => Object.fromEntries(Object.entries(e).filter(([k]) => !k.startsWith("cliente.acompanhantes"))));
  }

  function salvar(mesmoAssim: boolean) {
    if (emVoo.current) return;
    emVoo.current = true;
    setMsg(null);
    if (!mesmoAssim) setEmUso(null);
    const dados = {
      cliente: { nome, telefone, filial, acompanhantes: acompanhantes.map((a) => ({ nome: a.nome })) },
      destino,
      inicio,
      fim,
      internacional,
      observacoes: observacoes.trim() || null,
      ...(mesmoAssim ? { mesmoAssim: true } : {}),
    };
    iniciar(async () => {
      let r: Resposta;
      try {
        r = await criarViagemComClienteNovo(dados);
      } finally {
        emVoo.current = false;
      }
      if (r.ok) {
        router.push(`/viagens/${r.viagemId}?criada=1`);
        router.refresh();
      } else if ("telefoneEmUso" in r) {
        setErros({});
        setEmUso(r.telefoneEmUso);
      } else {
        setEmUso(null);
        const campos = "campos" in r && r.campos ? r.campos : {};
        setErros(campos);
        setMsg(Object.keys(campos).length > 0 ? MSG_CAMPOS : r.erro);
      }
    });
  }

  /** "Usar este cliente": a viagem já digitada vai junto na URL. */
  function hrefUsar(clienteId: string) {
    const q = new URLSearchParams({ cliente: clienteId });
    if (destino.trim()) q.set("destino", destino.trim());
    if (inicio) q.set("inicio", inicio);
    if (fim) q.set("fim", fim);
    return `/viagens/novo?${q.toString()}`;
  }

  const marca = (k: string) => (erros[k] ? "!border-ouro bg-ouro/15" : "");
  const erro = (k: string) => (erros[k] ? <span className="mt-1 block text-[12px] text-texto">{erros[k]}</span> : null);
  // "Corrija os campos indicados" some quando o último campo marcado é corrigido.
  const aviso = msg === MSG_CAMPOS && Object.keys(erros).length === 0 ? null : msg;
  const umaPalavra = nome.trim() !== "" && nome.trim().split(/\s+/).length === 1;

  return (
    <div className="space-y-5">
      {aviso && (
        <div role="alert" className="rounded-[5px] border border-ouro bg-ouro/15 px-4 py-3 text-[14px] text-texto">
          {aviso}
        </div>
      )}

      <Card className="pb-6">
        <CardHeader title="Cliente" eyebrow="Só o nome e o telefone agora. O resto do cadastro fica para depois da venda." />
        <div className="mt-4 grid grid-cols-1 gap-4 px-6 sm:grid-cols-2 lg:grid-cols-3">
          <Campo label="Nome do titular*">
            <input
              className={`${inputCls} ${marca("cliente.nome")}`}
              aria-invalid={erros["cliente.nome"] ? true : undefined}
              value={nome}
              onChange={(e) => {
                setNome(e.target.value);
                limpar("cliente.nome");
              }}
            />
            {erro("cliente.nome")}
          </Campo>
          <Campo label="Telefone (WhatsApp)*">
            <input
              className={`${inputCls} ${marca("cliente.telefone")}`}
              aria-invalid={erros["cliente.telefone"] ? true : undefined}
              inputMode="tel"
              placeholder="(66) 9 0000-0000"
              value={telefone}
              onChange={(e) => {
                setTelefone(digitarComMascara(e.target.value, telefone, mascararTelefone));
                setEmUso(null);
                limpar("cliente.telefone");
              }}
            />
            {erro("cliente.telefone")}
          </Campo>
          <Campo label="Filial">
            <Select value={filial} onChange={(x) => setFilial(x as Filial)} className="w-full">
              {FILIAIS.map((f) => <option key={f} value={f}>{f === "RS" ? "Filial RS" : f}</option>)}
            </Select>
          </Campo>
        </div>
        {umaPalavra && (
          <p role="status" className="mx-6 mt-3 rounded-[5px] border border-ouro bg-ouro/15 px-3 py-2 text-[13px] text-texto">
            Sem sobrenome: a pasta do Drive usa este nome.
          </p>
        )}

        <fieldset className="mx-6 mt-5">
          <legend className="mb-2 text-[11px] font-bold uppercase tracking-[0.06em] text-cinza">Quem mais viaja (opcional)</legend>
          {erros["cliente.acompanhantes"] && !Object.keys(erros).some((k) => k.startsWith("cliente.acompanhantes.")) && <p className="mb-2 text-[12px] text-texto">{erros["cliente.acompanhantes"]}</p>}
          <div className="space-y-2">
            {acompanhantes.map((a, i) => {
              const k = `cliente.acompanhantes.${i}.nome`;
              return (
                <div key={a.chave} className="flex items-start gap-2">
                  <div className="min-w-0 flex-1 sm:max-w-[420px]">
                    <input
                      aria-label={`Nome do acompanhante ${i + 1}`}
                      placeholder="Nome"
                      className={`${inputCls} ${marca(k)}`}
                      aria-invalid={erros[k] ? true : undefined}
                      value={a.nome}
                      onChange={(e) => {
                        const valor = e.target.value;
                        setAcompanhantes((xs) => xs.map((x, n) => (n === i ? { ...x, nome: valor } : x)));
                        limpar(k, "cliente.acompanhantes");
                      }}
                    />
                    {erro(k)}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setAcompanhantes((xs) => xs.filter((_, n) => n !== i));
                      limparErrosDeAcompanhantes();
                    }}
                    aria-label={`Remover ${a.nome || "acompanhante"}`}
                    title="Remover"
                    className="cursor-pointer rounded-[5px] p-2.5 text-cinza hover:bg-fundo hover:text-texto"
                  >
                    <Trash2 size={17} />
                  </button>
                </div>
              );
            })}
          </div>
          <Botao
            variante="secundario"
            className="mt-2"
            onClick={() => {
              setAcompanhantes((xs) => [...xs, { chave: novaChave(), nome: "" }]);
              limparErrosDeAcompanhantes();
            }}
          >
            + Acompanhante
          </Botao>
        </fieldset>

        <p className="mx-6 mt-5 text-[13px] text-cinza">
          O cliente fica em pré-cadastro. Complete depois da venda; a fatura só sai com o CPF do titular e o passaporte de quem viaja.
        </p>
      </Card>

      <Card className="pb-6">
        <CardHeader title="Viagem" eyebrow="Destino, datas e observações. O código da viagem é gerado ao salvar." />
        <div className="mt-4 grid grid-cols-1 gap-4 px-6 sm:grid-cols-2 lg:grid-cols-4">
          <Campo label="Destino" className="sm:col-span-2">
            <input
              className={`${inputCls} ${marca("destino")}`}
              aria-invalid={erros.destino ? true : undefined}
              value={destino}
              onChange={(e) => {
                setDestino(e.target.value);
                limpar("destino");
              }}
              placeholder="Ex.: Itália"
            />
            {erro("destino")}
          </Campo>
          <Campo label="Ida">
            <input
              type="date"
              className={`${inputCls} ${marca("inicio")}`}
              aria-invalid={erros.inicio ? true : undefined}
              value={inicio}
              onChange={(e) => {
                setInicio(e.target.value);
                limpar("inicio");
              }}
            />
            {erro("inicio")}
          </Campo>
          <Campo label="Volta">
            <input
              type="date"
              className={`${inputCls} ${marca("fim")}`}
              aria-invalid={erros.fim ? true : undefined}
              value={fim}
              onChange={(e) => {
                setFim(e.target.value);
                limpar("fim");
              }}
            />
            {erro("fim")}
          </Campo>
        </div>

        <label className="mx-6 mt-4 flex cursor-pointer items-center gap-2.5 text-[14px]">
          <input type="checkbox" checked={internacional} onChange={(e) => setInternacional(e.target.checked)} />
          Viagem internacional (exige passaporte)
        </label>

        <div className="mt-5 px-6">
          <Campo label="Observações">
            <textarea
              rows={3}
              className={`${inputCls} ${marca("observacoes")}`}
              value={observacoes}
              onChange={(e) => {
                setObservacoes(e.target.value);
                limpar("observacoes");
              }}
            />
            {erro("observacoes")}
          </Campo>
        </div>
      </Card>

      {emUso && emUso.length > 0 && (
        <div role="alert" className="rounded-[6px] border border-ouro bg-ouro/15 px-5 py-4 text-[14px] text-texto">
          <p className="font-semibold">Já existe cliente com este telefone</p>
          <ul className="mt-3 space-y-3">
            {emUso.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-[5px] bg-white px-4 py-3">
                <span className="min-w-0">
                  <span className="font-semibold">{c.grupo}</span>
                  <span className="text-cinza"> · {c.titular} · <span className="num">{c.codigo}</span></span>
                  {c.preCadastro && <Badge tom="ouro" className="ml-3">Pré-cadastro</Badge>}
                </span>
                <Link
                  href={hrefUsar(c.id)}
                  className="inline-flex items-center rounded-[5px] bg-verde px-3.5 py-2 text-[14px] font-semibold text-white hover:bg-[#254B5C]"
                >
                  Usar este cliente
                </Link>
              </li>
            ))}
          </ul>
          <Botao variante="secundario" className="mt-3" onClick={() => salvar(true)} disabled={pendente}>
            Criar cliente novo mesmo assim
          </Botao>
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <Botao onClick={() => salvar(false)} disabled={pendente}>Criar viagem</Botao>
        <Link
          href="/viagens/novo"
          className="inline-flex items-center rounded-[5px] border border-[#C9CDD1] px-3.5 py-2 text-[14px] font-semibold text-texto hover:border-verde hover:text-verde"
        >
          Cancelar
        </Link>
      </div>
    </div>
  );
}
