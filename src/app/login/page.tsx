import { FormularioLogin } from "./formulario";

const ERROS: Record<string, string> = {
  link: "Link inválido ou expirado. Peça um novo link ao Diretor.",
};

export default async function Login({
  searchParams,
}: {
  searchParams: Promise<{ erro?: string | string[]; volta?: string | string[] }>;
}) {
  const { erro, volta } = await searchParams;
  const aviso = typeof erro === "string" ? (ERROS[erro] ?? null) : null;
  return <FormularioLogin aviso={aviso} volta={typeof volta === "string" ? volta : null} />;
}
