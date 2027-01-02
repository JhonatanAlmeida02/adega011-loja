"use client";

import { useState } from "react";
import { Barcode, Plus, X } from "lucide-react";
import { adicionarCodigo } from "@/lib/codigos-barras";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/campos";
import { cn } from "@/lib/utils";

/**
 * Lista de códigos de barras de um produto. Bipe o leitor no campo (o leitor
 * manda Enter) ou digite e toque em Adicionar. Enter aqui nunca salva o cadastro.
 */
export function EditorCodigosBarras({
  id,
  rotulo,
  valor,
  onChange,
  compacto = false,
}: {
  id: string;
  rotulo: string;
  valor: string[];
  onChange: (codigos: string[]) => void;
  compacto?: boolean;
}) {
  const [texto, setTexto] = useState("");
  const [erro, setErro] = useState<string | null>(null);

  const adicionar = (manterSeVazio = false) => {
    if (!texto.trim()) { if (!manterSeVazio) setErro(null); return; }
    const r = adicionarCodigo(valor, texto);
    setErro(r.erro);
    if (!r.erro) { onChange(r.lista); setTexto(""); }
  };

  return (
    <div className="min-w-0">
      <div className="flex items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <Barcode aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-suave" />
          <Input
            id={id}
            aria-label={rotulo}
            value={texto}
            onChange={(e) => { setTexto(e.target.value); if (erro) setErro(null); }}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); adicionar(); } }}
            onBlur={() => adicionar(true)}
            placeholder="Bipe ou digite o código"
            maxLength={100}
            autoComplete="off"
            spellCheck={false}
            inputMode="text"
            aria-invalid={!!erro}
            aria-describedby={erro ? `${id}-erro` : undefined}
            className={cn("pl-9 font-mono", compacto && "h-9")}
          />
        </div>
        <Button type="button" variant="suave" size="sm" onClick={() => adicionar()} aria-label={`Adicionar a ${rotulo}`}><Plus /><span className={cn(compacto && "sr-only")}>Adicionar</span></Button>
      </div>
      {erro && <p id={`${id}-erro`} role="alert" className="mt-1.5 text-sm text-perigo">{erro}</p>}
      {valor.length > 0 && (
        <ul aria-label={rotulo} className="mt-2 flex flex-wrap gap-1.5">
          {valor.map((c) => (
            <li key={c} className="inline-flex items-center gap-1 rounded-md border border-borda bg-superficie-2 py-0.5 pl-2 pr-0.5 font-mono text-xs">
              {c}
              <button type="button" aria-label={`Remover código ${c}`} onClick={() => onChange(valor.filter((x) => x !== c))}
                className="grid size-6 cursor-pointer place-items-center rounded text-suave hover:bg-perigo/10 hover:text-perigo"><X className="size-3.5" /></button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
