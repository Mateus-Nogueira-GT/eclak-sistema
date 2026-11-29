import { Badge, BotaoLink } from "@/components/ui";
import { faltasComNomes, temFaltas } from "@/domain/clientes";
import type { cadastroDaViagem } from "@/server/queries/viagens";

type Cadastro = NonNullable<Awaited<ReturnType<typeof cadastroDaViagem>>>;

/**
 * Faixa do cadastro do cliente na viagem (cinco perfis): "Pré-cadastro" e, na vendida não conciliada,
 * "Faltam dados para faturar". Fica fora do cabeçalho do painel para valer nos dois ramos da página.
 * `criada`: código da viagem recém-criada pelo atalho "Cliente novo" (`?criada=1`).
 */
export function SelosDoCliente({ cadastro, criada }: { cadastro: Cadastro | null; criada: string | null }) {
  if (!cadastro) return null;
  const comNomes = cadastro.faltas && temFaltas(cadastro.faltas) ? faltasComNomes(cadastro.faltas) : null;
  const faltas = comNomes ? comNomes.charAt(0).toUpperCase() + comNomes.slice(1) : null;
  if (!cadastro.preCadastro && !faltas) return null;
  const ficha = `/clientes/${cadastro.clienteId}`;
  return (
    <div className="mb-5 space-y-2">
      {criada && cadastro.preCadastro && (
        <p role="status" className="rounded-[6px] border border-ouro bg-ouro/15 px-5 py-3 text-[14px] font-semibold text-texto">
          Viagem {criada} criada. Cliente em pré-cadastro.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-[6px] border border-linha bg-white px-5 py-3">
        {cadastro.preCadastro && <Badge tom="ouro">Pré-cadastro</Badge>}
        {faltas && (
          <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
            <Badge tom="ouro">Faltam dados para faturar</Badge>
            <span className="text-[13.5px] text-texto">{faltas}</span>
          </span>
        )}
        {!cadastro.clienteExcluido && <BotaoLink href={ficha}>Abrir a ficha do cliente</BotaoLink>}
      </div>
    </div>
  );
}
