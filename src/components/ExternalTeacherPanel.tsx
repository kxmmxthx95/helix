import { useState } from "react";
import { Plus } from "@/components/icons";
import { useToast } from "@/components/Toast";
import { Button, Input } from "@/components/ui";
import { useCreateExternalTeacher, useDeleteExternalTeacher, useRenameExternalTeacher } from "@/hooks/useExternalTeachers";
import type { ExternalTeacher } from "@/lib/database.types";

const fail = (toast: ReturnType<typeof useToast>) => (e: unknown) => toast(e instanceof Error ? e.message : "บันทึกไม่สำเร็จ", "error");

/** One-line form that adds a ครูพิเศษ (name only) and hands back the new id so the caller can select it. */
export function AddExternalTeacher({ onCreated }: { onCreated: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const create = useCreateExternalTeacher();
  const toast = useToast();

  if (!open)
    return (
      <Button variant="outline" size="sm" className="w-full" onClick={() => setOpen(true)}>
        <Plus className="h-3.5 w-3.5" />
        เพิ่มครูพิเศษ
      </Button>
    );

  function submit() {
    if (!name.trim()) return;
    create.mutate(name, {
      onSuccess: (id) => {
        setName("");
        setOpen(false);
        onCreated(id);
      },
      onError: fail(toast),
    });
  }

  return (
    <form
      className="flex gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <Input autoFocus placeholder="ชื่อครูพิเศษ / วิทยากร" value={name} onChange={(e) => setName(e.target.value)} aria-label="ชื่อครูพิเศษ" />
      <Button type="submit" disabled={create.isPending || !name.trim()}>
        เพิ่ม
      </Button>
      <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
        ยกเลิก
      </Button>
    </form>
  );
}

/** Rename / delete buttons for the selected ครูพิเศษ (the DB refuses a delete while a load still points at them). */
export function ExternalTeacherActions({ teacher, onDeleted }: { teacher: ExternalTeacher; onDeleted: () => void }) {
  const rename = useRenameExternalTeacher();
  const del = useDeleteExternalTeacher();
  const toast = useToast();
  return (
    <>
      <Button
        variant="outline"
        disabled={rename.isPending}
        onClick={() => {
          const name = prompt("ชื่อครูพิเศษ", teacher.name)?.trim();
          if (name && name !== teacher.name) rename.mutate({ id: teacher.id, name }, { onError: fail(toast) });
        }}
      >
        แก้ชื่อ
      </Button>
      <Button
        variant="outline"
        disabled={del.isPending}
        onClick={() => {
          if (confirm(`ลบ "${teacher.name}" ออกจากรายชื่อครูพิเศษ?`)) del.mutate(teacher.id, { onSuccess: onDeleted, onError: fail(toast) });
        }}
      >
        ลบ
      </Button>
    </>
  );
}
