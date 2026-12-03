import Link from "next/link";
import { PaginaControleCaixa } from "@/components/admin/paginas/controle-caixa";

export const metadata = { title: "Controle de caixa" };

export default function Page() {
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap gap-2 print:hidden">
        <Link href="/admin/relatorios" className="rounded-full border border-borda px-4 py-2 text-sm font-bold hover:border-rosa">Relatório de vendas</Link>
        <span className="rounded-full border border-rosa bg-rosa px-4 py-2 text-sm font-bold text-preto">Controle de caixa</span>
      </div>
      <PaginaControleCaixa />
    </div>
  );
}
