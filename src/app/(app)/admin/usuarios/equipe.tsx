"use client";

import { useState, useTransition } from "react";
import { Plus } from "lucide-react";
import { Badge, Botao, Campo, Card, CardHeader, Select, inputCls } from "@/components/ui";
import { Grade } from "@/components/kit";
import { FILIAIS, PERFIS, PERFIS_VALORES, type Filial, type Perfil } from "@/domain/perfis";
import {
  alterarUsuario,
  criarUsuario,
  gerarLinkNovaSenha,
  reenviarConvite,
} from "@/server/actions/usuarios";
import { Dialogo } from "../../financeiro/lancamentos/baixa";

type Linha = {
  id: string;
  nome: string;
  email: string;
  perfil: Perfil;
  filial: Filial;
  ativo: boolean;
  convitePendente: boolean;
  cadastro: string;
};

const niveis = PERFIS_VALORES.map((p) => (
  <option key={p} value={p}>{PERFIS[p].nome}</option>
));
const filiais = FILIAIS.map((f) => <option key={f} value={f}>{f}</option>);

const AVISO_LINK =
  "Envie este link para a pessoa (por exemplo, pelo WhatsApp). Ele vale por tempo limitado e só uma vez; se expirar, gere outro aqui.";

type LinkGerado = { eyebrow: string; titulo: string; link: string };

/** Link de convite ou de nova senha, só na tela do Diretor (não é gravado em lugar nenhum). */
function DialogoLink({ dados, onFechar }: { dados: LinkGerado; onFechar: () => void }) {
  const [copiado, setCopiado] = useState(false);
  const [falhou, setFalhou] = useState(false);
  async function copiar() {
    try {
      await navigator.clipboard.writeText(dados.link);
      setCopiado(true);
      setFalhou(false);
    } catch {
      setFalhou(true);
    }
  }
  return (
    <Dialogo
      eyebrow={dados.eyebrow}
      titulo={dados.titulo}
      onFechar={onFechar}
      fecharAoClicarFora={false}
      rodape={<Botao variante="secundario" onClick={onFechar}>Fechar</Botao>}
    >
      <div className="px-6 py-5">
        <p className="text-[14px] text-texto">{AVISO_LINK}</p>
        <div className="mt-4 flex flex-col gap-2 sm:flex-row">
          <input
            readOnly
            aria-label="Link"
            value={dados.link}
            onFocus={(e) => e.currentTarget.select()}
            className={`${inputCls} min-w-0 flex-1 font-mono !text-[12.5px]`}
          />
          <Botao onClick={copiar}>{copiado ? "Copiado" : "Copiar"}</Botao>
        </div>
        {falhou && (
          <p role="alert" className="mt-3 text-[13px] text-cinza">
            Não foi possível copiar. Selecione o link e copie manualmente.
          </p>
        )}
      </div>
    </Dialogo>
  );
}

