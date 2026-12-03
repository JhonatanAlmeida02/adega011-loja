import Link from "next/link";
import { PaginaRelatorios } from "@/components/admin/paginas/relatorios";

export const metadata = { title: "Relatórios" };

export default function Page() {
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap gap-2 print:hidden">
        <span className="rounded-full border border-rosa bg-rosa px-4 py-2 text-sm font-bold text-preto">Relatório de vendas</span>
        <Link href="/admin/relatorios/caixa" className="rounded-full border border-borda px-4 py-2 text-sm font-bold hover:border-rosa">Controle de caixa</Link>
      </div>
      <PaginaRelatorios />
    </div>
  );
}
