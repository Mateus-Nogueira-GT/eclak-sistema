"use client";

import { useState } from "react";
import { Botao, inputCls } from "@/components/ui";
import { ROTULO_CLASSE_ERRO, type ClasseErro } from "@/domain/integracoes";
import { revogarConexaoConector } from "@/server/actions/conector";
import { reenviarEnvio, testarConexao } from "@/server/actions/integracoes";
import { useAcao } from "../../viagens/[id]/acao";

/** "Testar conexão": o resultado fica logo abaixo e, depois do refresh, em "Último teste". */
export function TestarConexao({ integracao }: { integracao: string }) {
  const acao = useAcao();
  const [resultado, setResultado] = useState<{ ok: boolean; classe: ClasseErro | null } | null>(null);

  function testar() {
    setResultado(null);
    acao.executar(async () => {
      const r = await testarConexao(integracao);
      if (r.ok) setResultado(r.conexao);
      return r;
    });
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      <Botao variante="secundario" onClick={testar} disabled={acao.pendente}>
        {acao.pendente ? "Testando…" : "Testar conexão"}
      </Botao>
      {resultado && (
        <span role="status" className="text-[13px] text-texto">
          {resultado.ok ? "Conexão funcionando." : `A conexão falhou: ${ROTULO_CLASSE_ERRO[resultado.classe ?? "servidor"]}.`}
        </span>
      )}
      {acao.erro && (
        <span role="alert" className="text-[13px] text-texto">
          {acao.erro}
        </span>
      )}
    </div>
  );
}

/** Reenviar um envio que falhou. */
export function Reenviar({ envioId, rotulo }: { envioId: string; rotulo: string }) {
  const acao = useAcao();
  return (
    <span className="inline-flex flex-col items-start gap-1">
      <Botao variante="fantasma" className="!px-2 !py-1 !text-[13px]" onClick={() => acao.executar(() => reenviarEnvio(envioId))} disabled={acao.pendente}>
        {rotulo}
      </Botao>
      {acao.erro && (
        <span role="alert" className="text-[12.5px] text-texto">
          {acao.erro}
        </span>
      )}
    </span>
  );
}

/** Endereço do conector com botão de copiar (o navegador pode negar o acesso à área de transferência). */
export function CopiarEndereco({ url }: { url: string }) {
  const [copiado, setCopiado] = useState(false);
  const [falhou, setFalhou] = useState(false);
  async function copiar() {
    try {
      await navigator.clipboard.writeText(url);
      setCopiado(true);
      setFalhou(false);
    } catch {
      setFalhou(true);
    }
  }
  return (
    <div>
      <div className="flex flex-col gap-2 sm:flex-row">
        <input
          readOnly
          aria-label="Endereço do conector"
          value={url}
          onFocus={(e) => e.currentTarget.select()}
          className={`${inputCls} min-w-0 flex-1 font-mono !text-[12.5px]`}
        />
        <Botao variante="secundario" onClick={copiar}>
          {copiado ? "Copiado" : "Copiar"}
        </Botao>
      </div>
      {falhou && (
        <p role="alert" className="mt-2 text-[13px] text-cinza">
          Não foi possível copiar. Selecione o endereço e copie com Ctrl+C.
        </p>
      )}
    </div>
  );
}

/** Revogar a conexão, com confirmação na própria tela (sem `confirm()` do navegador). */
export function RevogarConexao({ id, pessoa }: { id: string; pessoa: string }) {
  const acao = useAcao();
  const [confirmando, setConfirmando] = useState(false);
  if (!confirmando) {
    return (
      <Botao variante="fantasma" className="!px-2 !py-1 !text-[13px]" onClick={() => setConfirmando(true)}>
        Revogar
      </Botao>
    );
  }
  return (
    <div role="group" aria-label="Confirmar revogação" className="w-full rounded-[5px] border border-ouro bg-ouro/15 px-3 py-2">
      <p className="text-[13px] text-texto">Revogar a conexão de {pessoa}? O Claude dela para de acessar o sistema agora.</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Botao className="!py-1 !text-[13px]" disabled={acao.pendente} onClick={() => acao.executar(() => revogarConexaoConector(id))}>
          {acao.pendente ? "Revogando..." : "Revogar"}
        </Botao>
        <Botao variante="secundario" className="!py-1 !text-[13px]" disabled={acao.pendente} onClick={() => setConfirmando(false)}>
          Cancelar
        </Botao>
      </div>
      {acao.erro && <p role="alert" className="mt-1.5 text-[12.5px] text-texto">{acao.erro}</p>}
    </div>
  );
}
