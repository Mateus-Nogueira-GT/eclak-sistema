import { redirect } from "next/navigation";
import { PERFIS_CONECTOR } from "@/domain/conector";
import { usuarioAtual } from "@/server/auth";
import { validarPedido } from "@/server/conector/oauth";
import { configConector } from "@/server/integracoes/config";
import { BotoesConsentimento } from "./botoes";

export const dynamic = "force-dynamic";

export const metadata = { title: "Conectar o Claude | ECLAK" };

function Moldura({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col bg-white">
      <header className="border-b border-linha">
        <div className="mx-auto flex h-[64px] max-w-[1120px] items-center justify-between px-4 md:px-8">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo-eclak.png" alt="ECLAK Viagens" className="h-[34px] w-auto" />
          <span className="text-[13px] text-cinza">Acesso restrito à equipe</span>
        </div>
      </header>
      <main className="mx-auto w-full max-w-[520px] flex-1 px-4 py-10 md:py-16">
        <div className="border-t-2 border-verde pt-8">{children}</div>
      </main>
    </div>
  );
}

function Aviso({ titulo, texto }: { titulo: string; texto: string }) {
  return (
    <>
      <h1 className="text-[20px] font-bold text-texto">{titulo}</h1>
      <p role="alert" className="mt-3 text-[15px] text-texto">{texto}</p>
    </>
  );
}

export default async function Autorizar({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const cfg = configConector();
  if (!cfg) return <Moldura><Aviso titulo="Conector do Claude" texto="Conector desligado" /></Moldura>;

  const usuario = await usuarioAtual();
  if (!usuario || !(PERFIS_CONECTOR as readonly string[]).includes(usuario.perfil)) {
    return <Moldura><Aviso titulo="Conector do Claude" texto="Sem permissão" /></Moldura>;
  }

  // A query crua (com parâmetros repetidos) é o que as ações revalidam.
  const query = new URLSearchParams();
  for (const [k, v] of Object.entries(await searchParams)) {
    for (const item of Array.isArray(v) ? v : v === undefined ? [] : [v]) query.append(k, item);
  }
  const params = query.toString();

  const r = await validarPedido(query, cfg);
  if (!r.ok && r.redirecionavel) redirect(r.url);
  if (!r.ok) {
    return (
      <Moldura>
        <Aviso titulo="Conectar o Claude" texto="Pedido de conexão inválido. Volte ao Claude e tente conectar de novo." />
      </Moldura>
    );
  }

  return (
    <Moldura>
      <h1 className="text-[20px] font-bold text-texto">Conectar o Claude</h1>
      <p className="mt-1 text-[14.5px] text-cinza">
        Você está logado como <strong className="text-texto">{usuario.nome}</strong> ({usuario.email}).
      </p>
      <p className="mt-6 text-[15px] text-texto">
        O Claude quer: buscar e ler suas viagens, sem nome, documento, contato nem data de nascimento dos clientes e sem valores de venda (nomes escritos nas descrições viram [NOME]), e salvar pesquisas de hotéis.
      </p>
      <div className="mt-7">
        <BotoesConsentimento params={params} />
      </div>
    </Moldura>
  );
}
