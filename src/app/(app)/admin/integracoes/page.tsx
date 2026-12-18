import Link from "next/link";
import type { ReactNode } from "react";
import { Badge, Card, CardHeader, Eyebrow, PageHeader } from "@/components/ui";
import { Grade } from "@/components/kit";
import { ROTULO_CLASSE_ERRO } from "@/domain/integracoes";
import { configConector } from "@/server/integracoes/config";
import { conexoesDoConector, obterIntegracoes, type CartaoIntegracao, type ConexaoConector, type EnvioLista } from "@/server/queries/integracoes";
import { CopiarEndereco, Reenviar, RevogarConexao, TestarConexao } from "./acoes";

// Admin › Integrações: estado real (pelo ambiente; só nomes de variáveis, nunca valores), teste de conexão e fila.

const quando = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Cuiaba",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function dataHora(d: Date): string {
  const p = Object.fromEntries(quando.formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.day}/${p.month}/${p.year} · ${p.hour}h${p.minute}`;
}

const INTEGRACAO: Record<EnvioLista["integracao"], string> = { drive: "Google Drive" };
const TIPO: Record<string, string> = {
  pasta_viagem: "Pastas da viagem",
};

function Variaveis({ nomes }: { nomes: string[] }) {
  return (
    <>
      {nomes.map((n, i) => (
        <span key={n}>
          {i > 0 && ", "}
          <code className="text-[13px] font-semibold text-verde">{n}</code>
        </span>
      ))}
    </>
  );
}

function Desligada({ faltam }: { faltam: string[] }) {
  return (
    <p className="text-[14px] leading-relaxed text-texto">
      Desligada. Para ligar, preencha no ambiente: <Variaveis nomes={faltam} />
    </p>
  );
}

function UltimoTeste({ t }: { t: CartaoIntegracao["ultimoTeste"] }) {
  if (!t) return <p className="text-[13px] text-cinza">Nenhum teste de conexão feito ainda.</p>;
  return (
    <p className="flex flex-wrap items-center gap-x-2 text-[13px] text-cinza">
      Último teste em {dataHora(t.em)}:
      {t.ok ? (
        <Badge tom="verde">funcionou</Badge>
      ) : (
        <Badge tom="ouro">falhou · {ROTULO_CLASSE_ERRO[t.classe ?? "servidor"]}</Badge>
      )}
    </p>
  );
}

function Rota({ metodo, caminho, quando: q, faz }: { metodo: string; caminho: string; quando: string; faz: string }) {
  return (
    <li className="rounded-[5px] border border-linha px-3 py-2.5">
      <p className="text-[14px] text-texto">
        <code className="text-[13px] font-semibold text-verde">
          {metodo} {caminho}
        </code>
      </p>
      <p className="mt-0.5 text-[13px] text-cinza">
        {q} · {faz}
      </p>
    </li>
  );
}

function Conexoes({ conexoes }: { conexoes: ConexaoConector[] }) {
  return (
    <div>
      <Eyebrow>Conexões ativas</Eyebrow>
      {conexoes.length === 0 ? (
        <p className="mt-1.5 text-[13px] text-cinza">Nenhuma pessoa conectou o Claude ainda.</p>
      ) : (
        <ul className="mt-1.5 space-y-2">
          {conexoes.map((x) => (
            <li key={x.id} className="rounded-[5px] border border-linha px-3 py-2.5">
              <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
                <div className="min-w-0 flex-1 basis-[200px]">
                  <p className="break-words text-[14px] font-semibold text-texto">
                    {x.pessoa}
                    {!x.ativo && <span className="ml-2 text-[12.5px] font-normal text-cinza">pessoa desativada</span>}
                  </p>
                  <p className="mt-0.5 text-[12.5px] leading-relaxed text-cinza">
                    Desde {dataHora(x.desde)} · {x.ultimoUso ? `último uso ${dataHora(x.ultimoUso)}` : "nunca usada"} · vale até {dataHora(x.expiraEm)}
                  </p>
                </div>
                <RevogarConexao id={x.id} pessoa={x.pessoa} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function CorpoDoConector({ c, recurso, conexoes }: { c: CartaoIntegracao; recurso: string | null; conexoes: ConexaoConector[] }) {
  // Desligado, as conexões vivas continuam listadas e revogáveis: os tokens voltam a valer se o conector for religado.
  if (!c.estado.configurada || !recurso) {
    return (
      <div className="space-y-4">
        <Desligada faltam={c.estado.faltam} />
        <Conexoes conexoes={conexoes} />
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <p className="text-[14px] leading-relaxed text-texto">Ligado. Cada pessoa entra com o próprio usuário do sistema e só vê o que o perfil dela permite.</p>
      <div>
        <Eyebrow>Endereço do conector</Eyebrow>
        <div className="mt-1.5">
          <CopiarEndereco url={recurso} />
        </div>
      </div>
      <ol className="list-decimal space-y-1 pl-5 text-[13px] leading-relaxed text-texto">
        <li>No Claude, abra Configurações e depois Conectores.</li>
        <li>Escolha adicionar um conector personalizado e cole o endereço acima.</li>
        <li>Conecte e entre com seu usuário do sistema. Depois, na conversa, anexe a cotação da operadora e peça a pesquisa dos hotéis da viagem pelo código (por exemplo, ECL-0147-01).</li>
      </ol>
      <Conexoes conexoes={conexoes} />
    </div>
  );
}

function CorpoDoCartao({ c, site, recurso, conexoes }: { c: CartaoIntegracao; site: string; recurso: string | null; conexoes: ConexaoConector[] }) {
  if (c.integracao === "conector_claude") return <CorpoDoConector c={c} recurso={recurso} conexoes={conexoes} />;
  if (c.integracao === "hotelaria") {
    return (
      <p className="text-[14px] leading-relaxed text-texto">
        Desligada. Aguardando o contrato e a documentação da API da Expedia TAAP.
      </p>
    );
  }
  if (c.integracao === "agendador") {
    return (
      <div className="space-y-3">
        {c.estado.configurada ? (
          <p className="text-[14px] leading-relaxed text-texto">
            Ligado. O <Variaveis nomes={["CRON_SECRET"]} /> está preenchido no ambiente; o agendador chama as rotas
            abaixo com o cabeçalho <code className="text-[12.5px]">Authorization: Bearer</code> e o segredo.
          </p>
        ) : (
          <Desligada faltam={c.estado.faltam} />
        )}
        <ul className="space-y-2">
          <Rota metodo="POST" caminho={`${site}/api/cron/integracoes`} quando="A cada 10 minutos" faz="manda o que ficou na fila" />
          <Rota
            metodo="POST"
            caminho={`${site}/api/cron/dailies`}
            quando="Todo dia às 07:00 (Cuiabá)"
            faz="gera os dailies de hoje até daqui a 2 dias que ainda não têm texto"
          />
        </ul>
      </div>
    );
  }
  if (!c.estado.configurada) return <Desligada faltam={c.estado.faltam} />;
  const soLeitura = SO_LEITURA[c.integracao];
  return (
    <div className="space-y-3">
      <p className="text-[14px] leading-relaxed text-texto">Ligada. As variáveis estão preenchidas no ambiente.</p>
      {c.testavel && (
        <>
          <UltimoTeste t={c.ultimoTeste} />
          <TestarConexao integracao={c.integracao} />
          {soLeitura && <p className="text-[13px] leading-relaxed text-cinza">{soLeitura}</p>}
        </>
      )}
      {c.integracao === "wooba_vendas" && (
        <ul className="space-y-2">
          <Rota
            metodo="POST"
            caminho={`${site}/api/wooba/notificacao/<WOOBA_WEBHOOK_SEGREDO>`}
            quando="Quando uma venda muda no SakuraClick"
            faz="Notification Url para a Sakura cadastrar; só recebe o aviso por enquanto"
          />
        </ul>
      )}
    </div>
  );
}

/** O "Testar conexão" do Drive só lê: passar não prova que o envio (que escreve) vai funcionar. */
const SO_LEITURA: Partial<Record<CartaoIntegracao["integracao"], string>> = {
  wooba_aereo: "O teste só pergunta quais sistemas aéreos atendem São Paulo → Rio. Nada é reservado nem emitido.",
  wooba_vendas: "O teste só lista as vendas das últimas 24 horas. Nada é alterado na Sakura.",
  infotera_newage: "O teste só faz o login na Infotravel. Nada é lido nem alterado nas reservas.",
  drive:
    "O teste só lê a pasta raiz. Para os envios e ações pelo chat, a conta de serviço precisa ser Editor (ou Gerente de conteúdo) do drive compartilhado.",
};

function Cartao({ c, site, recurso, conexoes }: { c: CartaoIntegracao; site: string; recurso: string | null; conexoes: ConexaoConector[] }) {
  const ligada = c.estado.configurada;
  return (
    <Card className="flex flex-col pb-5">
      <CardHeader
        title={c.nome}
        eyebrow={c.descricao}
        right={<Badge tom={ligada ? "verde" : "cinza"}>{ligada ? (c.integracao === "agendador" ? "Ligado" : "Ligada") : "Desligada"}</Badge>}
      />
      <div className="mt-4 px-6">
        <CorpoDoCartao c={c} site={site} recurso={recurso} conexoes={conexoes} />
      </div>
    </Card>
  );
}

function Viagem({ e }: { e: EnvioLista }) {
  if (!e.viagem) return <span className="text-cinza">Sem viagem</span>;
  return (
    <Link href={`/viagens/${e.viagem.id}`} className="font-semibold text-verde hover:underline">
      {e.viagem.codigo} <span className="font-normal text-texto">{e.viagem.cliente}</span>
    </Link>
  );
}

const envio = (e: EnvioLista): ReactNode => (
  <span>
    <b className="font-semibold">{INTEGRACAO[e.integracao]}</b> · {TIPO[e.tipo] ?? e.tipo}
  </span>
);

/** Rótulo do erro com o status HTTP, quando houver (ex.: "Credencial recusada · HTTP 401"). */
const textoErro = (e: EnvioLista): string =>
  `${e.erro ?? ROTULO_CLASSE_ERRO.servidor}${e.status !== null ? ` · HTTP ${e.status}` : ""}`;

const erroDe = (e: EnvioLista): ReactNode =>
  e.erro ? (
    <span>{textoErro(e)}</span>
  ) : (
    <span className="text-cinza">Nenhum</span>
  );

function Secao({ titulo, vazio, children, vazia }: { titulo: string; vazio: string; children: ReactNode; vazia: boolean }) {
  return (
    <div className="mt-5">
      <Eyebrow className="px-6">{titulo}</Eyebrow>
      {vazia ? <p className="px-6 pt-2 text-[14px] text-cinza">{vazio}</p> : children}
    </div>
  );
}

export default async function Pagina() {
  const { cartoes, fila } = await obterIntegracoes();
  const recurso = configConector()?.recurso ?? null;
  const conexoes = await conexoesDoConector();
  const semAgendador = cartoes.some((c) => c.integracao === "agendador" && !c.estado.configurada);
  const site = (process.env.NEXT_PUBLIC_SITE_URL ?? "").replace(/\/+$/, "");

  return (
    <div className="mx-auto max-w-[1180px]">
      <PageHeader title="Integrações" subtitle="Ligações do sistema com as ferramentas que a equipe já usa." />

      <div className="mb-5 grid grid-cols-1 gap-5 lg:grid-cols-2">
        {cartoes.map((c) => (
          <Cartao key={c.integracao} c={c} site={site} recurso={recurso} conexoes={conexoes} />
        ))}
      </div>

      <Card className="pb-6">
        <CardHeader
          title="Fila de envios"
          eyebrow="O que o sistema mandou ou ainda vai mandar ao Drive. Falha de envio aparece aqui e pode ser reenviada."
        />
        <Secao titulo="Com falha" vazio="Nenhum envio com falha." vazia={fila.falhas.length === 0}>
          <Grade
            className="mt-2"
            head={["Envio", "Viagem", "Erro", "Tentativas", "Criado em", ""]}
            right={[3]}
            rows={fila.falhas.map((e) => [
              envio(e),
              <Viagem key="v" e={e} />,
              <Badge key="e" tom="ouro">
                {textoErro(e)}
              </Badge>,
              e.tentativas,
              dataHora(e.criadoEm),
              <Reenviar key="r" envioId={e.id} rotulo="Reenviar" />,
            ])}
          />
        </Secao>
        <Secao titulo="Na fila" vazio="Nada esperando para sair." vazia={fila.pendentes.length === 0}>
          {semAgendador && (
            <p className="px-6 pt-2 text-[13px] leading-relaxed text-cinza">
              Sem o agendador, o que ficou na fila só sai no próximo evento ou pelo Reenviar.
            </p>
          )}
          <Grade
            className="mt-2"
            head={["Envio", "Viagem", "Situação", "Último erro", "Tentativas"]}
            right={[4]}
            rows={fila.pendentes.map((e) => [
              envio(e),
              <Viagem key="v" e={e} />,
              e.situacao === "enviando" ? "Enviando agora" : `Próxima tentativa ${dataHora(e.proximaEm)}`,
              erroDe(e),
              e.tentativas,
            ])}
          />
        </Secao>
        <Secao titulo="Enviados recentes" vazio="Nenhum envio feito ainda." vazia={fila.enviadosRecentes.length === 0}>
          <Grade
            className="mt-2"
            head={["Envio", "Viagem", "Enviado em", ""]}
            rows={fila.enviadosRecentes.map((e) => [
              envio(e),
              <Viagem key="v" e={e} />,
              e.enviadoEm ? dataHora(e.enviadoEm) : "",
              e.link ? (
                <a key="l" href={e.link} target="_blank" rel="noopener noreferrer" className="font-semibold text-verde hover:underline">
                  Abrir a pasta
                </a>
              ) : null,
            ])}
          />
        </Secao>
      </Card>
    </div>
  );
}
