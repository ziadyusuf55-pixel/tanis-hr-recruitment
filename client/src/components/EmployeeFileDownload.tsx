import { useRef, useState } from "react";
import { readWithinBudget } from "@shared/zipStore";
import * as XLSX from "xlsx";
import { Download, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { getErrorMessage } from "@/lib/errorMessage";
import { canDo, whoCan } from "@/lib/access";
import {
  EMPLOYEE_FILE_SECTIONS, EMPLOYEE_FILE_SECTION_LABELS, allocateDocumentPaths, employeeFileName, employeeFileSheets,
  type EmployeeFilePayload, type EmployeeFileSection, type EmployeeFileSheetOptions,
} from "@shared/employeeFile";
import { zipStore, type ZipEntry } from "@shared/zipStore";

/**
 * Batch 71 (owner decisions 15 Dec 2026): download everything the Hub holds about ONE employee (spreadsheet plus
 * their document files, in one zip) or about ALL employees (one spreadsheet). The file only ever holds what this
 * login already sees in the Hub; anything left out is named on screen and inside the file.
 */
/** Batch 74 (engineering audit P3): the browser holds every document in memory while it builds the zip. */
export const ZIP_MAX_FILES = 80;
export const ZIP_MAX_BYTES = 250 * 1024 * 1024;
const sticky = (text: string) => toast.warning(text, { duration: Infinity, closeButton: true });

function save(bytes: Uint8Array | ArrayBuffer, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
  const a = document.createElement("a");
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function workbookBytes(file: EmployeeFilePayload, options: EmployeeFileSheetOptions): Uint8Array {
  const wb = XLSX.utils.book_new();
  for (const sheet of employeeFileSheets(file, options)) {
    const ws = XLSX.utils.aoa_to_sheet(sheet.rows);
    ws["!cols"] = (sheet.rows[0] ?? []).map((_, i) => ({ wch: Math.min(50, Math.max(12, ...sheet.rows.slice(0, 200).map(r => String(r[i] ?? "").length + 2))) }));
    XLSX.utils.book_append_sheet(wb, ws, sheet.name.slice(0, 31));
  }
  return new Uint8Array(XLSX.write(wb, { bookType: "xlsx", type: "array" }) as ArrayBuffer);
}

export function EmployeeFileDownload({ traineeCode, employeeName, className }: { traineeCode?: string; employeeName?: string; className?: string }) {
  const one = !!traineeCode;
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<Set<EmployeeFileSection>>(new Set(EMPLOYEE_FILE_SECTIONS));
  const [withFiles, setWithFiles] = useState(true);
  const [includeFormer, setIncludeFormer] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const download = trpc.employeeFile.download.useMutation();
  const stop = useRef<AbortController | null>(null);

  const toggle = (s: EmployeeFileSection) => setPicked(prev => { const next = new Set(prev); if (next.has(s)) next.delete(s); else next.add(s); return next; });

  async function run() {
    if (picked.size === 0) { toast.error("Tick at least one part to download."); return; }
    try {
      setBusy("Collecting the data…");
      const file = (await download.mutateAsync({
        traineeCode: one ? traineeCode : undefined,
        includeFormer: one ? undefined : includeFormer,
        sections: EMPLOYEE_FILE_SECTIONS.filter(s => picked.has(s)),
      })) as EmployeeFilePayload;
      // Batch 72 (CTO review 15 Dec 2026): documents are fetched FIRST and the spreadsheet is written from the
      // result — so a file that could not be fetched is never listed as present, every listed path exists exactly
      // once, and each warning is written into the file itself, not only shown on screen.
      const notes: string[] = [];
      const docs = one && withFiles && picked.has("documents") ? (file.employees[0]?.documents ?? []) : [];
      if (!one || docs.length === 0) {
        if (!one && picked.has("documents")) notes.push("Document FILES are not inside the all-employees download — the Documents sheet lists every document with its link. To get the files themselves, download one employee at a time.");
        if (one && picked.has("documents") && !withFiles) notes.push("Document files were not asked for — the Documents sheet lists each document with its link.");
        save(workbookBytes(file, { notes }), employeeFileName(file, "xlsx"), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      } else {
        const paths = allocateDocumentPaths(docs);
        const written: Array<string | null> = [];
        const entries: ZipEntry[] = [];
        const failed: string[] = [];
        const tooMuch: string[] = [];
        let bytes = 0;
        stop.current = new AbortController();
        for (let i = 0; i < docs.length; i++) {
          const doc = docs[i]!;
          if (stop.current.signal.aborted) throw new DOMException("cancelled", "AbortError");
          if (entries.length >= ZIP_MAX_FILES || bytes >= ZIP_MAX_BYTES) { tooMuch.push(String(doc.docType ?? "document")); written.push(null); continue; }
          setBusy(`Fetching document ${i + 1} of ${docs.length}…`);
          try {
            const res = await fetch(String(doc.fileUrl ?? ""), { signal: stop.current.signal });
            if (!res.ok) throw new Error(String(res.status));
            // Batch 75 (R8): a file that would not fit is refused BEFORE it is read into memory — by its declared size
            // when the server gives one, and otherwise by stopping the download the moment the budget is used up.
            const data = await readWithinBudget(res, ZIP_MAX_BYTES - bytes);
            if (!data) { tooMuch.push(String(doc.docType ?? "document")); written.push(null); continue; }
            bytes += data.length;
            entries.push({ path: paths[i]!, data });
            written.push(paths[i]!);
          } catch (e) {
            if ((e as { name?: string })?.name === "AbortError") throw e;
            failed.push(String(doc.docType ?? "document"));
            written.push(null);
          }
        }
        if (tooMuch.length) notes.push(`${tooMuch.length} document file(s) were left out of the zip because together they are too large for one download (${tooMuch.join(", ")}). They are listed with their links on the Documents sheet — open them from there.`);
        if (failed.length) notes.push(`${failed.length} of ${docs.length} document file(s) could NOT be put in the zip (${failed.join(", ")}). They are still listed, with their links, on the Documents sheet — open them from there.`);
        setBusy("Building the zip…");
        save(zipStore([{ path: employeeFileName(file, "xlsx"), data: workbookBytes(file, { documentPaths: written, notes }) }, ...entries]), employeeFileName(file, "zip"), "application/zip");
      }
      notes.unshift(...file.leftOut);
      toast.success(one ? `Employee file downloaded for ${file.employees[0]?.fullName ?? traineeCode}.` : `Downloaded the data of ${file.employees.length} employees.`);
      for (const n of notes) sticky(n);
      sticky(`This file holds personal data. Keep it private and delete it when you no longer need it. The audit log recorded that the data was handed to you (reference ${file.reference}).`);
      setOpen(false);
    } catch (e) {
      if ((e as { name?: string })?.name === "AbortError") toast.message("Cancelled — nothing was saved to your computer.");
      else toast.error(getErrorMessage(e, "The download failed — nothing was saved to your computer."));
    } finally {
      stop.current = null;
      setBusy(null);
    }
  }

  return (
    <>
      <Button size="sm" variant="outline" className={`gap-1.5 ${className ?? ""}`} title={whoCan("employeeFile.download")} disabled={!canDo("employeeFile.download")} onClick={() => setOpen(true)}>
        <Download className="h-3.5 w-3.5" /> {one ? "Download employee file" : "Download all employee data"}
      </Button>
      <Dialog open={open} onOpenChange={o => { if (!busy) setOpen(o); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{one ? `Download the file of ${employeeName ?? traineeCode}` : "Download the data of all employees"}</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            {one
              ? "One zip: a spreadsheet with everything the Hub holds about this employee, plus their uploaded documents."
              : "One spreadsheet with a sheet per part, covering every employee on your Agents list."}
            {" "}Only what your login is allowed to see is included; anything left out is named in the file.
          </p>
          <div className="space-y-1.5 max-h-64 overflow-y-auto rounded-md border p-3">
            {EMPLOYEE_FILE_SECTIONS.map(s => (
              <label key={s} className="flex items-start gap-2 text-sm cursor-pointer">
                <input type="checkbox" className="mt-1" checked={picked.has(s)} onChange={() => toggle(s)} disabled={!!busy} />
                <span>{EMPLOYEE_FILE_SECTION_LABELS[s]}</span>
              </label>
            ))}
          </div>
          <div className="flex gap-3 text-xs">
            <button type="button" className="underline" disabled={!!busy} onClick={() => setPicked(new Set(EMPLOYEE_FILE_SECTIONS))}>Tick all</button>
            <button type="button" className="underline" disabled={!!busy} onClick={() => setPicked(new Set())}>Clear</button>
          </div>
          {one ? (
            <label className="flex items-start gap-2 text-sm cursor-pointer">
              <input type="checkbox" className="mt-1" checked={withFiles} onChange={e => setWithFiles(e.target.checked)} disabled={!!busy || !picked.has("documents")} />
              <span>Put the document files themselves in the zip (ID, certificates…), not only the list</span>
            </label>
          ) : (
            <label className="flex items-start gap-2 text-sm cursor-pointer">
              <input type="checkbox" className="mt-1" checked={includeFormer} onChange={e => setIncludeFormer(e.target.checked)} disabled={!!busy} />
              <span>Include former employees (resigned, terminated)</span>
            </label>
          )}
          <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
            This file holds personal data. The Hub records in its audit log, with your name, that the data was handed to you — and hands over nothing if that record cannot be written.
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => { if (busy && stop.current) stop.current.abort(); else if (!busy) setOpen(false); }} disabled={!!busy && !stop.current}>{busy && stop.current ? "Stop" : "Cancel"}</Button>
            <Button size="sm" className="gap-1.5" disabled={!!busy || picked.size === 0} onClick={run}>
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />} {busy ?? "Download"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
