import type { AttendanceStatus } from "@/lib/database.types";

export const STATUS_LABEL: Record<AttendanceStatus, string> = {
  present: "มา",
  late: "สาย",
  absent: "ขาด",
  leave: "ลา",
};
/** Soft tint of the status colour — the segmented check-in buttons in the dashboard drawers and the read-only badge. */
export const SEGMENT_STYLE: Record<AttendanceStatus, string> = {
  present: "bg-success/15 text-success",
  late: "bg-warning/15 text-warning",
  absent: "bg-destructive/15 text-destructive",
  leave: "bg-fill-strong text-foreground",
};
export const STATUS_ORDER: AttendanceStatus[] = ["present", "late", "absent", "leave"];
