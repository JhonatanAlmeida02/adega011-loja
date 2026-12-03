import Link from "next/link";
import { PaginaRelatorios } from "@/components/admin/paginas/relatorios";

export const metadata = { title: "Relatórios" };

export default function Page() {
  return (
    <>
      <div className="mb-4 flex flex-wrap gap-2">
        <Link href="/admin/relatorios" className="rounded-full border border-borda px-4 py-2 text-sm font-bold hover:border-rosa">Relatório de vendas</Link>
        <Link href="/admin/relatorios/caixa" className="rounded-full border border-rosa bg-rosa px-4 py-2 text-sm font-bold text-preto">Controle de caixa</Link>
      </div>
      <PaginaRelatorios />
    </>
  );
}
