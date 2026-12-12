import { Badge, BotaoLink } from "@/components/ui";
import type { cadastroDaViagem } from "@/server/queries/viagens";

type Cadastro = NonNullable<Awaited<ReturnType<typeof cadastroDaViagem>>>;

/**
 * Faixa do cadastro do cliente na viagem (cinco perfis): "Pré-cadastro". Fica fora do cabeçalho do painel para valer nos dois ramos da página.
 * `criada`: código da viagem recém-criada pelo atalho "Cliente novo" (`?criada=1`).
 */
export function SelosDoCliente({ cadastro, criada }: { cadastro: Cadastro | null; criada: string | null }) {
  if (!cadastro) return null;
  if (!cadastro.preCadastro) return null;
  const ficha = `/clientes/${cadastro.clienteId}`;
  return (
    <div className="mb-5 space-y-2">
      {criada && cadastro.preCadastro && (
        <p role="status" className="rounded-[6px] border border-ouro bg-ouro/15 px-5 py-3 text-[14px] font-semibold text-texto">
          Viagem {criada} criada. Cliente em pré-cadastro.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-[6px] border border-linha bg-white px-5 py-3">
        <Badge tom="ouro">Pré-cadastro</Badge>
        {!cadastro.clienteExcluido && <BotaoLink href={ficha}>Abrir a ficha do cliente</BotaoLink>}
      </div>
    </div>
  );
}
