import Link from "next/link";
import { Plus, Search } from "lucide-react";
import { Badge, Card, PageHeader } from "@/components/ui";
import { termoEhCpf } from "@/domain/clientes";
import { exigirPerfil } from "@/server/auth";
import { listarClientes, obterCliente } from "@/server/queries/clientes";
import { FormularioOrcamento } from "../formulario";
import { FormularioViagemClienteNovo } from "./cliente-novo";

type Param = string | string[];
type Busca = { cliente?: Param; busca?: Param; novo?: Param; nome?: Param; telefone?: Param; destino?: Param; inicio?: Param; fim?: Param };
const um = (v?: string | string[]) => (Array.isArray(v) ? v[0] : v) ?? "";
const dataIso = (v: string) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? v : "");
// Não importar `inputCls` de "@/components/ui": o módulo é "use client" e, numa página de servidor, a constante vira referência de cliente.
const campoCls = "w-full rounded-[5px] border border-[#C9CDD1] bg-white px-3 py-2 text-[14px] text-texto outline-none focus:border-verde";
const SUBTITULO = "Escolha o cliente ou cadastre só o nome e o telefone.";

/** Link do "Abrir a viagem com um cliente novo": só dígitos (com ou sem máscara) vão para o telefone; o resto, para o nome. CPF não vira telefone nem nome. */
function hrefClienteNovo(busca: string) {
  const t = busca.trim();
  const q = new URLSearchParams({ novo: "1" });
  if (termoEhCpf(t)) return `/viagens/novo?${q.toString()}`;
  if (t && /\d/.test(t) && /^[\d\s()+.-]+$/.test(t)) q.set("telefone", t.replace(/\D/g, ""));
  else if (t) q.set("nome", t);
  return `/viagens/novo?${q.toString()}`;
}

export default async function Pagina({ searchParams }: { searchParams: Promise<Busca> }) {
  const sp = await searchParams;
  const usuario = await exigirPerfil();
  const clienteId = um(sp.cliente);

  if (clienteId) {
    const c = await obterCliente(clienteId);
    if (c && !c.excluidoEm) {
      const pessoas = c.pessoas.map((p) => ({
        id: p.id,
        nome: p.nome,
        detalhe: p.titular ? (c.tipo === "grupo" ? "Contato do grupo" : "Titular") : p.parentesco || "Acompanhante",
      }));
      return (
        <div className="mx-auto max-w-[1180px]">
          <PageHeader title="Nova viagem" subtitle={`Cliente: ${c.grupo} (${c.codigo}). O código da viagem é gerado ao salvar.`} />
          <FormularioOrcamento
            clienteId={c.id}
            pessoas={pessoas}
            inicial={{
              destino: um(sp.destino),
              inicio: dataIso(um(sp.inicio)),
              fim: dataIso(um(sp.fim)),
              observacoes: "",
              passageiros: c.pessoas.map((p) => p.id),
              internacional: true,
            }}
          />
        </div>
      );
    }
  }

  if (!clienteId && um(sp.novo) === "1") {
    return (
      <div className="mx-auto max-w-[1180px]">
        <PageHeader title="Nova viagem" subtitle={SUBTITULO} />
        <FormularioViagemClienteNovo filial={usuario.filial} nome={um(sp.nome)} telefone={um(sp.telefone)} />
      </div>
    );
  }

  const busca = um(sp.busca);
  const clientes = await listarClientes({ busca });
  return (
    <div className="mx-auto max-w-[900px]">
      <PageHeader title="Nova viagem" subtitle={clienteId ? "Cliente não encontrado. Escolha outro." : SUBTITULO} />
      <form method="get" className="mb-4 flex items-center gap-3">
        <label className="flex min-w-0 flex-1 items-center gap-2 rounded-[5px] border border-[#C9CDD1] bg-white px-3 py-2 focus-within:border-verde">
          <Search size={16} className="shrink-0 text-cinza" />
          <input name="busca" aria-label="Nome, telefone, CPF ou código" defaultValue={busca} placeholder="Nome, telefone, CPF ou código" className={`${campoCls} !border-0 !p-0`} />
        </label>
        <button type="submit" className="cursor-pointer rounded-[5px] border border-[#C9CDD1] px-3.5 py-2 text-[14px] font-semibold text-texto hover:border-verde hover:text-verde">Buscar</button>
      </form>
      <div className="mb-4">
        <Link
          href={hrefClienteNovo(busca)}
          className="inline-flex items-center gap-2 whitespace-nowrap rounded-[5px] bg-verde px-4 py-2.5 text-[14px] font-semibold text-white hover:bg-[#254B5C]"
        >
          <Plus size={16} /> Cliente novo
        </Link>
      </div>
      <Card>
        <ul>
          {clientes.slice(0, 50).map((c) => (
            <li key={c.id} className="border-b border-linha/70 last:border-0">
              <Link href={`/viagens/novo?cliente=${c.id}`} className="block px-6 py-3 hover:bg-fundo">
                <span className="font-semibold text-texto">{c.grupo}</span>
                {c.preCadastro && <Badge tom="ouro" className="ml-3">Pré-cadastro</Badge>}
                <span className="block text-[12px] text-cinza">{c.titular} · {c.codigo}</span>
              </Link>
            </li>
          ))}
          {clientes.length === 0 && (
            <li className="py-10 text-center text-[14px] text-cinza">
              Nenhum cliente encontrado.{" "}
              <Link href={hrefClienteNovo(busca)} className="font-semibold text-verde hover:underline">Abrir a viagem com um cliente novo</Link>
            </li>
          )}
        </ul>
      </Card>
    </div>
  );
}