export function Equipe({ usuarios }: { usuarios: Linha[] }) {
  const [novo, setNovo] = useState(false);
  const [nome, setNome] = useState("");
  const [email, setEmail] = useState("");
  const [perfil, setPerfil] = useState<Perfil>("consultor");
  const [filial, setFilial] = useState<Filial>("Rondonópolis");
  const [editando, setEditando] = useState<string | null>(null);
  const [ed, setEd] = useState<{ perfil: Perfil; filial: Filial; ativo: boolean }>({
    perfil: "consultor",
    filial: "Rondonópolis",
    ativo: true,
  });
  const [msg, setMsg] = useState<{ tipo: "ok" | "erro"; texto: string } | null>(null);
  const [link, setLink] = useState<LinkGerado | null>(null);
  const [pendente, iniciar] = useTransition();

  function enviarConvite() {
    setMsg(null);
    iniciar(async () => {
      const r = await criarUsuario({ nome, email, perfil, filial });
      if (r.ok) {
        setMsg({ tipo: "ok", texto: `Usuário criado. Próximo passo: envie o link de convite para ${email}` });
        setLink({ eyebrow: "Link de convite", titulo: nome.trim() || email, link: r.link });
        setNovo(false);
        setNome("");
        setEmail("");
      } else {
        setMsg({ tipo: "erro", texto: r.erro });
      }
    });
  }

  function editar(u: Linha) {
    setMsg(null);
    setEditando(u.id);
    setEd({ perfil: u.perfil, filial: u.filial, ativo: u.ativo });
  }

  function gerarLink(u: Linha, tipo: "convite" | "senha") {
    setMsg(null);
    iniciar(async () => {
      const r = tipo === "convite" ? await reenviarConvite(u.id) : await gerarLinkNovaSenha(u.id);
      if (r.ok) {
        setLink({
          eyebrow: tipo === "convite" ? "Novo link de convite" : "Link de nova senha",
          titulo: u.nome,
          link: r.link,
        });
      } else {
        setMsg({ tipo: "erro", texto: r.erro });
      }
    });
  }

  function salvar(id: string) {
    setMsg(null);
    iniciar(async () => {
      const r = await alterarUsuario(id, ed);
      if (r.ok) {
        setEditando(null);
        setMsg({ tipo: "ok", texto: "Alteração salva" });
      } else {
        setMsg({ tipo: "erro", texto: r.erro });
      }
    });
  }

  return (
    <>
      <div className="mb-5 flex justify-end">
        <Botao onClick={() => setNovo(!novo)}>
          <Plus size={16} /> Novo usuário
        </Botao>
      </div>

      {msg && (
        <p
          role="status"
          className={`mb-5 rounded-[5px] border px-4 py-3 text-[14px] ${msg.tipo === "ok" ? "border-verde/30 bg-verde/[0.06] text-texto" : "border-ouro bg-ouro/15 text-texto"}`}
        >
          {msg.texto}
        </p>
      )}

      {novo && (
        <Card className="mb-5 p-6">
          <div className="grid grid-cols-[1fr_1fr_1fr_1fr_auto] items-end gap-4">
            <Campo label="NOME">
              <input className={inputCls} placeholder="Nome completo" value={nome} onChange={(e) => setNome(e.target.value)} />
            </Campo>
            <Campo label="E-MAIL">
              <input className={inputCls} type="email" placeholder="nome@exemplo.com" value={email} onChange={(e) => setEmail(e.target.value)} />
            </Campo>
            <Campo label="NÍVEL DE ACESSO">
              <Select value={perfil} onChange={(v) => setPerfil(v as Perfil)} className="w-full">{niveis}</Select>
            </Campo>
            <Campo label="FILIAL">
              <Select value={filial} onChange={(v) => setFilial(v as Filial)} className="w-full">{filiais}</Select>
            </Campo>
            <Botao onClick={enviarConvite} disabled={pendente}>Criar e gerar convite</Botao>
          </div>
        </Card>
      )}

      <Card className="mb-5">
        <CardHeader eyebrow={`${usuarios.length} ${usuarios.length === 1 ? "usuário" : "usuários"}`} title="Equipe" />
        <Grade
          className="mt-3"
          head={["Nome", "E-mail", "Nível de acesso", "Filial", "Situação", "Cadastro", ""]}
          rows={usuarios.map((u) =>
            editando === u.id
              ? [
                  <b key="n" className="font-semibold">{u.nome}</b>,
                  <span key="e" className="text-cinza">{u.email}</span>,
                  <Select key="p" value={ed.perfil} onChange={(v) => setEd({ ...ed, perfil: v as Perfil })}>{niveis}</Select>,
                  <Select key="f" value={ed.filial} onChange={(v) => setEd({ ...ed, filial: v as Filial })}>{filiais}</Select>,
                  <Select key="s" value={ed.ativo ? "1" : "0"} onChange={(v) => setEd({ ...ed, ativo: v === "1" })}>
                    <option value="1">Ativo</option>
                    <option value="0">Inativo</option>
                  </Select>,
                  <span key="c" className="text-cinza">{u.cadastro}</span>,
                  <span key="b" className="flex gap-2">
                    <Botao onClick={() => salvar(u.id)} disabled={pendente} className="!px-2.5 !py-1 !text-[13px]">Salvar</Botao>
                    <Botao variante="secundario" onClick={() => setEditando(null)} className="!px-2.5 !py-1 !text-[13px]">Cancelar</Botao>
                  </span>,
                ]
              : [
                  <b key="n" className="font-semibold">{u.nome}</b>,
                  <span key="e" className="text-cinza">{u.email}</span>,
                  PERFIS[u.perfil].nome,
                  u.filial,
                  <Badge key="s" tom={u.ativo ? "agua" : "ouro"}>{u.ativo ? "Ativo" : "Inativo"}</Badge>,
                  <span key="c" className="text-cinza">{u.cadastro}</span>,
                  <span key="b" className="flex gap-1">
                    <Botao variante="fantasma" onClick={() => editar(u)} className="!px-2 !py-1 !text-[13px]">Editar</Botao>
                    {u.convitePendente && u.ativo && (
                      <Botao variante="fantasma" onClick={() => gerarLink(u, "convite")} disabled={pendente} className="!px-2 !py-1 !text-[13px]">Gerar novo link de convite</Botao>
                    )}
                    {!u.convitePendente && u.ativo && (
                      <Botao variante="fantasma" onClick={() => gerarLink(u, "senha")} disabled={pendente} className="!px-2 !py-1 !text-[13px]">Gerar link de nova senha</Botao>
                    )}
                  </span>,
                ],
          )}
        />
      </Card>

      {link && <DialogoLink dados={link} onFechar={() => setLink(null)} />}
    </>
  );
}
